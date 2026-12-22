import { homedir } from "node:os";
import { existsSync, readFileSync as readFileNodeSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir } from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { Effect, Schema } from "effect";
import { decodePreserving } from "@corvi/contracts/body";
import {
  DEFAULT_ORCHESTRATOR_COOLDOWN_SECONDS,
  DEFAULT_ORCHESTRATOR_MAX_ACTIVE,
} from "@corvi/contracts/config";
import { DEFAULT_POOL_COOLDOWN_SECONDS } from "@corvi/contracts/pools";
import { writeAtomic } from "../../capabilities/files.ts";
import { fs } from "../../capabilities/effect/support.ts";
import {
  DEFAULT_WORKSPACE,
  type Config,
  type SettingsOverrides,
  type Workspace,
} from "@corvi/configuration/config";
import { ConfigFile, devicesFrom, remoteAccessFrom, workspacesFrom } from "./schema.ts";
import { ENV_OVERRIDES } from "../../settings/server/legacySettings.ts";
import { resolveSetting } from "@corvi/configuration/settings";
import { linkClickOf } from "@corvi/contracts/config";
import { TOOLING } from "../../capabilities/os.ts";
import { configDir, defaultArchiveRoot, defaultChangesRoot, env } from "@corvi/configuration/node";

// Pure sync path logic; nothing to wrap in an Effect.
export const configPath = (): string => process.env[env("CONFIG")] ?? join(configDir(), "config.json");

export const expandTilde = (path: string): string =>
  path.startsWith("~") ? join(homedir(), path.slice(1)) : path;

const defaults: Pick<Config, "changesRoot" | "archiveRoot" | "repositoriesDirectory"> = {
  changesRoot: defaultChangesRoot(),
  archiveRoot: defaultArchiveRoot(),
  repositoriesDirectory: homedir(),
};

/**
 * The config file, decoded through its Schema (apps/server/src/workspace/server/schema.ts).
 *
 * Reconciling the synchronous startup read with Effect: the read and decode are built as an
 * Effect so the file boundary has exactly one implementation, but it is run with
 * `Effect.runSync` at startup — config is needed before the first request, this is one small
 * local file, and an async dance here would only move the await into the server's first request.
 * Everything async (the settings page's write path) composes the same Effect.
 */
/** The harness defaults were stored as `harnessDefaults` before the vocabulary split the program
 * from the profile it configures. Read that into the current name and drop it, so the next save
 * writes the new shape. */
const withHarnessProfileDefaults = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if (record["harnessProfileDefaults"] !== undefined) return record;
  const legacy = record["harnessDefaults"];
  if (typeof legacy !== "object" || legacy === null || Array.isArray(legacy)) return record;
  const { harnessDefaults: _legacy, ...rest } = record;
  return { ...rest, harnessProfileDefaults: legacy };
};

const decodeConfigFile = (text: string): Effect.Effect<ConfigFile> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.map(withHarnessProfileDefaults),
    Effect.flatMap((raw) => decodePreserving(ConfigFile, raw)),
    // Tolerance the manual documents: an invalid config file reads as "nothing configured".
    Effect.orElseSucceed(() => ({})),
  );

/** Whether the file is what it says: a missing file is (nothing configured), one that does not
 * parse or decode is not. The tolerant reads above treat both as `{}`; a write nobody asked for —
 * the startup copy of the shipped files — checks this first, so it never replaces a hand-edited
 * file it could not read with a nearly empty one. */
export const configFileIntact = (path: string = configPath()): Effect.Effect<boolean> =>
  existsSync(path)
    ? Effect.gen(function* () {
        const text = yield* Effect.try(() => readFileNodeSync(path, "utf8"));
        yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
          Effect.map(withHarnessProfileDefaults),
          Effect.flatMap((raw) => decodePreserving(ConfigFile, raw)),
        );
        return true;
      }).pipe(Effect.orElseSucceed(() => false))
    : Effect.succeed(true);

/** The file's contents as an Effect: unreadable or undecodable means "nothing configured". */
export const readFile = (path: string = configPath()): Effect.Effect<ConfigFile> =>
  Effect.gen(function* () {
    const text = yield* Effect.try(() => readFileNodeSync(path, "utf8"));
    return yield* decodeConfigFile(text);
  }).pipe(
    // Same tolerance, for a file that cannot be read at all: nothing configured.
    Effect.catch(() => Effect.succeed({})),
  );

/** What is in the file, as it is written. Invalid JSON reads as "nothing configured", which is
 * how a machine with no config at all starts.
 *
 * Sync sibling of readFile (run with Effect.runSync; see the note above): config is needed
 * synchronously at startup. */
export function readFileSync(): ConfigFile {
  // Sync on purpose: config is needed before the first request, and this is one small file.
  return Effect.runSync(readFile());
}

