import { isAbsolute } from "node:path";
import { Effect, Schema } from "effect";
import type { Config } from "@corvi/configuration/config";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import { overriddenExtensionSettings, overriddenSettings } from "@corvi/configuration/settings";
import { ENV_OVERRIDES } from "./legacySettings.ts";
import { parseHttpUrl } from "../../capabilities/url.ts";
import {
  runtimeConfig,
  configPath,
  readFileSync,
  reloadConfig,
  expandTilde,
  updateConfigFile,
  devicesFrom,
  remoteAccessFrom,
  DirectoryName,
  EnvVarName,
  WorkspaceId,
} from "../../workspace/server/index.ts";
import type { ConfigFile } from "../../workspace/server/index.ts";
import { loaded } from "../../integrations/index.ts";
import { keepStoredSecrets, redactSecrets } from "./secrets.ts";
import { redactDeviceHashes } from "./deviceSecrets.ts";
import { keepStoredRemoteTokens, redactRemoteTokens } from "./remoteSecrets.ts";
import { keepStoredContainerSecrets, redactContainerSecrets } from "./containerSecrets.ts";
import { BadRequestError } from "@corvi/contracts/errors";
import { ContainerProfiles, RunnerTarget, type ContainerProfilesDto } from "@corvi/contracts/runners";
import {
  ConfigFile as ConfigFileSchema,
  OrchestratorCooldownSeconds,
  OrchestratorMaxActive,
  RemoteAccess,
} from "@corvi/contracts/config";
import {
  runtimeCache,
  runtimeReconcileRemoteAccess,
  runtimeReconcileRemoteEvents,
  runtimeRemoteAccessStatus,
} from "../../capabilities/runtime.ts";
import { TOOLING } from "../../capabilities/os.ts";

/** Any kind and any level is kept: a newer Corvi may know them, and an unknown one reads as not set. */
const NotificationLevels = Schema.Record(Schema.String, Schema.String);

/**
 * Reading and writing the settings file from the page.
 *
 * The file stays the source of truth — it is hand-editable, it is what the manual documents, and
 * a settings page that kept its own copy would be a second one. This only writes it, and then
 * refills the object every module already imported, so a change takes effect on the next request
 * rather than on the next restart.
 *
 * Validation is here rather than in the browser because the file can be edited by hand: bad
 * values must be caught wherever they come from, and a page that duplicated the rules would
 * eventually disagree with them.
 */

export const settingsView = Effect.sync(() => settingsViewSync());

/** The settings page's read: the file as written, what is in effect, what is locked. Sync by
 * contract; the Effect form is settingsView above, which the server uses. */
export const settingsViewSync = (): SettingsView => {
  const file = readFileSync();
  // The file view gets the same tolerance the resolved config does: a hand-mangled device entry
  // is dropped rather than spread into a bogus device on the page, and a malformed remote-access
  // value is replaced by the default. A value the file does not have stays absent.
  const viewFile: Settings = {
    ...file,
    ...(file.devices === undefined ? {} : { devices: devicesFrom(file.devices) }),
    ...(file.remoteAccess === undefined ? {} : { remoteAccess: remoteAccessFrom(file.remoteAccess) }),
  };
  return {
    path: configPath(),
    // The page gets a copy with the extensions' secrets and the remote device tokens masked: it
    // is given the file and what is in effect, and neither may carry a credential.
    // A container profile's variables are masked the same way.
    file: redactContainerSecrets(redactRemoteTokens(redactDeviceHashes(redactSecrets(viewFile, loaded)))),
    effective: redactContainerSecrets(
      redactRemoteTokens(redactDeviceHashes(redactSecrets(runtimeConfig(), loaded))),
    ),
    // Runtime, not file: whether the external listener the file asks for actually bound.
    remoteAccessStatus: runtimeRemoteAccessStatus(),
    overridden: overriddenSettings(ENV_OVERRIDES),
    overriddenExtensions: overriddenExtensionSettings(loaded),
    toolingDefault: TOOLING,
    extensions: loaded.map((e) => ({
      name: e.name,
      title: e.title,
      settings: e.settings,
    })),
  };
};

const absolute = (value: string | undefined): boolean => !value || isAbsolute(expandTilde(value));

