/**
 * The orchestrator's settings, read and written for one workspace: the two caps, the cooldown,
 * and the harness profile its pane runs. The Orchestrator tab edits them in place; they are the
 * same keys the settings page shows, at the workspace's level.
 *
 * A write changes only the workspace's own values, through the config file's one serialized
 * mutation, and is checked by the settings' own rules (`problems`) before anything is written.
 */
import { Effect } from "effect";

import type { SettingsOverridesDto } from "@corvi/contracts/config";
import { BadRequestError } from "@corvi/contracts/errors";
import type { OrchestratorSettingsDto, OrchestratorSettingsPatchDto } from "@corvi/contracts/orchestrator";

import { announce } from "../../capabilities/bus.ts";
import { orchestratorHarnessProfileKey } from "../../harnesses/server/env.ts";
import { problems } from "../../settings/server/settings.ts";
import {
  type ConfigFile,
  reloadConfig,
  settingsOf,
  updateConfigFile,
  workspaceById,
  type Workspace,
} from "../../workspace/server/index.ts";

/** A value a level sets, or undefined for silence: `null` is a cleared value. */
const setValue = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

/** The orchestrator's settings as `workspace` has them now. */
export const orchestratorSettings = (workspace: Workspace): OrchestratorSettingsDto => {
  const own = workspace.settings ?? {};
  const effective = settingsOf(workspace);
  const maxActive = setValue(own.orchestratorMaxActive);
  const maxOpen = setValue(own.orchestratorMaxOpen);
  const cooldownSeconds = setValue(own.orchestratorCooldownSeconds);
  const harnessProfile = own.orchestratorHarnessProfile?.trim();
  return {
    workspace: workspace.id,
    own: {
      ...(maxActive === undefined ? {} : { maxActive }),
      ...(maxOpen === undefined ? {} : { maxOpen }),
      ...(cooldownSeconds === undefined ? {} : { cooldownSeconds }),
      ...(harnessProfile ? { harnessProfile } : {}),
    },
    effective: {
      maxActive: effective.orchestratorMaxActive,
      ...(effective.orchestratorMaxOpen === undefined ? {} : { maxOpen: effective.orchestratorMaxOpen }),
      cooldownSeconds: effective.orchestratorCooldownSeconds,
      harnessProfile: orchestratorHarnessProfileKey(workspace),
    },
  };
};

type OrchestratorKey =
  | "orchestratorMaxActive"
  | "orchestratorMaxOpen"
  | "orchestratorCooldownSeconds"
  | "orchestratorHarnessProfile";

/** The workspace's own settings with the patch applied: a value sets its key, `null` (or a blank
 * profile) removes it. Nothing left is no settings at all, not an empty object. */
const patched = (
  settings: SettingsOverridesDto | undefined,
  patch: OrchestratorSettingsPatchDto,
): SettingsOverridesDto | undefined => {
  const next: Record<string, unknown> = { ...settings };
  const apply = (key: OrchestratorKey, value: number | string | null | undefined): void => {
    if (value === undefined) return;
    if (value === null || value === "") delete next[key];
    else next[key] = value;
  };
  apply("orchestratorMaxActive", patch.maxActive);
  apply("orchestratorMaxOpen", patch.maxOpen);
  apply("orchestratorCooldownSeconds", patch.cooldownSeconds);
  apply("orchestratorHarnessProfile", patch.harnessProfile === null ? null : patch.harnessProfile?.trim());
  return Object.keys(next).length === 0 ? undefined : (next as SettingsOverridesDto);
};

/** A workspace as the config file lists it. */
type WorkspaceEntry = NonNullable<ConfigFile["workspaces"]>[number];

/** A workspace entry with `settings` set, or without the key when there are none. */
const withSettings = (entry: WorkspaceEntry, settings: SettingsOverridesDto | undefined): WorkspaceEntry => {
  const { settings: _old, ...rest } = entry;
  return settings === undefined ? rest : { ...rest, settings };
};

/** Change `workspace`'s own orchestrator settings, and answer them as they now are. A workspace
 * the file does not list yet (the built-in default one) is written into it. */
export const writeOrchestratorSettings = (
  workspace: Workspace,
  patch: OrchestratorSettingsPatchDto,
): Effect.Effect<OrchestratorSettingsDto, BadRequestError> =>
  Effect.gen(function* () {
    // A remote workspace's settings live on the server that hosts it: there is nothing here to
    // write, and an entry with both `remote` and `settings` is not a valid one.
    if (workspace.remote !== undefined) {
      return yield* new BadRequestError({
        message: `the workspace ${workspace.id} is hosted on another server: its orchestrator settings live there`,
      });
    }
    const settings = patched(workspace.settings, patch);
    const wrong = problems({
      workspaces: [
        { id: workspace.id, name: workspace.name, ...(settings === undefined ? {} : { settings }) },
      ],
    });
    if (wrong.length > 0) return yield* new BadRequestError({ message: wrong.join("; ") });
    yield* updateConfigFile((stored) => {
      const listed = stored.workspaces ?? [];
      const known = listed.some((entry) => entry.id === workspace.id);
      // A workspace the file does not list yet needs writing only when it now sets something.
      if (!known && settings === undefined) return stored;
      const workspaces = known
        ? listed.map((entry) =>
            entry.id === workspace.id ? withSettings(entry, patched(entry.settings, patch)) : entry,
          )
        : [...listed, withSettings({ id: workspace.id, name: workspace.name }, settings)];
      return { ...stored, workspaces };
    });
    yield* reloadConfig;
    // The caps and the cooldown are part of the orchestrator's status: its parked wait and the
    // Feedback page's Orchestrator tab re-read on the Feedback page's own event.
    yield* Effect.sync(() => announce("feedback"));
    return orchestratorSettings(workspaceById(workspace.id));
  });
