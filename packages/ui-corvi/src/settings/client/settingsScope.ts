import { DEFAULT_WORKSPACE, type ResolvedDto as Config, type WorkspaceDto } from "@corvi/contracts/config";
import type { Settings } from "../model.ts";

/**
 * A workspace's settings: the same shape as the top level, overriding it key by key. Writable, so
 * the draft's edits copy-and-drop keys freely.
 */
export type Overrides = {
  -readonly [K in keyof NonNullable<WorkspaceDto["settings"]>]: NonNullable<WorkspaceDto["settings"]>[K];
};

/**
 * The scope on screen, as a section form sees it.
 *
 * A form never resolves the inheritance chain itself: the page builds one of these from the
 * draft and the effective settings, so every section reads a value, inherits one and writes a
 * decision the same way.
 */
export type SettingsScope = {
  /** "global", or the selected workspace's index into the draft's list. */
  readonly at: "global" | number;
  /** This scope's own value for a setting; `undefined` means "not set here". */
  value<K extends keyof Overrides>(key: K): Overrides[K];
  /** What applies when this scope sets nothing: the global value over the effective one. */
  inherited<K extends keyof Overrides>(key: K): Overrides[K];
  /** Write this scope's decision. */
  set<K extends keyof Overrides>(key: K, next: Overrides[K]): void;
  /** Drop this scope's decision: a workspace inherits the global one again, the global level
   * takes the default (the save clears a key the draft does not hold). */
  drop(key: keyof Overrides): void;
  /** The environment variable overriding the setting, when one does. */
  lock(field: string): string | undefined;
};

/** A value an extension's settings bag holds: one string or a list of them. */
type BagValue = string | string[] | undefined;

/** The draft as one scope on screen sees it: which workspace that is, and every read and write a
 * section makes there — the core settings through `sectionScope`, an extension's through the
 * bag functions. The inheritance chain is resolved here, once, and never by a form. */
export type ScopedDraft = {
  /** The scope actually shown: an out-of-range workspace index falls back to "global". */
  readonly scope: "global" | number;
  readonly list: WorkspaceDto[];
  /** The workspace on screen; the synthetic Default workspace when none is configured yet. */
  readonly workspace: WorkspaceDto | undefined;
  /** A remote workspace's settings live on the server that hosts it. */
  readonly remoteWorkspace: boolean;
  readonly setWorkspaces: (index: number, next: WorkspaceDto) => void;
  readonly inherited: SettingsScope["inherited"];
  readonly setSetting: SettingsScope["set"];
  readonly sectionScope: SettingsScope;
  readonly bagValue: (name: string, key: string) => BagValue;
  readonly inheritedBagValue: (name: string, key: string) => BagValue;
  readonly setBagValue: (name: string, key: string, next: string | string[]) => void;
  /** Drop this scope's value for an extension's setting: the save clears it. */
  readonly dropBagValue: (name: string, key: string) => void;
};

