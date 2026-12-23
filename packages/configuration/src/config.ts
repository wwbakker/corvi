/**
 * The configuration vocabulary: what a workspace is and what the resolved config holds.
 *
 * These are the types every module speaks — the platform (`@corvi/contracts/workspace`,
 * `apps/server/src/capabilities/shell.ts`), the integration contract, and the loaders — so they live in
 * the configuration package rather than in the module that happens to read the file. The loading,
 * the file schema and the settings precedence chain are the package's `./settings` and the
 * app's workspace server.
 */

import type { MachinesSettingsDto } from "@corvi/contracts/machines";
import type { Device } from "./devices.ts";
import type { SessionEnvironmentChoiceDto } from "@corvi/contracts/runners";
import type {
  HarnessProfileDefaultsDto,
  RemoteAccessDto,
  RemoteWorkspaceDto,
  ResolvedDto,
} from "@corvi/contracts/config";

/** The harness each kind of pane starts when nothing more specific says: a discovery key. */
export type HarnessProfileDefaults = HarnessProfileDefaultsDto;

/** Where a remote workspace lives, as a domain value: the contract's record, named once here. */
export type RemoteWorkspace = RemoteWorkspaceDto;

/**
 * The settings, complete: every setting Corvi knows, in the one shape both levels hold. At the
 * global level these are the settings; inside a workspace they are the overrides of them, key by
 * key. Every key is optional — an absent value means "not set" and the next level down answers.
 */
export type SettingsOverrides = {
  /** Where per-change directories (worktrees, change.json) are created. */
  changesRoot?: string;
  /** Where completed changes are moved, so the changes root holds the work in flight. A
   * setting of its own rather than a child of `changesRoot`: an archive can live on another
   * disk, and listing the changes root never has to filter it out. */
  archiveRoot?: string;
  /** Directory the repository browser opens on. The browser is unbounded — it can walk anywhere
   * under `/` from here — so this is a starting point, not a boundary. */
  repositoriesDirectory?: string;
  /** Whether a notification plays the system sound; the settings page's one notification
   * decision so far. */
  notificationSound?: boolean;
  /** How each kind of event tells you: `off`, `toast`, `silent` or `sound`, by kind. Entries resolve
   * per kind, as `env` does. */
  notifications?: Record<string, string>;
  /** Whether right-clicking shows the browser's own menu — Chromium's, which the host draws in the
   * app window because Electron has none of its own. A page that handles its own right-click (the
   * terminal, whose menu is the page's own) is untouched either way. See docs/manual/interface.md. */
  contextMenu?: boolean;
  /** What a left click on a link in a terminal does: `tab`, `external` or `none` (any other value
   * reads as the default, `tab`). */
  terminalLinkClick?: string;
  /** What a left click on a web link in Corvi's own pages does, the same way. */
  pageLinkClick?: string;
  /** The starting text of a new idea's PLAN.md, seeded into the wizard's plan editor: literal
   * Markdown, nothing filled in. An empty value means no template — a plan starts empty. */
  planTemplate?: string;
  /** The workflow template a new change starts with, by id or key (`feature`,
   * `workspace:feature`). An empty value means a change starts without a workflow. */
  defaultWorkflow?: string;
  /** The harness user panes and new subagents start when a change names none, at each scope. Keys
   * merge per field: a workspace naming only `user` keeps the global `subagents`. */
  harnessProfileDefaults?: HarnessProfileDefaults;
  /** How many of the changes the feedback orchestrator started may have an agent working at
   * once. */
  orchestratorMaxActive?: number | null;
  /** How many of the changes the feedback orchestrator started may be open at once, working or
   * waiting. Absent means no limit. */
  orchestratorMaxOpen?: number | null;
  /** How long, in seconds, a started change keeps its slot after its agent stops working. */
  orchestratorCooldownSeconds?: number | null;
  /** The harness profile the feedback orchestrator's pane runs, by discovery key; empty means
   * the scope's default user harness profile. */
  orchestratorHarnessProfile?: string;
  /** IDE and build-tool directories copied from the repository into a new worktree, with the
   * paths inside them rewritten. Empty disables it. See `apps/server/src/capabilities/os.ts`. */
  worktreeCopy?: string[];
  /** Which extensions exist here, by name (see apps/server/src/integrations/). Absent means all
   * of them; an empty list means none. */
  extensions?: string[];
  /** The harnesses turned off here, by id. A workspace's list replaces the global one. */
  disabledHarnesses?: string[];
  /** Settings the extensions declared: `extensionSettings[name][key]` holds the field the
   * extension's `settings` declaration names, which is where the extension reads it back. A
   * value is one string or a list of them. The core carries the bag without looking inside. */
  extensionSettings?: Record<string, Record<string, string | string[]>>;
  /**
   * Added to the environment of every CLI run in this scope. This is how two clients stop
   * fighting over one login: `GH_CONFIG_DIR` for another GitHub account, `AZURE_CONFIG_DIR` for
   * another tenant, `JIRA_API_TOKEN` for another site. Entries resolve per key: a workspace
   * entry beats the global one for its key and leaves the others inherited. `~` is expanded.
   */
  env?: Record<string, string>;
  /** The machines and pools the changes here may use, in order; new work runs in the first. A
   * workspace's list replaces the global one. */
  runsOn?: string[];
  /** How a change's terminals run when nothing nearer says. Fields resolve one by one. */
  runner?: SessionEnvironmentChoiceDto;
  /** How long, in seconds, an agent that stops working keeps its active slot in its pool. */
  poolCooldownSeconds?: number | null;
  /** The values of the variables container profiles name (`env:` in a `.container.md` file), by
   * variable name: secrets. Entries resolve per key, a workspace's over the global one. */
  containerVariables?: Record<string, string>;
};

