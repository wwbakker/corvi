import { useHere } from "../../machines/here.ts";
import { type JSX, useEffect, useState } from "react";
import type { Harness } from "@corvi/contracts/harness-profiles";
import { DEFAULT_LINK_CLICK, LINK_CLICKS, linkClickOf, type LinkClick } from "@corvi/contracts/config";
import {
  EVENT_GROUPS,
  EVENT_KIND_INFO,
  kindsOfGroup,
  notificationLevelOf,
  NotificationLevelSchema,
  type EventKind,
  type NotificationLevel,
} from "@corvi/contracts/event-log";
import { apiClient } from "../../app-root/api.ts";
import {
  CheckField,
  DirectoryField,
  EnvEditor,
  Field,
  ListEditor,
  MarkdownField,
} from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";
import { offMark, offeredHarnessProfiles } from "../../harnesses/offered.ts";

/**
 * The core scoped sections: where changes live, what a worktree inherits, a new idea's plan
 * template and default workflow, the environment variables a scope adds, and the two window behaviours.
 *
 * Each draws this scope's value over the inherited placeholder and hands the decision back
 * through `scope` — the page owns the inheritance chain and the draft.
 */

export function LocationsSection({
  scope,
  workspaceId,
}: {
  scope: SettingsScope;
  /** The workspace the directory picker opens against; the global scope has none. */
  workspaceId?: string;
}): JSX.Element {
  return (
    <div className="form">
      <DirectoryField
        label="Changes root"
        hint="One directory per change: its worktrees and its change.json."
        value={scope.value("changesRoot")}
        placeholder={scope.inherited("changesRoot")}
        locked={scope.lock("changesRoot")}
        workspace={workspaceId}
        onChange={(changesRoot) => scope.set("changesRoot", changesRoot)}
      />
      <DirectoryField
        label="Archive root"
        hint="Where completed changes are moved, so the changes root holds the work in flight."
        value={scope.value("archiveRoot")}
        placeholder={scope.inherited("archiveRoot")}
        locked={scope.lock("archiveRoot")}
        workspace={workspaceId}
        onChange={(archiveRoot) => scope.set("archiveRoot", archiveRoot)}
      />
      <DirectoryField
        label="Repositories directory"
        hint="Where the repository browser opens. From there it can walk anywhere on the machine — the setting picks the starting point, it does not fence anything in."
        value={scope.value("repositoriesDirectory")}
        placeholder={scope.inherited("repositoriesDirectory")}
        locked={scope.lock("repositoriesDirectory")}
        workspace={workspaceId}
        onChange={(repositoriesDirectory) => scope.set("repositoriesDirectory", repositoriesDirectory)}
      />
    </div>
  );
}

export function WorktreesSection({
  scope,
  toolingDefault,
  onRestoreDefaults,
}: {
  scope: SettingsScope;
  /** What the setting is when it is not set, so offering it back can name it. */
  toolingDefault: readonly string[];
  onRestoreDefaults: () => void;
}): JSX.Element {
  const here = useHere();
  return (
    <div className="form">
      <ListEditor
        label="Copied from the repository"
        hint="IDE and build-tool state, with the paths inside it rewritten to the worktree. Not build output: recreating that is a build, and a stale copy is worse than none."
        values={scope.value("worktreeCopy") ?? scope.inherited("worktreeCopy") ?? []}
        placeholder=".idea"
        locked={scope.lock("worktreeCopy")}
        note={
          scope.at !== "global" && scope.value("worktreeCopy") === undefined
            ? `inherited from ${here.name}`
            : undefined
        }
        onInherit={
          scope.at !== "global" && scope.value("worktreeCopy") !== undefined
            ? () => scope.drop("worktreeCopy")
            : undefined
        }
        onChange={(worktreeCopy) => scope.set("worktreeCopy", worktreeCopy)}
      />
      {scope.at === "global" && scope.lock("worktreeCopy") === undefined && (
        <button className="link" onClick={onRestoreDefaults}>
          restore the defaults ({toolingDefault.join(" ")})
        </button>
      )}
    </div>
  );
}

/** A whole-number setting typed into a field: empty is "not set here" (the workspace inherits,
 * the global level takes the default); anything else is kept only when it is a whole number of
 * at least `min`. */
export const wholeNumberSetting = (
  scope: SettingsScope,
  key:
    "orchestratorMaxActive" | "orchestratorMaxOpen" | "orchestratorCooldownSeconds" | "poolCooldownSeconds",
  raw: string,
  min: number,
): void => {
  const text = raw.trim();
  if (text === "") {
    scope.drop(key);
    return;
  }
  const count = Number(text);
  if (Number.isInteger(count) && count >= min) scope.set(key, count);
};

