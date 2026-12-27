import { type CSSProperties, type JSX, useCallback, useEffect, useRef, useState } from "react";
import { ClientError } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import { baseName } from "@corvi/contracts/paths";
import { type ProvisionResult } from "../../app-root/api.ts";
import type { TerminalWindow } from "../../domain/terminal.ts";
import { FORMAT_VERSION, isFinished, repoPathsOf, type Change } from "../../domain/change.ts";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import type { BrowserPlacementDto } from "@corvi/contracts/browser";
import { useChangeClient } from "../../app-root/sources/sources.ts";
import { LifecycleFailures } from "../../app-root/ui/LifecycleFailures.tsx";
import { useTerminalSlot } from "../../app-root/terminalSlotContext.ts";
import { terminalPage } from "../../app-root/terminalPage.ts";
import type { Platform } from "@corvi/terminals/model";
import { CompleteAnywayDialog } from "./CompleteAnywayDialog.tsx";
import { CancelDialog } from "./CancelDialog.tsx";
import { WindowTabs } from "../../terminals/client/WindowTabs.tsx";
import type { ConfigFileTarget } from "../../app-root/navigation.ts";
import type { Page } from "../../app-root/Sidebar.tsx";
import { PanelHeader, ToolStrip } from "./ChangePanel.tsx";
import { useChromeHeight, windowListTarget } from "./pageFrame.ts";
import { ResizeHandle } from "../../app-root/ui/ResizeEdge.tsx";
import { useTerminalKeyboard } from "./useTerminalKeyboard.ts";
import { useViewPanel } from "./useViewPanel.ts";
import { changeNav, resolveChangePage, type ResolvedChangePage, viewIdOf } from "./changeTabs.ts";
import { seeBrowserTab, shownBrowserTabOf } from "../../app-root/remember.ts";
import { BrowserPane, type BrowserNavigation } from "../../browser/client/BrowserPane.tsx";
import { useBrowserTabs } from "../../browser/client/useBrowserTabs.ts";
import { useBrowserReads } from "../../browser/client/useBrowserReads.ts";
import { useLinkTabs } from "../../browser/client/links.ts";
import { shownBrowserTab as resolveShownBrowserTab } from "../../browser/model.ts";
import { changeActions } from "./changeActions.ts";
import { ChangeControls } from "./ChangeControls.tsx";
import { NewTerminalDialog, type NewTerminalOpener } from "../../terminals/client/NewTerminalDialog.tsx";
import { SelectTerminalDialog } from "../../terminals/client/SelectTerminalDialog.tsx";
import { ChangeHarnessProfilesDialog } from "../../harnesses/ChangeHarnessProfilesDialog.tsx";
import { ChangeProjectDialog } from "../../projects/ChangeProjectDialog.tsx";
import { useProjects } from "../../projects/useProjects.ts";
import { ChangeDashboard } from "./ChangeDashboard.tsx";
import { PlanPage } from "./PlanPage.tsx";
import { WorkflowPage } from "../../workflow/WorkflowPage.tsx";
import type { TemplatePlace } from "../../workflow/templatePlace.ts";
import { seeFilesTab } from "../../integrations/review/filesTabMemory.ts";
import { WorkflowStepButton } from "../../workflow/WorkflowStepButton.tsx";
import { TranscriptsPage } from "./TranscriptsPage.tsx";
import { useScriptsAndPrompts } from "../../scripts-and-prompts/menu.ts";
import { TabHost } from "../../integrations/client.tsx";
import { useLeaderGroup } from "../../app-root/keyboard/leader.tsx";
import { useChangeRecord } from "./useChangeRecord.ts";