/**
 * A context you work in: a client, or your own projects. Which changes you are looking at, and
 * where its repositories live and which integrations apply, since a personal project has no Jira
 * issue and no Azure pipeline and should not be asked about either. An identity plus a scope:
 * `settings` overrides the global settings key by key.
 */
export type Workspace = {
  /** Stable, and recorded in a change: renaming the name must not orphan anything. */
  id: string;
  name: string;
  /** This workspace's settings: the same shape as the global level, overriding it key by key. */
  settings?: SettingsOverrides;
  /** Where this workspace is hosted, when it is not local. Mutually exclusive with `settings`:
   * its settings live on the server that hosts it. */
  remote?: RemoteWorkspace;
};

export { DEFAULT_WORKSPACE } from "@corvi/contracts/config";

/** What applies in one scope: the resolved contract's fields without the top-level sections,
 * with the extension bag merged rather than optional. */
export type EffectiveSettings = Omit<
  ResolvedDto,
  "devices" | "machines" | "remoteAccess" | "workspaces" | "extensionSettings"
> & {
  /** The extension bags, merged per extension and per key across the two levels. */
  extensionSettings: Record<string, Record<string, string | string[]>>;
};

/**
 * File-based config, read once at startup and resolved into what the rest of the code reads:
 * the global scope's answers (environment variable → file → default) on the top level, and each
 * workspace's overrides beside them. `settingsFor` (`./settings`) resolves one scope from the
 * two. Environment variables still win, so tests and one-off runs need no file.
 */
/** The resolved configuration: the contract's resolved fields, with this package's workspace
 * value beside them. Environment variables still win at read time, so tests and one-off runs
 * need no file. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export type Config = Mutable<Omit<ResolvedDto, "workspaces">> & {
  workspaces: Workspace[];
};

/**
 * The config file's own shape, as it is written on disk: every key optional, because an absent
 * value means "the default". This is also the settings page's write shape (the settings
 * module's `Settings`). The Effect Schema that decodes it lives in
 * `apps/server/src/workspace/server/schema.ts`, which checks itself against this type.
 */
export type ConfigFile = SettingsOverrides & {
  /** The devices paired to this server, as the file holds them; only token hashes are stored. */
  devices?: Device[];
  /** The pools of each machine, by its id, as the file holds them; `local` is this one. */
  machines?: MachinesSettingsDto;
  /** The external listener, as the file holds it; absent means off on the default port. */
  remoteAccess?: RemoteAccessDto;
  /** The ids of the migrations done on this installation (the server's `src/migrations`). */
  migrations?: readonly string[];
  /** The contexts you switch between, as the file holds them. Decoded with the per-item
   * tolerance in `workspacesFrom`, so the schema sees them more loosely than this. */
  workspaces?: Workspace[];
};
