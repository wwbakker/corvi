import { type JSX, useEffect, useRef, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import { type ProvisionResult } from "../../app-root/api.ts";
import type { TerminalWindow } from "../../domain/terminal.ts";
import { FORMAT_VERSION, isFinished } from "../../domain/change.ts";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import { useChangeClient } from "../../app-root/sources/sources.ts";
import { LifecycleFailures } from "../../app-root/ui/LifecycleFailures.tsx";
import { useTerminalSlot } from "../../app-root/terminalSlotContext.ts";
import { terminalPage } from "../../app-root/terminalPage.ts";
import type { Platform } from "@corvi/terminals/model";
import { CompleteAnywayDialog } from "./CompleteAnywayDialog.tsx";
import { CancelDialog } from "./CancelDialog.tsx";
import { WindowTabs } from "../../terminals/client/WindowTabs.tsx";
import type { Page } from "../../app-root/Sidebar.tsx";
import { changeNav, resolveChangePage } from "./changeTabs.ts";
import { seeView } from "../../app-root/remember.ts";
import { changeActions } from "./changeActions.ts";
import { ChangeControls } from "./ChangeControls.tsx";
import { NewTerminalDialog, type NewTerminalOpener } from "../../terminals/client/NewTerminalDialog.tsx";
import { SelectTerminalDialog } from "../../terminals/client/SelectTerminalDialog.tsx";
import { ChangeHarnessProfilesDialog } from "../../harnesses/ChangeHarnessProfilesDialog.tsx";
import { ChangeDashboard } from "./ChangeDashboard.tsx";
import { PlanPage } from "./PlanPage.tsx";
import { WorkflowPage } from "../../workflow/WorkflowPage.tsx";
import { WorkflowStepButton } from "../../workflow/WorkflowStepButton.tsx";
import { TranscriptsPage } from "./TranscriptsPage.tsx";
import { useTerminalActions } from "../../actions/terminalActions.ts";
import { TabHost } from "../../integrations/client.tsx";
import { DashboardIcon, PageIcon, PlanIcon, ReviewIcon, WorkflowIcon } from "../../app-root/ui/icons.tsx";
import { useLeaderGroup } from "../../app-root/keyboard/leader.tsx";
import { useChangeRecord } from "./useChangeRecord.ts";

/**
 * One change's page: the window's row and the change's own controls above one of its views —
 * the dashboard, its plan, an extension's tab, or its terminals. This is the composer: what the
 * views are made of lives in `ChangeControls`, `ChangeDashboard` and `PlanPage`, and the two
 * ways a change ends are `CompleteAnywayDialog` and `CancelDialog`, asked for before anything
 * runs.
 */
export function ChangeView({
  id,
  source,
  page,
  platform,
  provision,
  terminal,
  windows,
  windowsKnown,
  windowError,
  onSelectWindow,
  onNewWindow,
  onMoveWindow,
  onRenameWindow,
  onOpenPage,
  onChanged,
  onWindowsCreated,
}: {
  id: string;
  /** Which server owns this change: `""` for the local one, the local workspace id for a remote
   * one. Every change-scoped call goes to `clientFor(source)`. */
  source: string;
  /** Which page of the change to show: the core's dashboard or terminals, or a tab an
   * extension contributes. */
  page: Page;
  /** Results of the creation step, shown once: it is the one moment something can fail
   * without you having clicked it. */
  provision?: ProvisionResult[];
  /** The change's terminal session, owned by the app so the navigation column can list its
   * windows from any page. */
  terminal: {
    url: string | null;
    error: string | null;
    /** The change's workspace is unavailable; the pane says why instead of connecting. */
    unavailable?: RemoteAvailabilityReasonDto | null;
  };
  /** This change's terminal windows: what the terminal page's tabs are. */
  windows: TerminalWindow[];
  /** Whether the window list has been read at all. An unread list is not an empty one: the page
   * must not say "no terminal" on the strength of a read that has not happened. */
  windowsKnown: boolean;
  /** What this change's last terminal selection/creation failed with, if anything. */
  windowError?: string;
  /** Switching the session to one of its windows, named by id: the row reorders, so a position
   * is not the window it points at by the time the choice is sent. */
  onSelectWindow: (windowId: string) => void;
  /** Bring the terminal view up for a new window. The window itself is created by the dialog, on
   * its own success path; this only makes sure the page is where the new shell will be. */
  onNewWindow: () => void;
  /** A dragged tab landed: the window at `from` takes the place of the one at `to`. */
  onMoveWindow: (from: number, to: number) => void;
  /** Name a window from its tab's menu, or clear the name (blank) back to the default. */
  onRenameWindow: (windowId: string, title: string) => void;
  /** Switching between the change's own pages, which are tabs rather than navigation: they are
   * views of the same change, not separate places. */
  onOpenPage: (page: Page) => void;
  /** The change was renamed, completed or otherwise altered: the lists elsewhere are stale. */
  onChanged: () => void;
  /** The new-terminal dialog opened windows: its answer is the change's list, which the store
   * takes as a mutation's answer, so no read is needed and none leaves a gap to see. */
  onWindowsCreated: (windows: readonly TerminalWindow[]) => Promise<void>;
  /** The server's platform: what the terminal's key hints and shortcut assume. */
  platform: Platform;
}): JSX.Element {
  const client = useChangeClient();
  const {
    blocked,
    sourceGeneration,
    key,
    change,
    setChange,
    infos,
    tabs,
    widgets,
    completion,
    completing,
    cancelling,
    reopening,
    moving,
    error,
    notice,
    setNotice,
    after,
    draft,
    setDraft,
    generation,
    refusal,
    setRefusal,
    cancelWarning,
    setCancelWarning,
    cancelAcked,
    setCancelAcked,
    finished,
    saved,
    copyDescription,
    complete,
    cancel,
    reopen,
    commitRename,
    moveTo,
  } = useChangeRecord({ id, source, onChanged });
  const { Pane: TerminalPane, CheatSheet } = useTerminalSlot();
  // Null while the dialog is closed; otherwise how it was opened, which is what its key hints
  // answer to.
  const [newTerminal, setNewTerminal] = useState<NewTerminalOpener | null>(null);
  const [selectTerminalOpen, setSelectTerminalOpen] = useState(false);
  const [harnessProfileDialogOpen, setHarnessDialogOpen] = useState(false);
  // The terminal keeps its shells whichever page you are on, so it is mounted once it has been
  // opened and only hidden afterwards.
  const [terminalOpened, setTerminalOpened] = useState(page === "terminals");
  const [cheatSheet, setCheatSheet] = useState(false);
  // Bumped when the cheat sheet closes: it is a modal dialog, so the browser moves the focus into it
  // and nothing puts it back (the terminal slot's pane, `terminalSlot.ts`).
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (page === "terminals") setTerminalOpened(true);
  }, [page]);

  // Which page of the change to show, and the view to come back to: opening a change's
  // overview lands where you left it — its Plan until there is a memory. Remembered for the
  // session and deliberately forgotten by a restart (remember.ts). The terminals count: coming
  // back lands on them, at the window that was active, which the server keeps per change.
  useEffect(() => {
    const shown = resolveChangePage(page, tabs ?? [], { finished });
    seeView(key, shown.kind === "tab" ? shown.tab.id : shown.kind);
  }, [id, page, tabs, finished]);

  const actions = changeActions({
    completing,
    moving,
    cancelling,
    completion,
    blocked,
    onRename: () => setDraft(change?.title ?? ""),
    onCopyDescription: copyDescription,
    onComplete: () => complete(),
    onCancel: () => cancel(),
  });

  // The windows' actions are the change's menu's too: one menu, with the change's own endings at
  // the top and the window's work under them (actions/terminalActions.ts).
  const terminalActions = useTerminalActions({
    changeId: id,
    windows,
    disabled: blocked,
    onOpenCheatSheet: () => setCheatSheet(true),
    onRan: () => setFocusRequest((n) => n + 1),
    onNotice: setNotice,
  });

  // Read once per change — and again when an unavailable workspace comes back — so the workflow
  // button's first entry is there before any menu opened. Not while unavailable: nothing answers.
  const refreshTerminalActions = terminalActions.refresh;
  useEffect(() => {
    if (!blocked) refreshTerminalActions();
  }, [refreshTerminalActions, blocked]);

  // The nav the page shows, and which of its tabs is current. A URL naming an id nobody offers
  // — a tab that has gone, a typo — resolves to the plan, so the page still renders.
  const nav = changeNav(tabs ?? [], { finished });
  const active = resolveChangePage(page, tabs ?? [], { finished });
  const activeId = active.kind === "tab" ? active.tab.id : active.kind;

  // The row's controls, in the order the leader reads them: the views (one key, then a number),
  // then the terminals' "+" and their list, then the title row's three menus — which sit above the
  // row but come last, so the row keeps the keys nearest its start (app-root/keyboard/leader.tsx).
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const tabRowRef = useRef<HTMLDivElement>(null);
  const newWindowRef = useRef<HTMLButtonElement>(null);
  /** Every new terminal goes through the dialog: the "+" tab and its leader key both land here.
   * Opening it is all this does — nothing is created, and the page does not move — so Cancel
   * leaves the change exactly as it was. */
  const openNewTerminal = (opener: NewTerminalOpener): void => {
    setNewTerminal(opener);
  };
  const hasWindows = windows.length > 0;
  const workflowRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLButtonElement>(null);
  /** The element the window list's key sits on: the row's last window, because the strip around it
   * is `display: contents` and has no box of its own to put a keycap on. With no windows there is
   * nothing to pick, so the entry has no element and takes no key — a key that would open an empty
   * list is the same lie as a key on a control that is not there. Read from the page rather than
   * from the render that registered the group: the group's factory runs when the keys come up, and
   * the windows are whatever is there then. */
  const windowListTarget = (): HTMLElement | null => {
    const tabs = tabRowRef.current?.querySelectorAll<HTMLElement>("nav.window-tabs [data-window-index]");
    return tabs === null || tabs === undefined || tabs.length === 0 ? null : (tabs[tabs.length - 1] ?? null);
  };
  // The view row's keys, in the order the controls are drawn: the views, "+", the window list, then
  // the title row's three menus (which sit above the row but come last). The wizard registers the
  // same letters under its own id: the two surfaces never mount together, so one row serves both
  // and a key means the same position in each. Each cap sits above its control's trailing corner:
  // the tabs are 2px apart, so a cap to the right of one would land on the next, and a cap inside
  // an icon-only tab would cover the icon.
  useLeaderGroup("view", "asdfghjkl", () => [
    // The views are one key: it numbers them, so the row spends a single letter however many
    // extensions add a view, and a view's number is its place in the row. Their box is the tabs'
    // own union: the nav around them is `display: contents` and has none.
    {
      kind: "selector",
      align: "above",
      items: () =>
        nav.map((tab) => ({ element: tabRefs.current.get(tab.id) ?? null, align: "above" as const })),
    },
    // "+" opens the new-terminal dialog with its key hints showing: the leader is what advertised
    // the keys, so the dialog keeps the promise.
    {
      kind: "target",
      element: newWindowRef.current,
      align: "above",
      run: () => openNewTerminal("keyboard"),
    },
    // The window list is one control to pick from, not a group of numbered tabs: its key opens the
    // dialog, which lists the windows with their places, one row each.
    { kind: "target", element: windowListTarget(), align: "above", run: () => setSelectTerminalOpen(true) },
    { kind: "target", element: workflowRef.current, keep: true },
    { kind: "target", element: statusRef.current, keep: true },
    { kind: "target", element: actionsRef.current, keep: true },
  ]);

  /** The pane the terminal shows: the active window's focused pane, so the socket attaches to
   * that pane's own pty and switching windows or panes reconnects. A split window's other panes
   * are composed in 5b; the page renders the active one for now. */
  const activeWindow = windows.find((window) => window.active);
  const activePaneId = activeWindow?.activePane ?? activeWindow?.id ?? null;

  // A change you arrive at with no window keeps its terminal view: that is where "+" is, and it is
  // how the first window is opened. The last window going is the other case — the shell you were
  // typing in exited and the view has nothing left to show — so the dashboard, where the change
  // still is, is where you land.
  const hadWindows = useRef(hasWindows);
  useEffect(() => {
    const before = hadWindows.current;
    hadWindows.current = hasWindows;
    if (before && !hasWindows && windowsKnown && active.kind === "terminals") onOpenPage("dashboard");
  }, [hasWindows, windowsKnown, active.kind, onOpenPage]);

  /** The change's views, and its terminal windows beside them, in one row under the title: a view
   * and a window are both one click away, and the separator is what says they are different kinds
   * of thing. A view is its icon alone — the row's width is the windows' — and its name is the
   * tooltip and the button's accessible name. The key reference belongs to the terminal alone. */
  const changeTabs = (
    <div className="change-tabs" ref={tabRowRef}>
      <nav className="tabs views">
        {nav.map((tab) => (
          <button
            key={tab.id}
            ref={(element) => {
              if (element === null) tabRefs.current.delete(tab.id);
              else tabRefs.current.set(tab.id, element);
            }}
            className={activeId === tab.id ? "tab current" : "tab"}
            title={tab.title}
            aria-label={tab.title}
            onClick={() => onOpenPage(tab.id)}
          >
            <span className="ic" aria-hidden="true">
              {tab.id === "plan" ? (
                <PlanIcon title={tab.title} />
              ) : tab.id === "dashboard" ? (
                <DashboardIcon title={tab.title} />
              ) : tab.id === "review" ? (
                <ReviewIcon title={tab.title} />
              ) : tab.id === "workflow" ? (
                <WorkflowIcon title={tab.title} />
              ) : (
                <PageIcon title={tab.title} />
              )}
            </span>
          </button>
        ))}
      </nav>
      <span className="tab-separator" aria-hidden="true" />
      <WindowTabs
        leaderNewRef={newWindowRef}
        terminals={active.kind === "terminals"}
        windows={windows}
        disabled={blocked}
        onSelectWindow={onSelectWindow}
        onNewWindow={openNewTerminal}
        onMoveWindow={onMoveWindow}
        onRenameWindow={onRenameWindow}
        onRenameClosed={() => {
          // The dialog held the keyboard; once it has closed the terminal takes it back. The pane's
          // refocus only runs while it is visible, so the dashboard is unaffected.
          setFocusRequest((n) => n + 1);
        }}
      />
    </div>
  );

  return (
    <div
      className={
        active.kind === "terminals"
          ? "page terminal-page"
          : active.kind === "dashboard"
            ? "page dashboard-page"
            : "page"
      }
    >
      {/* The title row and the tab row are one sticky block: nothing sits between them, and the
          wrapper carries the stickiness so neither row needs an offset that tracks the other's
          height. The title row is the window's in the app; the row under it is the change's. */}
      <div className="change-chrome">
        <ChangeControls
          step={
            <WorkflowStepButton
              changeId={id}
              blocked={blocked || finished}
              onOpen={() => onOpenPage("workflow")}
              follow={terminalActions.named("workflow")}
              onMenuOpen={terminalActions.refresh}
              triggerRef={workflowRef}
            />
          }
          statusRef={statusRef}
          actionsRef={actionsRef}
          change={change}
          blocked={blocked}
          actions={[
            ...actions,
            ...(change === undefined
              ? []
              : [
                  {
                    label: "Harness profiles…",
                    onSelect: () => setHarnessDialogOpen(true),
                  },
                ]),
            ...terminalActions.actions,
          ]}
          onActionsOpen={terminalActions.refresh}
          draft={draft}
          onDraft={setDraft}
          onRename={commitRename}
          onState={moveTo}
          moving={moving}
          reopening={reopening}
          onReopen={reopen}
        />
        {changeTabs}
      </div>
      <CheatSheet
        open={cheatSheet}
        onClose={() => {
          setCheatSheet(false);
          setFocusRequest((n) => n + 1);
        }}
        platform={platform}
      />
      {refusal && (
        <CompleteAnywayDialog
          changeId={id}
          refusal={refusal}
          busy={completing}
          onComplete={() => complete(true)}
          onClose={() => setRefusal(null)}
        />
      )}
      {cancelWarning !== null && (
        <CancelDialog
          changeId={id}
          reasons={cancelWarning}
          acked={cancelAcked}
          busy={cancelling}
          onAck={setCancelAcked}
          onConfirm={() => cancel(cancelWarning.length > 0 && cancelAcked)}
          onClose={() => setCancelWarning(null)}
        />
      )}
      {(error ?? windowError) && <div className="error-banner">{error ?? windowError}</div>}
      {/* The downgrade fence, said up front: a record from a newer Corvi reads here but every
          write is refused, so the page says so before a button does. */}
      {change && (change.formatVersion ?? 0) > FORMAT_VERSION && (
        <div className="notice">
          this change was written by a newer version of Corvi (record format {change.formatVersion}); upgrade
          to edit it
        </div>
      )}
      {notice && <div className="notice">{notice}</div>}
      {/* Creation's observer failures, shown once where the create was started. */}
      <LifecycleFailures results={provision} />
      {/* A completed or cancelled change's observer failures: the operation itself succeeded, so
          these are reported on its response rather than rendered as a failure of the change. */}
      <LifecycleFailures results={after} />
      {/* The view slot: one wrapper for whichever change view is showing, keyed by that view, so
          arriving at a view is the transition — core views and extension tabs alike, with no list
          of roots to maintain. `display: contents` keeps the wrapper out of the layout. The
          terminal is the one view that stays mounted, so it arrives with a class instead. */}
      {active.kind !== "terminals" && (
        <div className="view-slot" key={activeId}>
          {active.kind === "dashboard" && (
            <ChangeDashboard
              id={id}
              change={change}
              infos={infos}
              widgets={widgets}
              generation={generation}
              blocked={blocked}
              completing={completing}
              onSaved={saved}
              onFinished={setChange}
              onOpenPage={onOpenPage}
            />
          )}
          {/* The plan is the change's own document: it stays visible once the work starts, and is
              a read-only record once the change is over. Its own tab — a document of the change,
              not a card beside its status — between the dashboard and the tabs extensions
              contribute. */}
          {active.kind === "plan" &&
            (change ? (
              <PlanPage
                changeId={id}
                source={source}
                generation={sourceGeneration}
                readOnly={isFinished(change) || blocked}
              />
            ) : (
              <p className="hint">loading…</p>
            ))}
          {/* The steps the agent follows for this change, and where it is in them. */}
          {active.kind === "workflow" &&
            (change ? (
              <WorkflowPage changeId={id} readOnly={isFinished(change) || blocked} />
            ) : (
              <p className="hint">loading…</p>
            ))}
          {active.kind === "transcripts" && <TranscriptsPage changeId={id} />}
          {/* An extension's own tab. It gets the change, which may still be loading: nothing to
              hand it means a hint rather than a crash. */}
          {active.kind === "tab" &&
            (change ? (
              <TabHost key={active.tab.id} info={active.tab} change={change} workspace={change.workspace} />
            ) : (
              <p className="hint">loading…</p>
            ))}
        </div>
      )}
      {/* The terminal page's pane: the only place a pty is attached, so it is unmounted while a
          non-terminal view shows and re-attaches when you come back — and it exists only while the
          change has a window to attach to. A change with none shows the empty view below instead,
          and no socket is asked for. */}
      {terminalOpened && hasWindows && (
        <div
          className={active.kind === "terminals" ? "terminal-host view-arrives" : "terminal-host"}
          hidden={active.kind !== "terminals"}
        >
          <TerminalPane
            owner={{
              role: "change",
              changeId: id,
              attach: async (upload) =>
                (await client.terminals.attach(ChangeId.make(id), upload.name, upload.blob)).path,
            }}
            url={terminal.url}
            sessionId={activePaneId}
            error={terminal.error}
            unavailable={terminal.unavailable}
            visible={active.kind === "terminals"}
            focusRequest={focusRequest}
            platform={platform}
            page={terminalPage}
          />
        </div>
      )}
      {/* Nothing to attach to, and the list that says so has been read: the view is a place you
          can sit, with the "+" the way in. Left blank while the list is unread, which is not the
          same claim as "none". */}
      {active.kind === "terminals" && windowsKnown && !hasWindows && (
        <div className="terminal-empty">
          <p className="hint">No terminal in this change yet — open one with +.</p>
        </div>
      )}
      {change !== undefined && (
        <ChangeHarnessProfilesDialog
          open={harnessProfileDialogOpen}
          change={change}
          client={client}
          blocked={blocked}
          onClose={() => setHarnessDialogOpen(false)}
          onChanged={onChanged}
        />
      )}
      {change !== undefined && (
        <NewTerminalDialog
          open={newTerminal !== null}
          opener={newTerminal ?? "pointer"}
          change={change}
          client={client}
          currentDirectory={activeWindow?.cwd}
          onClose={() => setNewTerminal(null)}
          onCreated={async (windows) => {
            // OK is what opens a terminal. The dialog's answer is the change's windows, so the
            // store has them before the page moves: there is no round trip in which the terminal
            // view would say the change has none.
            await onWindowsCreated(windows);
            onNewWindow();
            setFocusRequest((n) => n + 1);
          }}
        />
      )}
      {change !== undefined && (
        <SelectTerminalDialog
          open={selectTerminalOpen}
          windows={windows}
          onPick={onSelectWindow}
          onClose={() => setSelectTerminalOpen(false)}
        />
      )}
    </div>
  );
}