/**
 * One change's page: the change's controls and its terminal windows' row above its terminal (or the
 * browser tab picked from the same row, in the terminal's place), with
 * one of its views — the plan, the workflow, the dashboard, an extension's tab — in a panel beside
 * it, opened and hidden from the strip down the page's right edge. A view that needs the width
 * takes the whole page instead, the terminal hidden while it shows; so does a maximized one, and any
 * view of a change with no terminal and no browser tab. This is the composer: what the
 * views are made of lives in `ChangeControls`, `ChangeDashboard` and `PlanPage`, the strip and the
 * panel's parts in `ChangePanel`, which view shows and how in `useViewPanel`, and the two ways a
 * change ends are `CompleteAnywayDialog` and `CancelDialog`, asked for before anything runs.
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
  onTerminalShown,
  onMoveWindow,
  onRenameWindow,
  onCloseWindow,
  onOpenPage,
  onOpenConfigFile,
  onOpenProject,
  onChanged,
  onWindowsCreated,
  windowPick,
}: {
  id: string;
  /** Which server owns this change: `""` for the local one, the local workspace id for a remote
   * one. Every change-scoped call goes to `clientFor(source)`. */
  source: string;
  /** Which view of the change is open beside the terminal: a core view, a tab an extension
   * contributes, or `terminals` for none. */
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
   * is not the window it points at by the time the choice is sent. The page stays where it is:
   * the terminal is beside the panel (a full-page view is closed here first). */
  onSelectWindow: (windowId: string) => void;
  /** Whether the terminal is on screen, each time that changes: what silences a notice for the
   * window you are looking at. */
  onTerminalShown: (shown: boolean) => void;
  /** A dragged tab landed: the window at `from` takes the place of the one at `to`. */
  onMoveWindow: (from: number, to: number) => void;
  /** Name a window from its tab's menu, or clear the name (blank) back to the default. */
  onRenameWindow: (windowId: string, title: string) => void;
  /** Close a window, and what runs in it, from its tab's menu. */
  onCloseWindow: (windowId: string) => void;
  /** Opening one of the change's views, or `terminals` to hide the open one: they are views of
   * the same change, not separate places. */
  onOpenPage: (page: Page) => void;
  /** Open a configuration file in the Configuration view. */
  onOpenConfigFile: (file: ConfigFileTarget) => void;
  /** Open a project, by its workspace on the change's own server. */
  onOpenProject: (workspace: string, project: string) => void;
  /** The change was renamed, completed or otherwise altered: the lists elsewhere are stale. */
  onChanged: () => void;
  /** The new-terminal dialog opened windows: its answer is the change's list, which the store
   * takes as a mutation's answer, so no read is needed and none leaves a gap to see. */
  onWindowsCreated: (windows: readonly TerminalWindow[]) => Promise<void>;
  /** The server's platform: what the terminal's key hints and shortcut assume. */
  platform: Platform;
  /** Counts the windows of this change picked from outside the page (a notification, the
   * navigation column): each new count puts the terminal back in place of a browser tab. */
  windowPick?: number;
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
    moveToProject,
  } = useChangeRecord({ id, source, onChanged });
  const { Pane: TerminalPane, CheatSheet } = useTerminalSlot();
  // Null while the dialog is closed; otherwise how it was opened, which is what its key hints
  // answer to.
  const [newTerminal, setNewTerminal] = useState<NewTerminalOpener | null>(null);
  const [selectTerminalOpen, setSelectTerminalOpen] = useState(false);
  const [harnessProfileDialogOpen, setHarnessDialogOpen] = useState(false);
  const [cheatSheet, setCheatSheet] = useState(false);

  // The projects of the change's workspace: the one it is in, by name, and those it can move to.
  const [choosingProject, setChoosingProject] = useState(false);
  const { projects } = useProjects({ client, source, target: { change: id }, wanted: !blocked });
  const projectId = change?.project;
  const project = projects?.find((one) => one.id === projectId);
  const openProject = (): void => {
    if (project !== undefined) onOpenProject(project.workspace, project.id);
  };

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

  // The change's browser tabs, and which one shows in the terminal's place: none is the terminal.
  // Which one is this page's choice (the window on screen is the server's), remembered for the
  // session like the open view. A tab that is gone — closed here, elsewhere or by an agent —
  // leaves the terminal showing; until the list is read the memory is trusted.
  const browser = useBrowserTabs({ changeId: id, source, client, blocked });
  const [chosenBrowserTab, setChosenBrowserTab] = useState<string | undefined>(() => shownBrowserTabOf(key));
  const shownBrowserTab = resolveShownBrowserTab(chosenBrowserTab, browser.tabs, browser.known);
  useEffect(() => {
    if (browser.known || shownBrowserTab !== undefined) seeBrowserTab(key, shownBrowserTab);
  }, [key, shownBrowserTab, browser.known]);
  // The tabs shown at least once stay mounted, out of sight, so going back to one finds its page as
  // it was. One never shown loads nothing.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<string>>(() =>
    chosenBrowserTab === undefined ? new Set() : new Set([chosenBrowserTab]),
  );
  const visitBrowserTab = useCallback((tabId: string): void => {
    setVisitedTabs((visited) => (visited.has(tabId) ? visited : new Set([...visited, tabId])));
  }, []);
  // An agent reading a tab: one never shown is mounted out of sight to be read.
  const browserReads = useBrowserReads({ changeId: id, source, client, blocked, mount: visitBrowserTab });
  // A window picked from outside the page — a notification, the navigation column — is a terminal
  // to look at: the browser tab steps aside. The app counts those picks (and forgets the remembered
  // tab itself, for a page that mounts with the pick); a pick of the window already active counts too.
  const lastWindowPick = useRef(windowPick);
  useEffect(() => {
    if (lastWindowPick.current === windowPick) return;
    lastWindowPick.current = windowPick;
    setChosenBrowserTab(undefined);
  }, [windowPick]);

  const hasWindows = windows.length > 0;
  // With no window and no browser tab there is nothing for a view to sit beside: it has the page. A
  // browser list still being read counts as empty unless one of its tabs is showing: most changes have
  // none, and waiting for it would draw the split first on every visit.
  const nothingOpen =
    windowsKnown && !hasWindows && browser.tabs.length === 0 && shownBrowserTab === undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  // The views the strip shows, which one is open, and how it sits on the page.
  const resolveView = (id: Page): ResolvedChangePage => resolveChangePage(id, tabs ?? [], { finished });
  const panel = useViewPanel({
    memoryKey: key,
    page,
    nav: changeNav(tabs ?? [], { finished }),
    resolve: (id) => viewIdOf(resolveView(id)),
    home: "plan",
    known: tabs !== undefined && change !== undefined,
    nothingOpen,
    body: bodyRef,
    onOpenPage,
  });
  const { nav, activeId, activeTitle, layout, showMain, toggleMaximized, hide } = panel;
  const active = resolveView(activeId);
  /** Open a workflow template where it is edited: a checkout's in this change's Files tab, any other in
   * the Configuration view. Answers why not when it cannot be. */
  const openTemplate = (change: Change, template: TemplatePlace, workspace: string): string | undefined => {
    if (template.source !== "repository") {
      // A remote change's workspace is known here by its source: the local id of that workspace.
      onOpenConfigFile({
        workspace: source === "" ? workspace : source,
        builtin: template.source === "builtin",
        path: template.path,
      });
      return undefined;
    }
    const repo = repoPathsOf(change).find((path) => baseName(path) === template.repository);
    if (tabs === undefined) return "this change's tabs are still being read: try again in a moment";
    if (repo === undefined || !tabs.some((tab) => tab.id === "review"))
      return `the template is ${template.path} in ${template.repository}, which this page cannot open`;
    seeFilesTab(key, { focus: { kind: "file", repo, file: template.path }, tab: "files" });
    onOpenPage("review");
    return undefined;
  };
  // The terminal's place shows unless a view has the whole page: it is the page's own content. In
  // it is the terminal, or the browser tab picked instead.
  const mainShows = layout !== "full";
  const terminalShows = mainShows && shownBrowserTab === undefined;
  useEffect(() => {
    onTerminalShown(terminalShows && hasWindows);
  }, [terminalShows, hasWindows, onTerminalShown]);
  // The keyboard is the terminal's unless something else has a claim to it: a control on this page
  // gives it back without asking.
  const { focusRequest, giveTerminalKeyboard } = useTerminalKeyboard(terminalShows && hasWindows);

  // The windows' scripts and prompts are the change's menu's too: one menu, with the change's own
  // endings at the top and the window's work under them (scripts-and-prompts/menu.ts).
  const runnables = useScriptsAndPrompts({
    changeId: id,
    windows,
    disabled: blocked,
    onOpenCheatSheet: () => setCheatSheet(true),
    onRan: giveTerminalKeyboard,
    onNotice: setNotice,
  });

  // Read once per change — and again when an unavailable workspace comes back — so the workflow
  // button's first entry is there before any menu opened. Not while unavailable: nothing answers.
  const refreshRunnables = runnables.refresh;
  useEffect(() => {
    if (!blocked) refreshRunnables();
  }, [refreshRunnables, blocked]);

  /** A window chosen from the row is a terminal to look at. */
  const selectWindow = (windowId: string): void => {
    setChosenBrowserTab(undefined);
    onSelectWindow(windowId);
    showMain();
  };
  /** A browser tab chosen from the row shows in the terminal's place, the same way. */
  const selectBrowserTab = (tabId: string): void => {
    setChosenBrowserTab(tabId);
    visitBrowserTab(tabId);
    showMain();
  };
  const browserFailed = (e: unknown): void => setNotice(e instanceof Error ? e.message : String(e));
  const changeId = ChangeId.make(id);
  const followBrowserTab = (tabId: string, navigation: BrowserNavigation): void => {
    if (blocked || (navigation.url === undefined && navigation.pageTitle === undefined)) return;
    client.browser.update(changeId, tabId, navigation).then(browser.replace, () => {
      // A page that moved on while the change could not be told is not worth a banner: the next
      // navigation says where it is again.
    });
  };
  const renameBrowserTab = (tabId: string, title: string): void => {
    client.browser.update(changeId, tabId, { title }).then(browser.replace, browserFailed);
  };
  const placeBrowserTabs = (order: readonly BrowserPlacementDto[]): void => {
    client.browser.place(changeId, order).then(
      (view) => browser.apply(view.tabs),
      (e: unknown) => {
        // The row read again shows where the tabs are, and the drag can be made again on it. A tab
        // closed elsewhere since the drop (404) is that race and needs no word; any other refusal
        // (a finished change, the server out of reach) says why.
        browser.reload();
        if (!(e instanceof ClientError && e.status === 404)) browserFailed(e);
      },
    );
  };
  const closeBrowserTab = (tabId: string): void => {
    client.browser.close(changeId, tabId).then((view) => {
      browser.apply(view.tabs);
      setVisitedTabs((visited) => new Set([...visited].filter((one) => one !== tabId)));
      if (chosenBrowserTab === tabId) setChosenBrowserTab(undefined);
    }, browserFailed);
  };

  // A link opened "in a Corvi tab" — from the terminal or from the page — opens here, and is the
  // one to look at. A finished change's tabs are a record, so its links go to the system's browser.
  useLinkTabs(
    blocked || finished
      ? undefined
      : (url) => {
          client.browser.open(changeId, url).then((opened) => {
            browser.apply(opened.tabs);
            selectBrowserTab(opened.tab.id);
          }, browserFailed);
        },
  );

  // The page's controls, in the order the leader reads them: the views in the strip (one key, then
  // a number), then the terminals' "+" and their list, then the title row's three menus — which sit above the
  // row but come last, so the row keeps the keys nearest its start (app-root/keyboard/leader.tsx).
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const tabRowRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  useChromeHeight(chromeRef);
  const newWindowRef = useRef<HTMLButtonElement>(null);
  /** Every new terminal goes through the dialog: the "+" tab and its leader key both land here.
   * Opening it is all this does — nothing is created, and the page does not move — so Cancel
   * leaves the change exactly as it was. */
  const openNewTerminal = (opener: NewTerminalOpener): void => {
    setNewTerminal(opener);
  };
  const workflowRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLButtonElement>(null);
  const maximizeRef = useRef<HTMLButtonElement>(null);
  // The page's keys, in the order the leader reads them: the views, "+", the window list, the title
  // row's three menus (which sit above the row but come after it), then the open view's Maximize.
  // The wizard registers the same letters under its own id: the two surfaces never mount together, so
  // one row serves both and a key means the same position in each. The window row's caps sit above their control's
  // trailing corner, where they cover no label; the views' numbers sit in their buttons' top
  // corner, since the strip is at the window's edge with no room beside it.
  useLeaderGroup("view", "asdfghjkl", () => [
    // The views are one key: it numbers them, so the strip spends a single letter however many
    // extensions add a view, and a view's number is its place in the strip.
    {
      kind: "selector",
      align: "start",
      items: () =>
        nav.map((tab) => ({ element: tabRefs.current.get(tab.id) ?? null, align: "start" as const })),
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
    {
      kind: "target",
      element: windowListTarget(tabRowRef.current),
      align: "above",
      run: () => setSelectTerminalOpen(true),
    },
    { kind: "target", element: workflowRef.current, keep: true },
    { kind: "target", element: statusRef.current, keep: true },
    { kind: "target", element: actionsRef.current, keep: true },
    // The open view's Maximize comes last, so a view without one moves no other key.
    { kind: "target", element: maximizeRef.current },
  ]);

  /** The pane the terminal shows: the active window's focused pane, so the socket attaches to
   * that pane's own pty and switching windows or panes reconnects. A split window's other panes
   * are composed in 5b; the page renders the active one for now. */
  const activeWindow = windows.find((window) => window.active);
  const activePaneId = activeWindow?.activePane ?? activeWindow?.id ?? null;

  /** The change's terminal windows, in one row under the title: the views are not here but in the
   * strip down the page's right edge, so the row is the terminal's own. */
  const changeTabs = (
    <div className="change-tabs" ref={tabRowRef}>
      <WindowTabs
        leaderNewRef={newWindowRef}
        terminals={terminalShows}
        windows={windows}
        browserTabs={browser.tabs}
        shownBrowserTab={mainShows ? shownBrowserTab : undefined}
        disabled={blocked}
        onSelectWindow={selectWindow}
        onNewWindow={openNewTerminal}
        onMoveWindow={onMoveWindow}
        onRenameWindow={onRenameWindow}
        onCloseWindow={onCloseWindow}
        onSelectBrowserTab={selectBrowserTab}
        onPlaceBrowserTabs={placeBrowserTabs}
        onRenameBrowserTab={renameBrowserTab}
        onCloseBrowserTab={closeBrowserTab}
      />
    </div>
  );

  return (
    <div className="page change-page">
      {/* The title row and the tab row are one sticky block: nothing sits between them, and the
          wrapper carries the stickiness so neither row needs an offset that tracks the other's
          height. The title row is the window's in the app; the row under it is the change's. */}
      <div className="page-chrome change-chrome" ref={chromeRef}>
        <ChangeControls
          step={
            <WorkflowStepButton
              changeId={id}
              blocked={blocked || finished}
              onOpen={() => onOpenPage("workflow")}
              follow={runnables.namedPrompt("workflow")}
              onMenuOpen={runnables.refresh}
              triggerRef={workflowRef}
            />
          }
          {...(project === undefined ? {} : { project: { title: project.title, onOpen: openProject } })}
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
                  ...(project === undefined
                    ? []
                    : [{ label: `Open project ${project.title}`, onSelect: openProject }]),
                  {
                    label: projectId === undefined ? "Put in a project…" : "Move to another project…",
                    disabled: blocked,
                    onSelect: () => setChoosingProject(true),
                  },
                ]),
            ...runnables.entries,
          ]}
          onActionsOpen={runnables.refresh}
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
      <CheatSheet open={cheatSheet} onClose={() => setCheatSheet(false)} platform={platform} />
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
      {/* The page's body: the terminal, the open view's panel beside it, and the strip of views
          down the right edge. The row is what the panel's width is measured against. */}
      <div
        className={`change-body${layout === "none" ? "" : ` panel-${layout}`}`}
        ref={bodyRef}
        style={{ "--panel-width": `${panel.edge.width}px` } as CSSProperties}
      >
        <div className="change-main" hidden={!mainShows}>
          {/* The terminal: the only place a pty is attached, mounted while the change has a window
              to attach to, and kept mounted (only hidden) under a full-page view, so its shells
              keep their screens. A change with none shows the empty view below instead, and no
              socket is asked for. */}
          {hasWindows && (
            <div className="terminal-host" hidden={shownBrowserTab !== undefined}>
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
                visible={terminalShows}
                focusRequest={focusRequest}
                platform={platform}
                page={terminalPage}
              />
            </div>
          )}
          {/* No window, and browser tabs of which none is picked: the terminal's place says how to
              open one, with the "+" the way in. Left blank while the window list is unread, which is
              not the same claim as "none"; with no browser tab either, a view has the page. */}
          {windowsKnown && !hasWindows && !nothingOpen && shownBrowserTab === undefined && (
            <div className="terminal-empty">
              <p className="hint">No terminal in this change yet — open one with +.</p>
            </div>
          )}
          {/* The browser tabs shown so far, the one picked on top and the rest out of sight but
              loaded, so switching back does not load a page again. */}
          {browser.tabs.some((tab) => visitedTabs.has(tab.id)) && (
            <div className={shownBrowserTab === undefined ? "browser-host offstage" : "browser-host"}>
              {browser.tabs
                .filter((tab) => visitedTabs.has(tab.id))
                .map((tab) => (
                  <BrowserPane
                    key={tab.id}
                    tab={tab}
                    visible={mainShows && shownBrowserTab === tab.id}
                    disabled={blocked}
                    onNavigated={(navigation) => followBrowserTab(tab.id, navigation)}
                    onReadable={(reader) => browserReads.register(tab.id, reader)}
                  />
                ))}
            </div>
          )}
        </div>
        {layout === "split" && <ResizeHandle edge={panel.edge} label="Resize the panel" />}
        {/* The open view. Keyed by the view, so arriving at one is the transition — core views and
            extension tabs alike, with no list of roots to maintain. The panel is a size container:
            the views lay themselves out for its width, not the window's. */}
        {layout !== "none" && (
          <section className="change-panel" key={activeId} aria-label={activeTitle}>
            {panel.headed && (
              <PanelHeader
                title={activeTitle}
                maximized={panel.maximized}
                maximizeRef={maximizeRef}
                onToggleMaximized={toggleMaximized}
                onHide={hide}
              />
            )}
            <div className="view-slot">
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
                  <WorkflowPage
                    changeId={id}
                    readOnly={isFinished(change) || blocked}
                    onOpenTemplate={(template, workspace) => openTemplate(change, template, workspace)}
                  />
                ) : (
                  <p className="hint">loading…</p>
                ))}
              {active.kind === "transcripts" && <TranscriptsPage changeId={id} />}
              {/* An extension's own tab. It gets the change, which may still be loading: nothing to
                  hand it means a hint rather than a crash. */}
              {active.kind === "tab" &&
                (change ? (
                  <TabHost
                    key={active.tab.id}
                    info={active.tab}
                    change={change}
                    workspace={change.workspace}
                  />
                ) : (
                  <p className="hint">loading…</p>
                ))}
            </div>
          </section>
        )}
        <ToolStrip
          label="Change views"
          nav={nav}
          activeId={layout === "none" ? null : activeId}
          onToggle={panel.toggleView}
          buttonRef={(view, element) => {
            if (element === null) tabRefs.current.delete(view);
            else tabRefs.current.set(view, element);
          }}
        />
      </div>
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
      {choosingProject && (
        <ChangeProjectDialog
          current={projectId}
          projects={projects}
          onMove={moveToProject}
          onClose={() => setChoosingProject(false)}
        />
      )}
      {change !== undefined && (
        <NewTerminalDialog
          open={newTerminal !== null}
          opener={newTerminal ?? "pointer"}
          of={changeId}
          client={client}
          windows={windows}
          currentDirectory={activeWindow?.cwd}
          onClose={() => setNewTerminal(null)}
          onCreated={async (windows) => {
            // OK is what opens a terminal. The dialog's answer is the change's windows, so the
            // store has them before the page moves: there is no round trip in which the terminal
            // view would say the change has none.
            await onWindowsCreated(windows);
            // A new window is a terminal to look at.
            setChosenBrowserTab(undefined);
            showMain();
            giveTerminalKeyboard();
          }}
          onBrowserOpened={(tab, tabs) => {
            // The page opened here is the one to look at.
            browser.apply(tabs);
            selectBrowserTab(tab.id);
          }}
        />
      )}
      {change !== undefined && (
        <SelectTerminalDialog
          open={selectTerminalOpen}
          windows={windows}
          browserTabs={browser.tabs}
          shownBrowserTab={shownBrowserTab}
          onPick={selectWindow}
          onPickBrowserTab={selectBrowserTab}
          onClose={() => setSelectTerminalOpen(false)}
        />
      )}
    </div>
  );
}