/** Keep one generation of the config beside it: `config.json.bak` holds what the next save
 * replaces. A first save has nothing to keep; anything else that stops the copy stops the save,
 * because overwriting the only copy of a file that may hold a token is not a failure worth
 * having. */
const backupConfig = (): Promise<void> => {
  const backup = `${configPath()}.bak`;
  return copyFile(configPath(), backup).then(
    () => chmod(backup, 0o600),
    (e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    },
  );
};

/** Write the config file for its owner alone: a temp file renamed into place, so a reader sees
 * the old content or the new one and never a half-written file, with the version it replaces
 * kept as `config.json.bak`. The file may hold tokens, so it is created 0600 and chmodded after
 * the rename as well. */
const writeConfigFileNow = async (next: ConfigFile): Promise<void> => {
  // Before the backup is made, so a refused write costs neither the file nor the copy of it.
  // `JSON.stringify(undefined)` is the text `undefined`: a save pruned to nothing once wrote that
  // over the whole configuration.
  const given: unknown = next;
  if (typeof given !== "object" || given === null || Array.isArray(given)) {
    throw new Error(
      `refusing to write a config file that is not an object: ${JSON.stringify(given) ?? "undefined"}`,
    );
  }
  await mkdir(dirname(configPath()), { recursive: true });
  await backupConfig();
  await writeAtomic(configPath(), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await chmod(configPath(), 0o600);
  ownWrite = configFileSignature();
};

/** What tells one version of the config file from the next without reading it: its modification
 * time and its size, or `absent`. */
export const configFileSignature = (path: string = configPath()): string => {
  try {
    const stats = statSync(path);
    return `${stats.mtimeMs}:${stats.size}`;
  } catch {
    return "absent";
  }
};

/** The file as this server last wrote it. Every writer here applies what it wrote itself, so the
 * watcher for hand edits (`settings/server/configWatch.ts`) passes this version by. */
let ownWrite: string | undefined;

export const ownConfigWriteSignature = (): string | undefined => ownWrite;

/** Every config read-modify-write is serialized through this promise chain: the read, the update
 * and the write happen inside one turn, so two device redemptions cannot lose one another and a
 * settings save cannot write a device list read before a revocation back over it. The chain is
 * kept alive after a failed write so the next mutation still runs. */
let configMutations: Promise<unknown> = Promise.resolve();

const serialized = <A>(work: () => Promise<A>): Promise<A> => {
  const run = configMutations.then(work, work);
  configMutations = run.catch(() => undefined);
  return run;
};

/** One serialized config read-modify-write. `update` receives the file as it is on disk right
 * now; `write` is what to persist (the same object it was given writes nothing), `result` is
 * carried back to the caller. Callers reload the runtime snapshot after this; the file is the
 * source of truth and the reload reads it fresh. */
export const mutateConfigFile = <A>(
  update: (current: ConfigFile) => { readonly write: ConfigFile; readonly result: A },
): Effect.Effect<A> =>
  fs(() =>
    serialized(async () => {
      const current = readFileSync();
      const { write, result } = update(current);
      if (write !== current) await writeConfigFileNow(write);
      return result;
    }),
  );

/** The common mutation: no value travels back, only the changed file. */
export const updateConfigFile = (update: (current: ConfigFile) => ConfigFile): Effect.Effect<void> =>
  mutateConfigFile((current) => ({ write: update(current), result: undefined }));

const resolvePath = (value: string): string => {
  const path = expandTilde(value);
  if (!isAbsolute(path)) throw new Error(`config path must be absolute: ${path}`);
  return path;
};

/**
 * The file and the environment, resolved into what the rest of the code reads. The precedence
 * chain — environment variable > workspace > global > default — is stated once, in
 * @corvi/configuration/settings. The global fields below carry the global scope's answer
 * (environment > file > default); each workspace's `settings` hold its overrides, with the
 * paths resolved like the global ones. The per-workspace tolerance (skip entries without a
 * truthy id and name) is applied by workspacesFrom.
 */

/** A workspace whose path overrides are resolved like the global ones: `~` expanded and made
 * absolute. A relative one is dropped rather than thrown out of the load: one hand-mangled
 * workspace must not cost the rest of the configuration (the tolerance `workspacesFrom`
 * states). */
const withResolvedPaths = (workspace: Workspace): Workspace => {
  const settings = workspace.settings;
  if (!settings) return workspace;
  const next: SettingsOverrides = { ...settings };
  for (const key of ["changesRoot", "archiveRoot", "repositoriesDirectory"] as const) {
    const value = next[key];
    if (value === undefined) continue;
    try {
      next[key] = resolvePath(value);
    } catch {
      delete next[key];
    }
  }
  return { ...workspace, settings: next };
};
export function readConfig(): Config {
  const file = readFileSync();
  const workspaces = workspacesFrom(file.workspaces).map(withResolvedPaths);
  // The open cap is the one known field that may stay absent when resolved, so its raw value is
  // kept out of the spread rather than overridden: a cleared (null) cap is no cap.
  const { orchestratorMaxOpen: maxOpenInFile, ...fileFields } = file;
  return {
    // The file's unknown keys ride along into the resolved config: every boundary that decodes a
    // file keeps the keys it does not know about. Every known field below overrides its raw
    // counterpart.
    ...fileFields,
    changesRoot: resolvePath(
      resolveSetting({
        env: ENV_OVERRIDES.changesRoot,
        global: file.changesRoot,
        fallback: defaults.changesRoot,
      }),
    ),
    archiveRoot: resolvePath(
      resolveSetting({
        env: ENV_OVERRIDES.archiveRoot,
        global: file.archiveRoot,
        fallback: defaults.archiveRoot,
      }),
    ),
    repositoriesDirectory: resolvePath(
      resolveSetting({
        env: ENV_OVERRIDES.repositoriesDirectory,
        global: file.repositoriesDirectory,
        fallback: defaults.repositoriesDirectory,
      }),
    ),
    notificationSound: resolveSetting({ global: file.notificationSound, fallback: true }),
    notifications: file.notifications ?? {},
    contextMenu: resolveSetting({ global: file.contextMenu, fallback: true }),
    terminalLinkClick: linkClickOf(file.terminalLinkClick),
    pageLinkClick: linkClickOf(file.pageLinkClick),
    // The plan template is literal Markdown. The shipped default is a lone `# `: a new idea opens
    // on a heading line, so the first thing typed is the change's name. An empty value is a value
    // — clearing the setting leaves new plans empty.
    planTemplate: resolveSetting({ global: file.planTemplate, fallback: "# " }),
    // No workflow unless one is chosen: a change works as it always did until a template is set.
    defaultWorkflow: resolveSetting({ global: file.defaultWorkflow, fallback: "" }),
    harnessProfileDefaults: file.harnessProfileDefaults ?? {},
    orchestratorMaxActive: resolveSetting({
      global: file.orchestratorMaxActive ?? undefined,
      fallback: DEFAULT_ORCHESTRATOR_MAX_ACTIVE,
    }),
    // No cap on open changes unless one is set: the key stays absent rather than undefined.
    ...(maxOpenInFile === undefined || maxOpenInFile === null ? {} : { orchestratorMaxOpen: maxOpenInFile }),
    orchestratorCooldownSeconds: resolveSetting({
      global: file.orchestratorCooldownSeconds ?? undefined,
      fallback: DEFAULT_ORCHESTRATOR_COOLDOWN_SECONDS,
    }),
    // Empty is the scope's default user harness profile, as an absent value is.
    orchestratorHarnessProfile: resolveSetting({
      global: file.orchestratorHarnessProfile?.trim() || undefined,
      fallback: "",
    }),
    workspaces: workspaces.length ? workspaces : [DEFAULT_WORKSPACE],
    // The extensions' own settings, passed through untouched: the core does not look inside.
    // Always a key, absent or not — the refill is Object.assign over the one config object, and
    // a key left out here would survive a settings write that emptied the bag.
    extensionSettings: file.extensionSettings,
    // The paired devices, always an array so a verification reads the same shape whether or not
    // anything is paired yet. Filtered per item, like workspaces: one bad entry must not cost
    // the rest of the file.
    devices: devicesFrom(file.devices),
    // The external listener's settings, always present: an absent or malformed file value means
    // off on the default port, not a decode failure.
    remoteAccess: remoteAccessFrom(file.remoteAccess),
    runner: file.runner ?? {},
    pools: file.pools ?? [],
    poolCooldownSeconds: file.poolCooldownSeconds ?? DEFAULT_POOL_COOLDOWN_SECONDS,
    containerVariables: { ...(file.containerVariables ?? {}) },
    // The harnesses turned off globally: always a list, empty when none is.
    disabledHarnesses: (file.disabledHarnesses ?? []).map((id) => id.trim()).filter((id) => id !== ""),
    // The global entries of the environment every CLI runs with, `~` expanded at use; a
    // workspace's own entries override them key by key (settingsFor).
    env: { ...(file.env ?? {}) },
    worktreeCopy: resolveSetting({
      env: ENV_OVERRIDES.worktreeCopy,
      global: file.worktreeCopy,
      fallback: TOOLING,
      parse: (raw) =>
        raw
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean),
    }),
  };
}

/** Remove in-place config mutation: callers swap the immutable `Config` snapshot in `runtime.ts`. */