/** Resolve the draft for the selected scope. `set` patches the draft at the top level. */
export const scopeDraft = ({
  draft,
  effective,
  selectedScope,
  lock,
  set,
}: {
  draft: Settings;
  effective: Config;
  selectedScope: "global" | number;
  lock: (field: string) => string | undefined;
  set: (patch: Settings) => void;
}): ScopedDraft => {
  // The scope on screen. A workspace that is not configured yet — the default one, when no
  // workspace exists — reads as DEFAULT_WORKSPACE and materializes into the draft on first edit.
  const list: WorkspaceDto[] = draft.workspaces ?? [];
  // A workspace can disappear under the view — removed here, or by a hand edit to the file. An
  // index outside the list would quietly read as the Default workspace, so an out-of-range scope
  // is the global level. Index 0 is kept on an empty list: that is the synthetic Default
  // workspace the page offers before any is configured.
  const scope: "global" | number =
    typeof selectedScope === "number" && selectedScope >= Math.max(list.length, 1) ? "global" : selectedScope;
  const workspace = scope === "global" ? undefined : (list[scope] ?? DEFAULT_WORKSPACE);
  const own: Overrides = workspace?.settings ?? {};
  // A remote workspace's settings live on the server that hosts it: it has no settings fields
  // here, only its Context (where the target and token are edited).
  const remoteWorkspace = workspace?.remote !== undefined;

  const setWorkspaces = (index: number, next: WorkspaceDto): void => {
    const workspaces = [...list];
    workspaces[index] = next;
    set({ workspaces });
  };
  const setOwn = (patch: Overrides): void => {
    if (!workspace || scope === "global") return;
    setWorkspaces(scope, { ...workspace, settings: { ...own, ...patch } });
  };
  /** This scope's own value for a setting; `undefined` means "not set here". */
  const value = <K extends keyof Overrides>(key: K): Overrides[K] =>
    scope === "global" ? (draft[key] as Overrides[K]) : own[key];
  /** What applies when this scope sets nothing: the global value (draft edits included) over
   * the effective one — which is what the placeholder shows. */
  const inherited = <K extends keyof Overrides>(key: K): Overrides[K] =>
    scope === "global"
      ? ((effective as unknown as Overrides)[key] as Overrides[K])
      : ((draft[key] ?? (effective as unknown as Overrides)[key]) as Overrides[K]);
  const setSetting = <K extends keyof Overrides>(key: K, next: Overrides[K]): void => {
    if (scope === "global") set({ [key]: next } as Partial<Settings>);
    else setOwn({ [key]: next } as Overrides);
  };
  /** Drop this scope's decision: a workspace inherits the global one again, the global level
   * takes the default. */
  const dropSetting = (key: keyof Overrides): void => {
    if (scope === "global") {
      set({ [key]: undefined } as Partial<Settings>);
      return;
    }
    if (!workspace) return;
    const settings = { ...own };
    delete settings[key];
    setWorkspaces(scope, { ...workspace, settings });
  };

  // The one view of the scope a section form gets: what it sets, what it inherits and the writes
  // that change it. The page resolves the chain; a form never does.
  const sectionScope: SettingsScope = {
    at: scope,
    value,
    inherited,
    set: setSetting,
    drop: dropSetting,
    lock,
  };

  // The extensions' settings live in the bag, under the extension's own name, at both scopes. A
  // value is one string or a list of them; the save prunes an empty string — empty means unset —
  // while an empty list is written as one.
  const bag = scope === "global" ? draft.extensionSettings : own.extensionSettings;
  const inheritedBag =
    scope === "global"
      ? effective.extensionSettings
      : (draft.extensionSettings ?? effective.extensionSettings);
  const bagValue = (name: string, key: string): string | string[] | undefined => bag?.[name]?.[key];
  const inheritedBagValue = (name: string, key: string): string | string[] | undefined =>
    inheritedBag?.[name]?.[key];
  const setBagValue = (name: string, key: string, next: string | string[]): void => {
    const patch = {
      extensionSettings: {
        ...bag,
        [name]: { ...(bag?.[name] ?? {}), [key]: next },
      },
    } as Overrides;
    if (scope === "global") set(patch as Partial<Settings>);
    else setOwn(patch);
  };
  /** Drop this scope's value for an extension's setting, as `drop` does for a core one. */
  const dropBagValue = (name: string, key: string): void => {
    const fields = { ...(bag?.[name] ?? {}) };
    delete fields[key];
    const extensionSettings = { ...bag, [name]: fields };
    if (!Object.keys(fields).length) delete extensionSettings[name];
    if (scope === "global") {
      set({ extensionSettings } as Partial<Settings>);
      return;
    }
    if (!workspace) return;
    const settings = { ...own, extensionSettings };
    setWorkspaces(scope, { ...workspace, settings });
  };

  return {
    scope,
    list,
    workspace,
    remoteWorkspace,
    setWorkspaces,
    inherited,
    setSetting,
    sectionScope,
    bagValue,
    inheritedBagValue,
    setBagValue,
    dropBagValue,
  };
};