/** Everything wrong with these settings, in the order it appears on the page. Empty means they
 * can be written. The rules that are plain shapes (a word-shaped id, a directory name, an
 * environment variable name) are the same Schemas the config layer decodes with — one
 * statement of the rule, used wherever it is checked. The settings themselves are checked by
 * one function at both scopes — the global level and each workspace's `settings` — so the two
 * cannot grow different rules. */
export function problems(next: Settings): string[] {
  const found: string[] = [];

  const scopeProblems = (scope: Settings, where?: string): void => {
    const at = (message: string): void => {
      found.push(where ? `${where}: ${message}` : message);
    };
    for (const field of ["changesRoot", "archiveRoot", "repositoriesDirectory"] as const) {
      if (!absolute(scope[field])) at(`${field} must be an absolute path`);
    }
    for (const key of Object.keys(scope.env ?? {})) {
      if (!Schema.is(EnvVarName)(key)) at(`"${key}" is not an environment variable name`);
    }
    for (const name of scope.worktreeCopy ?? []) {
      if (!name.trim() || !Schema.is(DirectoryName)(name)) {
        at(`"${name}" is not a directory name next to the code`);
      }
    }
    if (scope.notifications !== undefined && !Schema.is(NotificationLevels)(scope.notifications)) {
      at("notifications must be an object that names a level for each kind of event");
    }
    const names = scope.extensions ?? [];
    for (const name of names) {
      if (!loaded.some((e) => e.name === name)) at(`there is no extension called "${name}"`);
    }
    const duplicates = names.filter((name, i, all) => all.indexOf(name) !== i);
    if (duplicates.length) at(`"${duplicates[0]}" is named twice`);

    if (
      scope.orchestratorMaxActive != null &&
      !Schema.is(OrchestratorMaxActive)(scope.orchestratorMaxActive)
    ) {
      at("orchestratorMaxActive must be a whole number, at least 1");
    }
    if (scope.orchestratorMaxOpen != null && !Schema.is(OrchestratorMaxActive)(scope.orchestratorMaxOpen)) {
      at("orchestratorMaxOpen must be a whole number, at least 1");
    }
    if (
      scope.orchestratorCooldownSeconds != null &&
      !Schema.is(OrchestratorCooldownSeconds)(scope.orchestratorCooldownSeconds)
    ) {
      at("orchestratorCooldownSeconds must be a whole number, 0 or more");
    }
    if (
      scope.orchestratorHarnessProfile !== undefined &&
      typeof (scope.orchestratorHarnessProfile as unknown) !== "string"
    ) {
      at("orchestratorHarnessProfile must be a harness profile key");
    }

    if (scope.runner !== undefined && !Schema.is(RunnerTarget)(scope.runner)) {
      at("runner must name a worker or a selector, a backend (host or container) and a container profile");
    }
    if (scope.containers !== undefined) {
      if (!Schema.is(ContainerProfiles)(scope.containers)) {
        at("containers must be an object of container profiles, by name");
      } else {
        for (const [name, profile] of Object.entries(scope.containers)) {
          if (name.trim() === "") at("a container profile needs a name");
          if (profile.image?.trim() === "") at(`container profile "${name}" needs its image's name`);
          if (profile.containerfile?.trim() === "")
            at(`container profile "${name}" needs its Containerfile's path`);
          if (profile.image !== undefined && profile.containerfile !== undefined)
            at(`container profile "${name}" names an image and a Containerfile: it is one or the other`);
          if (!absolute(profile.containerfile))
            at(`container profile "${name}": containerfile must be an absolute path`);
          for (const mount of profile.mounts ?? []) {
            if (!absolute(mount.source) || mount.source === "")
              at(`container profile "${name}": a mount's source must be an absolute path`);
            if (mount.target !== undefined && !isAbsolute(mount.target))
              at(`container profile "${name}": a mount's target must be an absolute path`);
          }
          for (const key of Object.keys(profile.env ?? {})) {
            if (!Schema.is(EnvVarName)(key))
              at(`container profile "${name}": "${key}" is not an environment variable name`);
          }
        }
      }
    }

    // Hand-edited defaults: each kind is a discovery key (`workspace:review-env`), or absent.
    const defaults: unknown = scope.harnessProfileDefaults;
    if (defaults !== undefined) {
      if (typeof defaults !== "object" || defaults === null || Array.isArray(defaults)) {
        at("harnessProfileDefaults must be an object with user and subagents keys");
      } else {
        for (const kind of ["user", "subagents"] as const) {
          const value = (defaults as { readonly [key: string]: unknown })[kind];
          if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
            at(`harnessProfileDefaults.${kind} must be a harness profile key`);
          }
        }
      }
    }
  };

  scopeProblems(next);

  // Remote access is top-level only, and its port must be a real one. An absent value is fine:
  // it means off on the default port.
  if (next.remoteAccess !== undefined && !Schema.is(RemoteAccess)(next.remoteAccess)) {
    found.push("remoteAccess must name a port between 1 and 65535");
  }

  const seen = new Set<string>();
  for (const workspace of next.workspaces ?? []) {
    const where = workspace.name || workspace.id || "a workspace";
    if (!workspace.id?.trim()) found.push(`${where} has no id`);
    else if (!Schema.is(WorkspaceId)(workspace.id)) {
      found.push(`workspace id "${workspace.id}" must be a word`);
    } else if (seen.has(workspace.id)) {
      found.push(`two workspaces share the id "${workspace.id}"`);
    } else seen.add(workspace.id);
    if (!workspace.name?.trim()) found.push(`workspace "${workspace.id}" has no name`);

    // A hand-edited file (or a buggy page) can put anything under `remote`: report it as a
    // validation message rather than reading `.url` off a null and throwing out of the route.
    const remote: unknown = workspace.remote;
    if (remote !== undefined) {
      if (typeof remote !== "object" || remote === null) {
        found.push(`${where}: remote must be an object with a url and a workspace`);
      } else {
        const target = remote as { readonly url?: unknown; readonly workspace?: unknown };
        // A remote workspace's settings live on the server that hosts it: carrying both would be
        // two answers to the same question. Refused, not silently ignored.
        if (workspace.settings !== undefined) {
          found.push(`${where} is remote: it cannot also carry settings`);
        }
        if (typeof target.url !== "string" || !isHttpUrl(target.url)) {
          found.push(`${where}: the remote url must be http or https`);
        }
        if (!Schema.is(WorkspaceId)(target.workspace)) {
          found.push(`${where}: the remote workspace id must be a word`);
        }
      }
    }
    scopeProblems(workspace.settings ?? {}, where);
  }

  return found;
}