export function IdeationSection({ scope }: { scope: SettingsScope }): JSX.Element {
  return (
    <div className="form wide">
      <MarkdownField
        label="Plan template"
        hint="The starting text of a new idea's PLAN.md, in the wizard's plan editor. Literal Markdown — nothing is filled in. The shipped default is a lone # line, so the first thing typed is the change's name; clearing this leaves new plans empty."
        value={scope.value("planTemplate")}
        placeholder={scope.inherited("planTemplate")}
        onChange={(planTemplate) => scope.set("planTemplate", planTemplate)}
      />
      <Field
        label="Default workflow"
        hint="The workflow template a new change starts on, by id (feature) or key (builtin:feature); the wizard can pick another. Empty: new changes start without a workflow."
        value={scope.value("defaultWorkflow")}
        placeholder={scope.inherited("defaultWorkflow") || "none"}
        locked={scope.lock("defaultWorkflow")}
        onChange={(defaultWorkflow) => scope.set("defaultWorkflow", defaultWorkflow)}
      />
      <Field
        label="Orchestrator: changes working at once"
        hint="How many of the changes the feedback orchestrator started may have an agent working at the same time. A change that waits for you, or whose work is finished, frees its slot. A whole number, 1 or more."
        value={scope.value("orchestratorMaxActive")?.toString()}
        placeholder={String(scope.inherited("orchestratorMaxActive") ?? 3)}
        locked={scope.lock("orchestratorMaxActive")}
        onChange={(raw) => wholeNumberSetting(scope, "orchestratorMaxActive", raw, 1)}
      />
      <Field
        label="Orchestrator: changes open at most"
        hint="How many of the changes the feedback orchestrator started may be open at once, working or waiting for you. A change frees its place when it is completed or cancelled. A whole number, 1 or more; empty: no limit."
        value={scope.value("orchestratorMaxOpen")?.toString()}
        placeholder={scope.inherited("orchestratorMaxOpen")?.toString() ?? "no limit"}
        locked={scope.lock("orchestratorMaxOpen")}
        onChange={(raw) => wholeNumberSetting(scope, "orchestratorMaxOpen", raw, 1)}
      />
      <Field
        label="Orchestrator: cooldown, in seconds"
        hint="How long a change the orchestrator started keeps its slot after its agent stops working, so an answer you type straight away does not let another change start in between. 0 frees the slot at once."
        value={scope.value("orchestratorCooldownSeconds")?.toString()}
        placeholder={String(scope.inherited("orchestratorCooldownSeconds") ?? 60)}
        locked={scope.lock("orchestratorCooldownSeconds")}
        onChange={(raw) => wholeNumberSetting(scope, "orchestratorCooldownSeconds", raw, 0)}
      />
      <Field
        label="Orchestrator: harness profile"
        hint="The harness profile the feedback orchestrator's own pane runs, by key (workspace:deep-review). Empty: the default user harness profile. The Orchestrator tab offers the profiles to pick from."
        value={scope.value("orchestratorHarnessProfile")}
        placeholder={scope.inherited("orchestratorHarnessProfile") || "default user harness profile"}
        locked={scope.lock("orchestratorHarnessProfile")}
        onChange={(raw) => {
          const key = raw.trim();
          if (key !== "") scope.set("orchestratorHarnessProfile", key);
          else scope.drop("orchestratorHarnessProfile");
        }}
      />
    </div>
  );
}

export function EnvironmentSection({
  scope,
  inheritedEnv,
}: {
  scope: SettingsScope;
  /** The global environment this workspace falls back to, draft edits included. */
  inheritedEnv: Record<string, string>;
}): JSX.Element {
  return (
    <div className="form">
      <EnvEditor
        env={scope.value("env") ?? {}}
        inherited={scope.at === "global" ? {} : inheritedEnv}
        onChange={(env) => scope.set("env", Object.keys(env).length ? env : undefined)}
      />
    </div>
  );
}

const LEVEL_LABELS: Readonly<Record<NotificationLevel, string>> = {
  off: "Off",
  toast: "Message inside Corvi",
  silent: "Desktop notification, no sound",
  sound: "Desktop notification with sound",
};

/** A label inside a sentence: only its first letter changes, since "Corvi" is a name. */
const midSentence = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

