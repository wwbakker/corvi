import { type CSSProperties, type JSX, useEffect, useRef, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import type { Change } from "./api.ts";
import { stateClass } from "./stateClass.ts";
import {
  BoltIcon,
  ChangesIcon,
  FeedbackIcon,
  QuestionsIcon,
  GearIcon,
  HarnessIcon,
  LeftoversIcon,
  PageIcon,
  PlusIcon,
  PowerIcon,
  RefreshIcon,
  SubagentsIcon,
  WorkflowIcon,
  UpdateIcon,
} from "./ui/icons.tsx";
import { byWorkOrder, IDEATION, isFinished, isIdeation, type ChangeSummary } from "../domain/change.ts";
import type { TerminalWindow } from "../domain/terminal.ts";
import { changeKey, useAvailability, useSourceOwner } from "./sources/sources.ts";
import { availabilitySuffix, statusOf } from "./sources/sourceOwner.ts";
import { draftLabel, type Draft } from "../wizard/draft.ts";
import { setPref } from "./prefs.ts";
import { ALL, type Workspace } from "../workspace/client/workspaces.ts";
import { ActionsMenu } from "./ui/ActionsMenu.tsx";
import { RavenMark } from "./ui/RavenMark.tsx";
import type { AppUpdateStatus } from "../app-update/model.ts";
import { coloursOf } from "../domain/theme.ts";
import { PowerDialog } from "../power/PowerDialog.tsx";
import { usePower } from "../power/state.ts";
import { useLeaderGroup, type LeaderTarget } from "./keyboard/leader.tsx";
import { WIDTH_KEY, MAX, minWidth, storedWidth, Icons, Activity, StepBadge } from "./SidebarParts.tsx";
import { interfaceSize, useSteppedSize } from "./textSize.ts";
import { useWorkflowPointers } from "../workflow/usePointers.ts";

/** Which page of a change is open. The dashboard is what selecting a change opens; terminals is
 * the core's own, and any other id is a tab an extension contributed — the id is the last
 * segment of the change's URL. */
export type Page = "dashboard" | "terminals" | (string & {});

/** Whether the last update or install stopped before it was done. Its pull may have landed, so
 * `behind` alone would call that up to date. */
const updateStopped = (update: AppUpdateStatus): boolean => update.progress?.error !== undefined;

/** Whether the update icon has something to ask: a new version to take, a stopped update to finish,
 * or the restart into one already installed. */
const updateWaiting = (update: AppUpdateStatus): boolean =>
  update.restartPending || updateStopped(update) || (update.eligible && update.behind > 0);

/** The update icon's title. A pending restart comes first, as it does in the dialog the icon opens:
 * the checkout is up to date by then, but the running server is not. */
const updateTitle = (update: AppUpdateStatus): string => {
  if (update.restartPending) return "Restart Corvi to use the new version";
  if (updateStopped(update)) return "The update stopped: try again";
  if (!update.eligible) return update.reason ? `${update.reason} — switch worktree` : "Switch worktree";
  return update.behind > 0 ? "New version available" : "No updates";
};

/**
 * The one navigation element: a single column, from the top of the window down.
 *
 * The whole hierarchy is visible at once — the changes, the pages of the one you picked, and the
 * terminals inside it — so moving anywhere is one click from anywhere.
 */
export function Sidebar({
  open,
  changes,
  workspaces,
  chosen,
  onChooseWorkspace,
  current,
  terminalShown,
  windows,
  onHome,
  onNew,
  newBlocked,
  draft,
  wizard,
  pages,
  onPage,
  extPage,
  onActions,
  actions,
  onHarnesses,
  harnesses,
  onSubagents,
  subagents,
  onWorkflows,
  workflows,
  onFeedback,
  feedback,
  onQuestions,
  questions,
  openQuestions,
  onNewFeedback,
  newFeedbackOpen,
  newFeedbackBlocked,
  onSettings,
  settings,
  update,
  onUpdate,
  hostReason,
  onRestartHost,
  onOpenChange,
  onSelectWindow,
}: {
  /** Every change of the chosen workspace; the list below "Changes" shows the ones still going. */
  changes: Change[] | undefined;
  /** The contexts there are to switch between, and which one is on. */
  workspaces: Workspace[];
  chosen: string;
  onChooseWorkspace: (id: string) => void;
  current?: Change;
  /** Whether the current change's terminal is on screen (alone or beside a view): its windows'
   * marks are then not news. */
  terminalShown: boolean;
  /** Every change's terminal windows, keyed by change: they sit under their own change. */
  windows: Record<string, TerminalWindow[]>;
  onHome: () => void;
  /** Start an idea: it belongs beside the Ideas heading, where the entries it adds to begin —
   * and it is the same control the overview's header has. It opens the draft already there. */
  onNew: () => void;
  /** The selected workspace is an unreachable remote: starting an idea there is disabled. */
  newBlocked?: boolean;
  /** The idea being written, if there is one: the row under Ideas that leads back to it. */
  draft?: Draft;
  /** Whether the wizard is the page open: the draft row is current then, and the overview is
   * not. */
  wizard: boolean;
  /** The pages the server says this context has, under Changes: one entry per page. */
  pages: { id: string; title: string }[];
  onPage: (id: string) => void;
  /** The id of the extension page that is open, when one is: it belongs to no change. */
  extPage?: string;
  /** The core's own Actions page, offered above the extensions' pages. */
  onActions: () => void;
  /** Whether the Actions page is the one open. */
  actions: boolean;
  /** The core's own Harnesses page: the named Pi environments. */
  onHarnesses: () => void;
  /** Whether the Harness profiles page is the one open. */
  harnesses: boolean;
  /** The core's own Subagents page: the profile files behind the subagent menu. */
  onSubagents: () => void;
  /** Whether the Subagents page is the one open. */
  subagents: boolean;
  /** The core's Workflows page: the templates and steps workflows are built from, a tab each. */
  onWorkflows: () => void;
  /** Whether the Workflows page is the one open, on either tab. */
  workflows: boolean;
  /** The core's own Feedback page: issues, improvements and ideas for this workspace. */
  onFeedback: () => void;
  /** Whether the Feedback page is the one open. */
  feedback: boolean;
  /** The core's own Questions page: what the agents of this workspace's changes asked. */
  onQuestions: () => void;
  /** Whether the Questions page is the one open. */
  questions: boolean;
  /** How many questions in this workspace the user has not answered yet. */
  openQuestions: number;
  /** Write a feedback entry in a dialog, without leaving the screen that is open. */
  onNewFeedback: () => void;
  /** Whether that dialog is open. */
  newFeedbackOpen: boolean;
  /** Whether the selected workspace cannot take an entry now (its server is unreachable). */
  newFeedbackBlocked: boolean;
  onSettings: () => void;
  /** Whether the settings page is the one open. */
  settings: boolean;
  /** What the app knows about updating itself: the update icon answers it — yellow when a new
   * version, a stopped update or the restart into a new version is waiting, gray when nothing is,
   * hidden when this run can neither update nor switch worktree. */
  update: AppUpdateStatus | null;
  onUpdate: () => void;
  /** Why the running terminal host is not the one this server would have started. Present only
   * while it is not, so the icon exists only when there is a restart to offer. */
  hostReason?: string;
  onRestartHost: () => void;
  onOpenChange: (change: Change) => void;
  onSelectWindow: (change: Change, windowId: string) => void;
  /** Whether the narrow window's drawer is open: on a wide window the column is always there and
   * this changes nothing. */
  open: boolean;
}): JSX.Element {
  // What you can get on with first, then what is with somebody else, then what is stuck — and
  // the newest of each at the top. The overview list is sorted the same way.
  const live = (changes ?? []).filter((c) => !isFinished(c)).sort(byWorkOrder);
  // Ideas are a different kind of thing — a question, not a job — so they get their own block
  // above the work rather than sitting in the attention order among it.
  const ideas = live.filter(isIdeation);
  const active = live.filter((c) => !isIdeation(c));
  const [width, setWidth] = useState(storedWidth);
  // The minimum grows as the interface shrinks, so it is applied again when that size changes.
  useSteppedSize(interfaceSize);
  const shownWidth = Math.max(width, minWidth());
  const dragging = useRef(false);
  const [summaries, setSummaries] = useState<Record<string, ChangeSummary>>({});
  const pointers = useWorkflowPointers(live.map((c) => c.source ?? ""));
  // The power control is self-contained here: the column already has the workspaces, and it only
  // needs the page's own event connection to keep the machines fresh.
  const power = usePower(workspaces);
  const owner = useSourceOwner();
  const availability = useAvailability();
  // A local workspace's source is the local server (""); a remote one is its own id. The suffix
  // is reachability only: an unavailable workspace stays in the list and selectable.
  const statusOfWorkspace = (workspace: Workspace): ReturnType<typeof statusOf> =>
    statusOf(availability, workspace.remote !== undefined ? workspace.id : "");
  const chosenWorkspace = workspaces.find((w) => w.id === chosen);
  // Where the leader mode's keycaps sit (app-root/keyboard/leader.tsx). The column's keys are positional:
  // the entries below register in the order they are read down the column, and a slot for a
  // heading that is not there is kept so the keys under it do not move. Every cap sits on the
  // column's lane, so the keys read as one rail however far each control reaches.
  const changesRef = useRef<HTMLButtonElement>(null);
  const newIdeaRef = useRef<HTMLButtonElement>(null);
  const ideasListRef = useRef<HTMLDivElement>(null);
  const changesListRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLSpanElement>(null);
  const workspaceRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLButtonElement>(null);
  const harnessProfilesRef = useRef<HTMLButtonElement>(null);
  const subagentsRef = useRef<HTMLButtonElement>(null);
  const feedbackRef = useRef<HTMLButtonElement>(null);
  const questionsRef = useRef<HTMLButtonElement>(null);
  const pageRefs = useRef(new Map<string, HTMLButtonElement>());
  const settingsRef = useRef<HTMLButtonElement>(null);
  const newFeedbackRef = useRef<HTMLButtonElement>(null);
  const powerRef = useRef<HTMLButtonElement>(null);
  const restartRef = useRef<HTMLButtonElement>(null);
  const updateRef = useRef<HTMLButtonElement>(null);

  // The same numbers the overview cards show, for the icons. One request per change, from the
  // cache on the server, and slowly: this is a glance, not a monitor.
  // The generation is part of the key: a same-id retarget must not show the old target's
  // summary, and a late old answer lands under a key nothing reads.
  const generationOf = (source: string): string => availability.entries[source]?.generation ?? "";
  const ids = active
    .map((c) => `${changeKey(c.source ?? "", c.id)}@${generationOf(c.source ?? "")}`)
    .join("|");
  // The interval reads the world as it is now, not the render that installed it: a source that
  // goes down (or comes back) between ticks must stop being asked — and start being asked again —
  // without waiting the interval out.
  const latest = useRef({ availability, active, generationOf });
  latest.current = { availability, active, generationOf };
  // Reachability is part of the effect's identity: a loss and a recovery of the same generation
  // both re-run it immediately — skip while blocked, refresh on recovery.
  const statusKey = active
    .map((c) => `${c.source ?? ""}:${statusOf(availability, c.source ?? "")._tag}`)
    .join("|");
  useEffect(() => {
    let alive = true;
    const load = (): void =>
      latest.current.active.forEach((c) => {
        const source = c.source ?? "";
        // A checking/unavailable remote is not asked; the banner says why, and the next run after
        // recovery (or a retarget) fetches.
        if (statusOf(latest.current.availability, source)._tag !== "available") return;
        const key = `${changeKey(source, c.id)}@${latest.current.generationOf(source)}`;
        owner
          .clientFor(source)
          .changes.summary(ChangeId.make(c.id))
          .then((s) => alive && setSummaries((all) => ({ ...all, [key]: s })))
          .catch(() => {});
      });
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // `ids` encodes source + change + generation; `statusKey` the reachability, so both a retarget
    // and a same-generation outage/recovery re-run the effect.
  }, [ids, statusKey, owner]);

  // Dragging the edge: listened for on the window, so the pointer may leave the handle — which
  // it always does, since the thing being dragged moves out from under it.
  useEffect(() => {
    const move = (e: MouseEvent): void => {
      if (!dragging.current) return;
      e.preventDefault(); // otherwise the drag selects the text it passes over
      setWidth(Math.min(MAX, Math.max(minWidth(), e.clientX)));
    };
    const up = (): void => {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.classList.remove("resizing");
      setPref(WIDTH_KEY, String(width));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [width]);

  /** One change in the column: its name, and under it how it is doing. Shared by the two blocks —
   * ideas, and the work they become — so a change looks the same in both. The terminals are the
   * change's window tabs (packages/ui-corvi/src/terminals/client/WindowTabs.tsx); the column only says
   * whether anything in them is working. */
  const entry = (c: Change, group: "ideas" | "changes"): JSX.Element => {
    const mine = windows[changeKey(c.source ?? "", c.id)] ?? [];
    const selected = changeKey(c.source ?? "", c.id) === changeKey(current?.source ?? "", current?.id ?? "");
    const here = selected;
    // The pair Spaces draws beside the name; the other themes never show it (`--change-mark`).
    const colours = coloursOf(c.id, isIdeation(c));
    return (
      <div key={changeKey(c.source ?? "", c.id)} className="change-entry">
        <button
          // The bar down the left is the change's own state, in the usual colours.
          data-leader-item={group}
          className={`entry sub change ${stateClass(c.state)}${here ? " current" : ""}`}
          title={c.branch}
          style={{ "--change-a": colours.from, "--change-b": colours.to } as CSSProperties}
          onClick={() => onOpenChange(c)}
        >
          {/* The change's name. The branch is the tooltip above, which is where the id has gone —
              it is what the branch starts with, and the row has room for one of the two. */}
          <span className="top">
            <span className="swatch" aria-hidden="true" />
            <span className="subject">{c.title ?? c.branch}</span>
          </span>
          {/* The second line: is anything working in it (an agent before a terminal), how its
              builds are doing, and where its workflow is. The terminals themselves are the
              change's window tabs; the icon opens the one that matters most. */}
          <span className="second">
            <Activity
              windows={mine}
              viewing={selected && terminalShown}
              onOpen={(windowId) => onSelectWindow(c, windowId)}
            />
            <Icons
              summary={summaries[`${changeKey(c.source ?? "", c.id)}@${generationOf(c.source ?? "")}`]}
            />
            <StepBadge pointer={pointers[changeKey(c.source ?? "", c.id)]} />
          </span>
        </button>
      </div>
    );
  };

  const items = (group: "ideas" | "changes", list: HTMLDivElement | null): readonly LeaderTarget[] =>
    list === null
      ? []
      : [...list.querySelectorAll<HTMLElement>(`[data-leader-item="${group}"]`)].map((element) => ({
          element,
        }));

  // The column's keys are on one lane, and the two lists put theirs at the middle of the list they
  // pick from. An idea or a change is somewhere to go, so picking one leaves the keys up for the
  // view or the terminal that follows (leader.tsx — `LeaderSelector.stay`).
  useLeaderGroup(
    "sidebar",
    "qwertyuiop",
    () => [
      { kind: "target", element: changesRef.current, align: "rail" },
      { kind: "target", element: newIdeaRef.current, align: "rail" },
      {
        kind: "selector",
        align: "middle",
        stay: true,
        items: () => items("ideas", ideasListRef.current),
        outline: () => ideasListRef.current,
      },
      {
        kind: "selector",
        align: "middle",
        stay: true,
        items: () => items("changes", changesListRef.current),
        outline: () => changesListRef.current,
      },
      { kind: "target", element: workspaceRef.current, keep: true, align: "rail" },
      { kind: "target", element: actionsRef.current, align: "rail" },
      { kind: "target", element: harnessProfilesRef.current, align: "rail" },
      { kind: "target", element: subagentsRef.current, align: "rail" },
      ...pages.map((p) => ({
        kind: "target" as const,
        element: pageRefs.current.get(p.id) ?? null,
        align: "rail" as const,
      })),
      { kind: "target", element: feedbackRef.current, align: "rail" },
      { kind: "target", element: questionsRef.current, align: "rail" },
    ],
    () => railRef.current,
  );

  // The update icon is there when this run can update itself, or can switch to another worktree.
  const shownUpdate =
    update !== null && (update.eligible || (update.worktrees?.length ?? 0) > 0) ? update : undefined;
  useLeaderGroup("bottom", "zxcvb", () => [
    { kind: "target", element: settingsRef.current },
    { kind: "target", element: newFeedbackRef.current },
    { kind: "target", element: powerRef.current },
    ...(hostReason === undefined ? [] : [{ kind: "target" as const, element: restartRef.current }]),
    ...(shownUpdate === undefined ? [] : [{ kind: "target" as const, element: updateRef.current }]),
  ]);

  return (
    <nav className={open ? "sidebar open" : "sidebar"} style={{ width: shownWidth }}>
      {/* The brand row: the raven and the app's name. In the app window it is the top of the
          window — the lights sit in it on macOS, and the whole row is what you drag the window by
          (packages/ui-corvi/src/domain/chrome.ts) — so it clears them and lines up with the page's title
          row beside it. The workspace switcher is not here: it belongs with the other entries of
          the workspace section, below the changes, so the column reads top-to-bottom and the
          leader's keys follow it (app-root/keyboard/leader.tsx). */}
      <div className="band">
        <RavenMark />
        <span className="brand-name">Corvi</span>
      </div>

      {/* The overview. The way to start one left this row for the Ideas heading below, where the
          entries it adds to begin. The icon says what the list is; the count says how much work
          is in it, quietly, at the row's right. */}
      <button
        ref={changesRef}
        className={
          current ||
          extPage ||
          actions ||
          harnesses ||
          subagents ||
          workflows ||
          feedback ||
          questions ||
          settings ||
          wizard
            ? "entry"
            : "entry current"
        }
        onClick={onHome}
      >
        <span className="ic" aria-hidden="true">
          <ChangesIcon title="changes" />
        </span>
        <span className="label">Changes</span>
        {/* The number is drawn for the eye; the row's name stays "Changes", which is what it is
            called everywhere else. */}
        {live.length > 0 && (
          <em className="count" aria-hidden="true">
            {live.length}
          </em>
        )}
      </button>
      <div className="list">
        {/* Ideas first, under their own heading: they are the newest thing and the one thing you
            have not started. The work they become follows in attention order. The heading is the
            New button's home — it sits with the entries it adds to, and stays there with no
            ideas and no draft. */}
        <div className="ideas-row">
          <p className="group-label">Ideas</p>
          <button
            ref={newIdeaRef}
            className="create"
            title={newBlocked === true ? "this workspace is unavailable" : "start a new idea"}
            aria-label="new idea"
            disabled={newBlocked}
            onClick={onNew}
          >
            <PlusIcon title="new idea" />
          </button>
        </div>
        {/* The draft is not a change yet — nothing has been written — so it appears as an idea
            that is still being written, above the ideas that exist. Clicking it is the way back
            into the wizard, wherever you left it. */}
        <div className="list-group" ref={ideasListRef}>
          {draft && (
            <div className="change-entry">
              <button
                data-leader-item="ideas"
                className={`entry sub change ${stateClass(IDEATION)}${wizard ? " current" : ""}`}
                title="not created yet — open it to finish or discard it"
                onClick={onNew}
              >
                <span className="top">
                  <span className="swatch" aria-hidden="true" />
                  <span className="subject">{draftLabel(draft)}</span>
                </span>
              </button>
            </div>
          )}
          {ideas.map((c) => entry(c, "ideas"))}
        </div>
        {active.length > 0 && <p className="group-label">Changes</p>}
        <div className="list-group" ref={changesListRef}>
          {active.map((c) => entry(c, "changes"))}
        </div>
        {changes && live.length === 0 && <p className="hint">nothing in progress</p>}
      </div>

      {/* Not under a change, because they are not about one: the core's own Actions page first,
          then the extensions' pages, offered as the server lists them — a context without the
          extension has no entry, not an empty one. Settings stays hardcoded below: it is the
          core's own too, but where you go once in a while rather than while working. */}
      <div className="workspace-row">
        <p className="group-label workspace-label">Workspace</p>
        {/* Which client's world this is. It sits with the section's entries, below the changes:
            everything under it is what that context contains. Always shown, even with one
            workspace: which context you are in should be visible, not implied. */}
        <ActionsMenu
          className="workspace"
          triggerRef={workspaceRef}
          label={`${chosenWorkspace?.name ?? "All work"}${chosenWorkspace === undefined ? "" : availabilitySuffix(statusOfWorkspace(chosenWorkspace))} ▾`}
          actions={[
            ...workspaces.map((w) => ({
              label: `${w.name}${availabilitySuffix(statusOfWorkspace(w))}`,
              disabled: w.id === chosen,
              onSelect: () => onChooseWorkspace(w.id),
            })),
            {
              label: "All work",
              separated: true,
              disabled: chosen === ALL,
              onSelect: () => onChooseWorkspace(ALL),
            },
          ]}
        />
      </div>
      <button ref={actionsRef} className={`entry${actions ? " current" : ""}`} onClick={onActions}>
        <span className="ic" aria-hidden="true">
          <BoltIcon title="actions" />
        </span>
        <span className="label">Actions</span>
      </button>
      <button
        ref={harnessProfilesRef}
        className={`entry${harnesses ? " current" : ""}`}
        onClick={onHarnesses}
      >
        <span className="ic" aria-hidden="true">
          <HarnessIcon title="harness profiles" />
        </span>
        <span className="label">Harness profiles</span>
      </button>
      <button ref={subagentsRef} className={`entry${subagents ? " current" : ""}`} onClick={onSubagents}>
        <span className="ic" aria-hidden="true">
          <SubagentsIcon title="subagents" />
        </span>
        <span className="label">Subagents</span>
      </button>
      <button className={`entry${workflows ? " current" : ""}`} onClick={onWorkflows}>
        <span className="ic" aria-hidden="true">
          <WorkflowIcon title="workflows" />
        </span>
        <span className="label">Workflows</span>
      </button>
      {pages.map((p) => (
        <button
          key={p.id}
          ref={(element) => {
            if (element === null) pageRefs.current.delete(p.id);
            else pageRefs.current.set(p.id, element);
          }}
          className={extPage === p.id ? "entry current" : "entry"}
          onClick={() => onPage(p.id)}
        >
          <span className="ic" aria-hidden="true">
            {p.id === "leftovers" ? <LeftoversIcon title={p.title} /> : <PageIcon title={p.title} />}
          </span>
          <span className="label">{p.title}</span>
        </button>
      ))}
      <button ref={feedbackRef} className={`entry${feedback ? " current" : ""}`} onClick={onFeedback}>
        <span className="ic" aria-hidden="true">
          <FeedbackIcon title="feedback" />
        </span>
        <span className="label">Feedback</span>
      </button>
      <button ref={questionsRef} className={`entry${questions ? " current" : ""}`} onClick={onQuestions}>
        <span className="ic" aria-hidden="true">
          <QuestionsIcon title="questions" />
        </span>
        <span className="label">Questions</span>
        {/* How many wait for an answer: a badge in the error colour, since each one is the user's
            to answer. Drawn for the eye, as the changes' count is. */}
        {openQuestions > 0 && (
          <em className="count alarm" aria-hidden="true">
            {openQuestions}
          </em>
        )}
      </button>

      {/* At the bottom of the column, not below the list: it is where you go once in a while,
          and it should be in the same place whether you have two changes or nine. Settings is
          the gear; feedback and power sit beside it, the update icon to their right, and the terminal host's own restart stands
          between them, present only while the host is not the one this server would have
          started. */}
      <div className="bottom-row">
        <button
          ref={settingsRef}
          className={`icon-entry${settings ? " current" : ""}`}
          title="Settings"
          aria-label="Settings"
          onClick={onSettings}
        >
          <GearIcon title="Settings" />
        </button>
        <button
          ref={newFeedbackRef}
          className={`icon-entry${newFeedbackOpen ? " current" : ""}`}
          title="New feedback"
          aria-label="New feedback"
          disabled={newFeedbackBlocked}
          onClick={onNewFeedback}
        >
          <FeedbackIcon title="New feedback" />
        </button>
        <button
          ref={powerRef}
          className={`icon-entry${power.open ? " current" : ""}`}
          title="Power down when done"
          aria-label="Power"
          onClick={power.openDialog}
        >
          <PowerIcon title="Power" />
        </button>
        {hostReason !== undefined && (
          <button
            ref={restartRef}
            className="icon-entry stale"
            title={hostReason}
            aria-label="Restart the terminal host"
            onClick={onRestartHost}
          >
            <RefreshIcon title="Restart the terminal host" />
          </button>
        )}
        {shownUpdate !== undefined && (
          <button
            ref={updateRef}
            className={`icon-entry update${updateWaiting(shownUpdate) ? " available" : ""}`}
            title={updateTitle(shownUpdate)}
            aria-label="Update"
            onClick={onUpdate}
          >
            <UpdateIcon title="Update" />
          </button>
        )}
      </div>

      {/* The whole edge is the handle, because that is where you aim for. */}
      <div
        className="resize"
        title="drag to resize"
        onMouseDown={() => {
          dragging.current = true;
          document.body.classList.add("resizing");
        }}
      />

      {/* Where the column's keycaps line up: a hairline on the column's content edge, which only
          the leader mode ever reads (app-root/keyboard/leader.tsx — `Group.rail`). */}
      <span className="leader-rail" ref={railRef} aria-hidden="true" />

      {power.open && <PowerDialog view={power} onClose={power.closeDialog} />}
    </nav>
  );
}