/** A remote URL is a real http(s) URL: what the gateway will eventually proxy to. */
const isHttpUrl = (value: string): boolean => parseHttpUrl(value) !== undefined;

/** Values nobody set are left out, so the file stays a page of decisions rather than a dump of
 * every default. An empty string is "not set": that is what an emptied text field on the page
 * sends. `null` is tolerated the same way, from a hand edit or an older page. */
function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const kept = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => [k, prune(v)] as const)
      .filter(([, v]) => v !== undefined && v !== null && v !== "");
    return kept.length ? Object.fromEntries(kept) : undefined;
  }
  return value;
}

type ScopeWithProfiles = { readonly containers?: ContainerProfilesDto | undefined };
type FileWithProfiles = ScopeWithProfiles & {
  readonly workspaces?:
    | readonly ({ readonly id: string; readonly settings?: ScopeWithProfiles | undefined } | undefined)[]
    | undefined;
};

const withProfileNames = <S extends ScopeWithProfiles>(pruned: S, sent: ScopeWithProfiles | undefined): S => {
  const names = Object.keys(sent?.containers ?? {});
  if (names.length === 0) return pruned;
  return {
    ...pruned,
    containers: Object.fromEntries(names.map((name) => [name, pruned.containers?.[name] ?? {}])),
  };
};

/** `pruned` with every container profile `sent` names still in it: one that names nothing is a
 * decision (Corvi's own Containerfile, under this name), not an absence. */
const keepEmptyContainerProfiles = <T extends FileWithProfiles>(pruned: T, sent: FileWithProfiles): T => {
  const top = withProfileNames(pruned, sent);
  if (top.workspaces === undefined) return top;
  return {
    ...top,
    workspaces: top.workspaces.map((workspace) => {
      if (workspace === undefined) return workspace;
      const before = sent.workspaces?.find((one) => one?.id === workspace.id)?.settings;
      if (before?.containers === undefined) return workspace;
      return { ...workspace, settings: withProfileNames(workspace.settings ?? {}, before) };
    }),
  };
};