/** How one kind of event tells you, in this scope: its own choice, or what it falls back to. */
function NotificationLevelField({ scope, kind }: { scope: SettingsScope; kind: EventKind }): JSX.Element {
  const here = useHere();
  const own = scope.value("notifications");
  const chosen = own?.[kind];
  const fallback = notificationLevelOf(
    scope.at === "global" ? undefined : scope.inherited("notifications"),
    kind,
  );
  const choose = (level: string): void => {
    const { [kind]: _before, ...others } = own ?? {};
    const next = level === "" ? others : { ...others, [kind]: level };
    if (Object.keys(next).length === 0) scope.drop("notifications");
    else scope.set("notifications", next);
  };
  return (
    <label className="notification-level">
      <span>{EVENT_KIND_INFO[kind].label}</span>
      <select
        // A level Corvi does not know is not set.
        value={chosen !== undefined && Object.hasOwn(LEVEL_LABELS, chosen) ? chosen : ""}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">
          {scope.at === "global" ? "Default" : `${here.title}'s`} ({midSentence(LEVEL_LABELS[fallback])})
        </option>
        {NotificationLevelSchema.literals.map((level) => (
          <option key={level} value={level}>
            {LEVEL_LABELS[level]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NotificationsSection({ scope }: { scope: SettingsScope }): JSX.Element {
  return (
    <div className="form">
      <CheckField
        label="Play a sound"
        hint="For the notifications below that have one. Whether a desktop notification appears at all is the app's own permission, in System Settings."
        // The flags are written as they are. In a workspace the flag is one decision more than
        // the global level's, and "use this machine's" takes it back.
        checked={scope.value("notificationSound") ?? scope.inherited("notificationSound") ?? true}
        note={
          scope.at !== "global" && scope.value("notificationSound") === undefined ? "inherited" : undefined
        }
        onInherit={
          scope.at !== "global" && scope.value("notificationSound") !== undefined
            ? () => scope.drop("notificationSound")
            : undefined
        }
        onChange={(sound) => scope.set("notificationSound", sound)}
      />
      {EVENT_GROUPS.map((group) => (
        <fieldset key={group.id} className="notification-group">
          <legend>{group.label}</legend>
          {kindsOfGroup(group.id).map((kind) => (
            <NotificationLevelField key={kind} scope={scope} kind={kind} />
          ))}
        </fieldset>
      ))}
    </div>
  );
}

export function WindowSection({ scope }: { scope: SettingsScope }): JSX.Element {
  return (
    <div className="form">
      <CheckField
        label="Right-click menu"
        hint="The browser's own menu over the page: copy, paste, and — in a checkout — the inspector. Off leaves right-click to the page, which is what a browser would then not show either. The terminal's own menu (copy, paste, find, links) follows this too."
        // Shown is the default, so an absent key reads as on.
        checked={scope.value("contextMenu") ?? scope.inherited("contextMenu") ?? true}
        note={scope.at !== "global" && scope.value("contextMenu") === undefined ? "inherited" : undefined}
        onInherit={
          scope.at !== "global" && scope.value("contextMenu") !== undefined
            ? () => scope.drop("contextMenu")
            : undefined
        }
        onChange={(on) => scope.set("contextMenu", on)}
      />
      <LinkClickField
        scope={scope}
        settingKey="terminalLinkClick"
        label="Clicking a link in a terminal"
        hint="A Corvi tab opens beside the change's terminals; outside a change it opens in your browser. Right-click a link for both."
      />
      <LinkClickField
        scope={scope}
        settingKey="pageLinkClick"
        label="Clicking a link in Corvi's pages"
        hint="Links on the dashboard, in issues and in feedback. A Corvi tab needs a change on screen; elsewhere the link opens in your browser. Right-click a link for both."
      />
    </div>
  );
}

const LINK_CLICK_LABELS: Record<LinkClick, string> = {
  tab: "Open in a Corvi tab",
  external: "Open in your browser",
  none: "Do nothing",
};

/** What a left click on a link does, here: one of `LINK_CLICKS`, or the inherited answer. */
function LinkClickField({
  scope,
  settingKey,
  label,
  hint,
}: {
  scope: SettingsScope;
  settingKey: "terminalLinkClick" | "pageLinkClick";
  label: string;
  hint: string;
}): JSX.Element {
  const here = useHere();
  const own = scope.value(settingKey);
  // At the global level, not set is the built-in default; in a workspace, it is the global answer.
  const inherited = scope.at === "global" ? DEFAULT_LINK_CLICK : linkClickOf(scope.inherited(settingKey));
  return (
    <label>
      <span>{label}</span>
      <select
        aria-label={label}
        value={own === undefined ? "" : linkClickOf(own)}
        onChange={(event) =>
          event.target.value === "" ? scope.drop(settingKey) : scope.set(settingKey, event.target.value)
        }
      >
        <option value="">
          {scope.at === "global" ? "Default" : `${here.title}'s`} (
          {LINK_CLICK_LABELS[inherited].toLowerCase()})
        </option>
        {LINK_CLICKS.map((click) => (
          <option key={click} value={click}>
            {LINK_CLICK_LABELS[click]}
          </option>
        ))}
      </select>
      <small>{hint}</small>
    </label>
  );
}

/** The harness profile a shell pane and a new subagent start, at this scope. "Default" inherits the
 * global level's choice, and finally the built-in `pi`; the choices come from the same discovery
 * the launch uses, so an offered key always resolves. A repository harness is chosen on the
 * change itself, not here. */
export function HarnessProfileDefaultsSection({
  scope,
  savedWorkspaceId,
}: {
  scope: SettingsScope;
  /** The workspace this scope is editing, once it is saved; a global default, and a workspace not
   * saved yet, see this machine's choices only. */
  savedWorkspaceId?: string;
}): JSX.Element {
  const [files, setFiles] = useState<
    readonly {
      key: string;
      label: string;
      problem?: string;
      harness?: Harness;
      enabled?: false;
      unavailable?: string;
    }[]
  >([]);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    // Only the latest request's answer lands: a quick switch between scopes must not show the
    // previous scope's choices.
    let current = true;
    // Nothing to pick until this scope's choices are in: the last scope's are not this one's.
    setAvailable(false);
    setFiles([]);
    apiClient.harnessProfiles
      .choices({
        ...(scope.at === "global" || savedWorkspaceId === undefined ? {} : { workspace: savedWorkspaceId }),
      })
      .then((listed) => {
        if (!current) return;
        setAvailable(true);
        setFiles(
          listed.harnessProfiles
            .map((harness) => ({
              key: harness.key,
              ...(harness.enabled === false ? { enabled: false as const } : {}),
              ...(harness.hidden === true ? { hidden: true as const } : {}),
              label: `${harness.label} (${harness.source === "workspace" ? "workspace" : harness.source})`,
              ...(harness.problem === undefined ? {} : { problem: harness.problem }),
              ...(harness.harness === undefined ? {} : { harness: harness.harness }),
              ...(harness.unavailable === undefined ? {} : { unavailable: harness.unavailable }),
            }))
            .sort((left, right) => left.label.localeCompare(right.label)),
        );
      })
      .catch(() => {
        if (!current) return;
        setAvailable(false);
        setFiles([]);
      });
    return () => {
      current = false;
    };
  }, [scope.at, savedWorkspaceId]);
  const own = scope.value("harnessProfileDefaults") ?? {};
  const inherited = scope.inherited("harnessProfileDefaults") ?? {};
  const pick = (kind: "user" | "subagents", value: string): void => {
    const next = { ...own, [kind]: value === "" ? undefined : value };
    if (next.user === undefined && next.subagents === undefined) scope.drop("harnessProfileDefaults");
    else scope.set("harnessProfileDefaults", next);
  };
  const field = (kind: "user" | "subagents", label: string, hint: string): JSX.Element => {
    const value = own[kind];
    // A default turned off since it was chosen stays chosen, and shows as off.
    const offered = offeredHarnessProfiles(files, value);
    return (
      <label className="harness-default">
        <span>{label}</span>
        <select
          aria-label={label}
          value={value ?? ""}
          disabled={!available}
          onChange={(event) => pick(kind, event.target.value)}
        >
          <option value="">Default ({inherited[kind] ?? "the default harness"})</option>
          {value !== undefined && !offered.some((file) => file.key === value) && (
            <option value={value}>{value} (not available in this scope)</option>
          )}
          {offered.map((file) => (
            <option key={file.key} value={file.key} disabled={file.problem !== undefined}>
              {file.label}
              {offMark(file)}
              {file.problem === undefined ? "" : ` — ${file.problem}`}
            </option>
          ))}
        </select>
        <span className="hint">
          {hint}
          {scope.at !== "global" && value === undefined ? " · inherited" : ""}
        </span>
      </label>
    );
  };
  return (
    <div className="form">
      {field(
        "user",
        "Shell panes",
        "The harness profile a new terminal's shell gets, and the default the change's own selector starts from.",
      )}
      {field(
        "subagents",
        "New subagents",
        "The harness profile a new subagent starts when its profile names none.",
      )}
    </div>
  );
}