/** The keys of the stored file Corvi does not know: not a setting, and not its own bookkeeping.
 * Own keys only, matched with `Object.hasOwn`, so a prototype-named key (`constructor`) is a key
 * like any other. */
const unknownKeys = (stored: ConfigFile): Record<string, unknown> =>
  Object.fromEntries(Object.entries(stored).filter(([key]) => !Object.hasOwn(ConfigFileSchema.fields, key)));

/**
 * Write the settings and put them into effect.
 *
 * Every setting Corvi knows is the page's: one the page did not send is cleared. That is the only
 * way a JSON body can clear a value — it drops `undefined` — so no field needs a clearing value of
 * its own. What the file holds is kept only for the keys Corvi does not know about (put there by
 * hand, for a version of Corvi that does, and losing them silently would be rude) and for Corvi's
 * own bookkeeping (devices, the built-ins copied), and for the workspaces when the write carries
 * none. The ENV_OVERRIDES locking and the
 * empty-field-means-unset pruning still apply, and a masked secret is the stored value rather than
 * the mask (apps/server/src/settings/server/secrets.ts).
 */
export const writeSettings = (next: Settings): Effect.Effect<SettingsView, BadRequestError> =>
  Effect.gen(function* () {
    const wrong = problems(next);
    if (wrong.length) {
      return yield* new BadRequestError({ message: wrong.join("; ") });
    }

    // The read, merge and write are one serialized mutation: a device revoked between a page's
    // load and its save must not be written back from the stale list the page was handed.
    // Secrets first, before anything is merged: a field the page sent back as a mask keeps what
    // the file holds, and one it left alone stays cleared. The same rule restores a remote
    // workspace's device token.
    yield* updateConfigFile((stored) => {
      const kept = keepStoredContainerSecrets(
        keepStoredRemoteTokens(keepStoredSecrets(next, stored, loaded), stored),
        stored,
      );
      // Everything cleared prunes to nothing, and the file is then an empty object, not the
      // text `undefined`.
      const pruned = prune({
        ...unknownKeys(stored),
        ...kept,
        // The one known key a write leaves alone when it does not send it: the workspaces hold
        // the remote device tokens, and a write that never mentioned them must not unpair them.
        // The page always sends the list, and clears it with an empty one, which JSON keeps.
        workspaces: kept.workspaces ?? stored.workspaces,
        // Devices are managed by the device API, never by a settings-page save: a page that
        // sends the masked device list back leaves what is stored untouched.
        devices: stored.devices,
        // The conversion's record is Corvi's own bookkeeping, never the page's.
        scriptsAndPromptsSplit: stored.scriptsAndPromptsSplit,
      }) as ConfigFile | undefined;
      return keepEmptyContainerProfiles(pruned ?? {}, {
        ...kept,
        workspaces: kept.workspaces ?? stored.workspaces,
      });
    });

    yield* applyConfigFromDisk;
    return yield* settingsView;
  });

/** Make the running server follow the config file as it is on disk now. The settings save runs
 * it after its write, and the watcher for hand edits (`configWatch.ts`) when the file changed
 * under the server. */
export const applyConfigFromDisk: Effect.Effect<void> = Effect.gen(function* () {
  yield* reloadConfig;
  // Remote access is a listener, not just a value: a save that toggles it or moves its port
  // brings the external listener in line now, without a restart.
  yield* runtimeReconcileRemoteAccess();
  // Remote workspaces' event subscriptions follow the same rule: a save that adds, removes or
  // retargets one starts or stops its stream now.
  yield* runtimeReconcileRemoteEvents();
  // Everything the CLIs answered was answered for the settings just replaced: another
  // organisation, another Jira site, another set of environments. Cheaper to ask again than to
  // reason about which.
  runtimeCache().invalidate("");
});

/** A workspace as the page adds one: everything off by default is wrong — a new context is
 * usually another client, with both. */
export const blankWorkspace = (id: string): Config["workspaces"][number] => ({ id, name: "" });
