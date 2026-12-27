import { type CSSProperties, type JSX, useCallback, useEffect, useRef, useState } from "react";
import { apiClient, type Change } from "./api.ts";
import { byWorkOrder, isFinished, isIdeation } from "../domain/change.ts";
import { stateClass } from "./stateClass.ts";
import { ChangeCard } from "./ChangeCard.tsx";
import { moment } from "./moment.ts";
import { Sidebar } from "./Sidebar.tsx";
import { RemoteAvailabilityBanner, StaleMarker } from "./sources/RemoteAvailability.tsx";
import { forgetChange, lastViewOf, seeBrowserTab } from "./remember.ts";
import { useChanges, useTerminal, useWindows } from "./state.ts";
import {
  changeKey,
  SourceContext,
  SourcesProvider,
  useAvailability,
  useSources,
  useSourceAvailability,
  useSourceOwner,
  WorkspaceSourceContext,
} from "./sources/sources.ts";
import { inWorkspace, listedPages, usePages, useWorkspaces } from "../workspace/client/workspaces.ts";
import { Wizard } from "../wizard/index.ts";
import { applyPatch, EMPTY_DRAFT, projectPatch, type Draft, type DraftPatch } from "../wizard/draft.ts";
import { ChangeView } from "../change-page/client/ChangeView.tsx";
import { PageHost } from "../integrations/client.tsx";
import { SettingsPage } from "../settings/client/SettingsPage.tsx";
import { UnsavedChangesDialog } from "./ui/UnsavedChangesDialog.tsx";
import { pathOf, viewOf, type LeaveGuard, type View } from "./navigation.ts";
import { Notifier } from "./notify.tsx";
import { UpdateNotice } from "../app-update/UpdateNotice.tsx";
import { UpdateDialog } from "../app-update/UpdateDialog.tsx";
import { useAppUpdate } from "../app-update/state.ts";
import { HostRestartDialog } from "../terminals/client/HostRestartDialog.tsx";
import { hostMismatchTitle, useHostRestart } from "../terminals/client/hostRestart.ts";
import { hostOf } from "./host.ts";
import { MenuIcon } from "./ui/icons.tsx";
import { useContextMenu } from "./contextMenu.ts";
import { setLinkClicks } from "../browser/client/links.ts";
import { PageLinks } from "../browser/client/PageLinks.tsx";
import { reportDesk } from "./desk.ts";
import { guardFileDrops } from "./dropGuard.ts";
import type { TerminalSlot } from "../terminalSlot.ts";
import { TerminalSlotProvider } from "./terminalSlotContext.ts";
import { SessionGate } from "./SessionGate.tsx";
import { TITLE_BAR_HEIGHT, trafficLightInset } from "../domain/chrome.ts";
import { coloursOf, CORVI_COLOURS } from "../domain/theme.ts";
import { applyChangeColours, applyStoredTheme } from "./theme.ts";
import { applyStoredMonoFont, loadSymbolsFont } from "./monoFont.ts";
import { applyInterfaceSize, interfaceSize, useInterfaceSizeChords, useSteppedSize } from "./textSize.ts";
import { ConfigurationPage } from "../config-files/ConfigurationPage.tsx";
import { FeedbackPage } from "../feedback/FeedbackPage.tsx";
import { ProjectsPage } from "../projects/ProjectsPage.tsx";
import { ProjectView } from "../projects/ProjectView.tsx";
import {
  changesOfProject,
  placeOfWorkspace,
  PROJECT_HOME,
  windowsKeyOf,
  workspaceHere,
} from "../projects/model.ts";
import { NewFeedbackDialog } from "../feedback/NewFeedbackDialog.tsx";
import { whoseOfKey, windowsKey, type Whose } from "./whose.ts";
import { EventLogPage } from "../event-log/EventLogPage.tsx";
import { QuestionsPage } from "../questions/QuestionsPage.tsx";
import { useOpenQuestions } from "../questions/useOpenQuestions.ts";
import { LeaderProvider, useLeaderActive } from "./keyboard/leader.tsx";
import { PageChrome } from "./ui/PageChrome.tsx";
import { FileBrowserSandbox } from "../sandbox/FileBrowserSandbox.tsx";

function Home({
  changes,
  error,
  stale,
  staleSources,
  newBlocked,
  onOpen,
  onNew,
}: {
  // undefined until the list has been read: "none yet" and "not known yet" are different things.
  changes: Change[] | undefined;
  error: string | null;
  /** Some workspaces are unavailable: the rows below are their last known answers. */
  stale?: boolean;
  /** The sources whose rows are the last known answer, so each card can say so too. */
  staleSources?: readonly string[];
  /** The selected workspace is a remote that cannot be reached: a new idea there cannot be
   * created, so the control is disabled rather than failing at the last step. A local selection
   * is never blocked. */
  newBlocked?: boolean;
  onOpen: (change: Change) => void;
  onNew: () => void;
}): JSX.Element {
  const availability = useAvailability();
  // A change card's cache-backed state is keyed by its source's generation too, so a retargeted
  // remote's card does not show the old target's summary.
  const cardKey = (source: string, id: string): string =>
    `${changeKey(source, id)}@${availability.entries[source]?.generation ?? ""}`;
  // Three lists, because they are read for different reasons: what is still an idea, what is
  // going on, and what happened. Ideas first — they are the newest thing and the thing you have
  // not started — then the active ones in work order, newest first within each.
  const ideas = (changes ?? []).filter(isIdeation).sort(byWorkOrder);
  const active = (changes ?? []).filter((c) => !isFinished(c) && !isIdeation(c)).sort(byWorkOrder);
  const finished = (changes ?? [])
    .filter(isFinished)
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));

  return (
    <div className="page">
      <PageChrome title="Changes">
        <span className="spacer" />
        <button
          className="create"
          title={newBlocked === true ? "this workspace is unavailable" : "start a new idea"}
          disabled={newBlocked}
          onClick={onNew}
        >
          New
        </button>
      </PageChrome>
      {error && <div className="error-banner">{error}</div>}
      {stale === true && (
        <p className="hint">
          <StaleMarker>stale</StaleMarker> an unavailable workspace's last known changes are shown below; they
          are readable, not live.
        </p>
      )}

      {/* Ideas have their own block above the work: they are a different kind of thing — a
          question, not a job — and reading them as rows among the active changes buries them. */}
      <h2 className="section">Ideas</h2>
      {!changes && !error && <p className="hint">loading…</p>}
      {changes && ideas.length === 0 && (
        <p className="hint">no ideas yet — start one with a title and a plan</p>
      )}
      <div className="change-cards">
        {ideas.map((c) => (
          <ChangeCard
            key={cardKey(c.source ?? "", c.id)}
            change={c}
            stale={(staleSources ?? []).includes(c.source ?? "")}
            onOpen={() => onOpen(c)}
          />
        ))}
      </div>

      <h2 className="section">Active changes</h2>
      {changes && active.length === 0 && <p className="hint">nothing in progress</p>}
      <div className="change-cards">
        {active.map((c) => (
          <ChangeCard
            key={cardKey(c.source ?? "", c.id)}
            change={c}
            stale={(staleSources ?? []).includes(c.source ?? "")}
            onOpen={() => onOpen(c)}
          />
        ))}
      </div>

      {finished.length > 0 && (
        <>
          {/* Not "Completed": a cancelled change is finished too, and the difference is the
              first thing you want to know about a row down here. */}
          <h2 className="section">Finished changes</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Change</th>
                <th>Story</th>
                <th>How it ended</th>
                <th>Repositories</th>
                <th>Created</th>
                <th>Finished</th>
              </tr>
            </thead>
            <tbody>
              {finished.map((c) => (
                <tr key={changeKey(c.source ?? "", c.id)} onClick={() => onOpen(c)}>
                  <td>{c.id}</td>
                  <td className="summary">{c.title ?? c.branch}</td>
                  <td className={stateClass(c.state)}>{c.state ?? "Completed"}</td>
                  <td>{(c.checkouts ?? []).length}</td>
                  <td>{moment(c.createdAt)}</td>
                  <td>{c.completedAt ? moment(c.completedAt) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function App(): JSX.Element {
  const [view, setViewState] = useState<View>(() =>
    viewOf(window.location.pathname + window.location.search),
  );
  // The old pages' URLs (`/harnesses`, `/workflows/steps`, …) open the Configuration view, and the
  // address bar then says so: the URL the leave guard compares is the one it writes. Loaded or
  // reached with Back, alike.
  useEffect(() => {
    if (view.name === "configuration" && pathOf(view) !== window.location.pathname + window.location.search)
      window.history.replaceState(null, "", pathOf(view));
  }, [view]);
  const { reload: reloadSources } = useSources();
  const { changes: everything, error, staleSources, reload } = useChanges();
  const { workspaces, chosen, choose, current: workspace, ready, platform } = useWorkspaces();
  // The pages the sidebar offers in this context, from the context's own server: which extensions
  // exist and what they contribute is not the page's to know. Undefined ("All work") is the local
  // server's default context, which is what a request without a workspace gets. A remote
  // workspace asks its own server through the gateway, naming its own id there (`remote.workspace`),
  // which is also the id a page's own requests carry.
  const owner = useSourceOwner();
  const pageClient = workspace?.remote ? owner.clientFor(workspace.id) : apiClient;
  // Where the project on screen is; undefined on any other page, and until the workspaces are known.
  const projectWorkspace =
    view.name === "project" ? workspaces.find((one) => one.id === view.workspace) : undefined;
  const projectPlace = projectWorkspace === undefined ? undefined : placeOfWorkspace(projectWorkspace);
  // The source the page is actually showing, so an unavailable change or project opened by direct
  // link (or from "All work") banners by its own source, not only by the chosen workspace.
  const viewedSource =
    view.name === "change"
      ? (view.source ?? "")
      : view.name === "project"
        ? (projectPlace?.source ?? "")
        : workspace?.remote
          ? workspace.id
          : "";
  const viewedName =
    workspaces.find((candidate) => (candidate.remote !== undefined ? candidate.id : "") === viewedSource)
      ?.name ?? "";
  const pageWorkspace = workspace?.remote ? workspace.remote.workspace : workspace?.id;
  // The workspace-scoped page list is keyed by its source's generation: a retarget clears it.
  const pageSource = workspace?.remote ? workspace.id : "";
  const pageAvailability = useSourceAvailability(pageSource);
  // The sidebar's count of questions still waiting for an answer, in the selected workspace.
  const openQuestions = useOpenQuestions({
    client: pageClient,
    source: pageSource,
    workspace: pageWorkspace,
    generation: pageAvailability.generation,
    available: pageAvailability.status._tag === "available",
  });
  // The sidebar's new-feedback dialog: written in the selected workspace, over whatever is open.
  const [newFeedback, setNewFeedback] = useState(false);
  // A new idea is created in the selected context: a remote that cannot be reached disables the
  // create controls; a local selection (or All work's local default) stays usable.
  const createSource = workspace?.remote ? workspace.id : "";
  const createBlocked = useSourceAvailability(createSource).status._tag !== "available";
  const {
    pages,
    settled: pagesSettled,
    reload: reloadPages,
  } = usePages({
    client: pageClient,
    source: pageSource,
    workspace: pageWorkspace,
    generation: pageAvailability.generation,
    available: pageAvailability.status._tag === "available",
  });
  // One context at a time: the lists, the overview and what a new change is made in. Undefined
  // until the contexts are known, which reads as "loading" rather than as "everything".
  const changes = everything && ready ? inWorkspace(everything, chosen, workspaces) : undefined;
  // The changes a workspace-scoped page can name: those its own server holds.
  const pageChanges = (changes ?? []).filter((c) => (c.source ?? "") === pageSource);

  // The idea being written: the wizard's form, owned here so that leaving `/new` does not lose
  // it. A draft is not a change — nothing is written until "Create idea" (packages/ui-corvi/src/wizard/draft.ts).
  const [draft, setDraft] = useState<Draft>();
  // `/new` is the draft's page: a deep link or Back into it opens a fresh one when there is
  // none. Only on entering the view, so an emptied draft is not quietly re-made.
  useEffect(() => {
    if (view.name === "new") setDraft((d) => d ?? { ...EMPTY_DRAFT });
  }, [view.name]);
  // Patches are applied to what the last render held, so a step may change several fields in
  // one go (an issue pick sets the payload, the ticket and the id) without losing the rest.
  const changeDraft = useCallback(
    (patch: DraftPatch): void => setDraft((d) => (d ? applyPatch(d, patch) : d)),
    [],
  );

  // The navigation drawer a narrow window uses: there the column is an overlay, opened by the
  // toggle and closed by a navigation, Escape, a resize back above the breakpoint, or a click on
  // its backdrop. On a wide window the column is always in the flow and this does nothing.
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Leaving a page closes the drawer, whether it was a change, a window, a page, a workspace, or
  // the wizard: the click that navigates leaves the destination visible, not the menu. The
  // `/api/pages` re-resolver below returns `current` when the view did not change, so background
  // refreshes never trigger this effect while window switches and same-page clicks still do.
  useEffect(() => {
    setDrawerOpen(false);
  }, [view, chosen]);

  // A file dropped beside the terminal is refused rather than opened by another program.
  useEffect(() => guardFileDrops(document), []);
  useEffect(
    // A report that does not arrive is made again at the next use.
    () => reportDesk((report) => void apiClient.desk.report(report).catch(() => undefined)),
    [],
  );

  // Widening past the breakpoint puts the column back in the flow, so the drawer has nothing to
  // cover.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 721px)");
    const onChange = (): void => {
      if (wide.matches) setDrawerOpen(false);
    };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  // Escape is the keyboard's close while the drawer is open. Capture phase, and the key is taken
  // rather than passed on: a terminal underneath encodes keys as input and would swallow it before
  // it bubbled (packages/ui-corvi/src/app-root/ui/Menu.tsx).
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [drawerOpen]);

  // An open drawer owns the scroll: the content behind it must not move under the pointer.
  useEffect(() => {
    document.body.classList.toggle("drawer-open", drawerOpen);
    return () => document.body.classList.remove("drawer-open");
  }, [drawerOpen]);

  const selected = view.name === "change" ? view.id : null;
  // Found among all of them, not the filtered list: a link to a change in another workspace
  // should open it rather than say it does not exist.
  // The view names both halves of the identity, so a change the filter hides still opens, and a
  // remote change sharing an id with a local one is not confused for it.
  const selectedSource = view.name === "change" ? view.source : "";
  // Keying the change page by (source, id, generation) remounts it on a retarget, clearing its
  // mounted reads and cache-backed state; a same-generation outage does not remount.
  const selectedGeneration = useSourceAvailability(selectedSource).generation;
  const projectGeneration = useSourceAvailability(projectPlace?.source ?? "").generation;
  const change = (everything ?? []).find((c) => c.id === selected && (c.source ?? "") === selectedSource);
  // A change's page is a frame, and a project's is: its terminal and the panel beside it fill what
  // the chrome leaves, so the page gives up the padding a normal page has.
  const framed = view.name === "change" || view.name === "project";
  // Whose terminals that page shows: the source, who, and the key its windows are listed under.
  const terminalSource = view.name === "project" ? (projectPlace?.source ?? "") : selectedSource;
  const terminalWhose: Whose | undefined =
    view.name === "change"
      ? { role: "change", change: view.id }
      : view.name === "project" && projectPlace !== undefined
        ? { role: "project", workspace: projectPlace.workspace, project: view.id }
        : undefined;
  const terminalOwner = terminalWhose === undefined ? null : windowsKey(terminalWhose);
  // Whether that page's terminal is on screen — alone or beside a view, not under one that
  // takes the whole page. The page reports it; until it does, nothing is assumed seen.
  const [terminalShown, setTerminalShown] = useState(false);
  // The terminals belong to the changes, not to the page you are on: the column lists every
  // change's windows, whichever change you are looking at. Pushed by the server, so this costs
  // one connection and no polling.
  const terminals = useWindows();
  // Whether a window exists decides whether there is anything to attach to: a change with none
  // shows its empty terminal view instead, and nothing asks the server for a socket URL.
  const ownWindows =
    terminalOwner === null ? undefined : terminals.windows[changeKey(terminalSource, terminalOwner)];
  // A change's terminal is on its page whichever view is open beside it (a full-page view only
  // hides it), so a change with a window keeps its socket for as long as it is open.
  const terminal = useTerminal(
    terminalSource,
    terminalOwner,
    Boolean(change?.completedAt),
    framed && (ownWindows?.length ?? 0) > 0,
  );

  // Spaces lights the page with the open change's own colour pair; the overview, the wizard and
  // the pages that belong to no change keep Corvi's own pair. The values are what the theme's sky
  // reads, and it glides from one pair to the next (`--hue-a`/`--hue-b` in styles.css).
  const changeColours = change === undefined ? CORVI_COLOURS : coloursOf(change.id, isIdeation(change));
  // Which change the pair belongs to, so only a real move between two changes glides: the first
  // pair of a page load, and a move to or from the overview, are painted.
  const colourSource = useRef<string | null>(null);
  const colourKey = change === undefined ? "" : `${change.source ?? ""}\u0000${change.id}`;
  useEffect(() => {
    const previous = colourSource.current;
    const animate = previous !== null && previous !== "" && colourKey !== "" && previous !== colourKey;
    colourSource.current = colourKey;
    applyChangeColours(changeColours, animate);
  }, [changeColours.from, changeColours.to, colourKey]);

  // Navigating pushes a history entry; Back and a reload both land on the same page. A page
  // with unsaved edits publishes a leave guard (app-root/navigation.ts); while it is dirty, the
  // navigation is held and UnsavedChangesDialog gives the three answers.
  const guard = useRef<LeaveGuard | null>(null);
  const onGuard = useCallback((next: LeaveGuard | null): void => {
    guard.current = next;
  }, []);
  // The navigation the guard held up — with what the guard says is unsaved, its own words for
  // the prompt — and whether its save is running.
  const [leaving, setLeaving] = useState<{ target: View; subject: string } | null>(null);
  const [leaveSaving, setLeaveSaving] = useState(false);

  const applyView = (next: View): void => {
    if (pathOf(next) !== window.location.pathname + window.location.search)
      window.history.pushState(null, "", pathOf(next));
    setViewState(next);
  };
  const setView = (next: View): void => {
    // Clicking the page you are on is not leaving it: the guard has nothing to say.
    if (guard.current?.dirty && pathOf(next) !== window.location.pathname + window.location.search) {
      setLeaving({ target: next, subject: guard.current.subject });
      return;
    }
    applyView(next);
  };

  // The prompt's three answers. A proceed drops the guard first, so a stale one can never block
  // the page being opened; Stay — what Escape does — changes nothing.
  const stay = (): void => {
    setLeaving(null);
  };
  const discardAndLeave = (): void => {
    if (!leaving) return;
    const held = leaving.target;
    guard.current = null;
    setLeaving(null);
    applyView(held);
  };
  const saveAndLeave = async (): Promise<void> => {
    if (!leaving) return;
    const held = leaving.target;
    setLeaveSaving(true);
    // The page's own save, so a failure is the page's own: the dialog closes, the page's error
    // banner explains, and the draft and its guard both stay.
    const saved = (await guard.current?.save()) ?? false;
    setLeaveSaving(false);
    if (!saved) {
      setLeaving(null);
      return;
    }
    guard.current = null;
    setLeaving(null);
    applyView(held);
  };

  /** Give up on the idea being written: the draft goes, and there is nothing else to show. */
  const discardDraft = (): void => {
    setDraft(undefined);
    setView({ name: "home" });
  };

  // A window picked from outside its change's page — a notification, the navigation column — is a
  // terminal to look at: the change's browser tab, if one was showing, steps aside. The memory is
  // dropped for a page that mounts with the pick, and the count tells a mounted one.
  const [windowPick, setWindowPick] = useState(0);
  const pickWindow = (source: string, change: string, windowId: string): void => {
    seeBrowserTab(changeKey(source, change), undefined);
    setWindowPick((n) => n + 1);
    terminals.select(source, change, windowId);
  };

  // A notification click comes back with the source it was about: activate the window, then open
  // that source's change — resolved by (source, change), so a remote notice for a change that
  // shares an id with a local one does not open the local one. The window is selected by the id
  // the notice carries: the index it had when the notification was made may belong to another
  // window by the time it is clicked, and it may have gone altogether, which the server answers
  // rather than the page guessing at a position. A notice about a window that closed names none.
  const openWindow = (source: string, whose: Whose | undefined, windowId: string): void => {
    // An event of nobody's (Corvi started): raising the window was all there was to do.
    if (whose === undefined) return;
    if (whose.role === "change") setView({ name: "change", source, id: whose.change, page: "terminals" });
    else
      setView({
        name: "project",
        workspace: workspaceHere({ source, workspace: whose.workspace }),
        id: whose.project,
        page: whose.role === "orchestrator" ? "orchestrator" : "terminals",
      });
    // The orchestrator's page shows the one window it has.
    if (windowId === "" || whose.role === "orchestrator") return;
    pickWindow(source, windowsKey(whose), windowId);
  };
  const openWindowRef = useRef(openWindow);
  openWindowRef.current = openWindow;
  useEffect(() => {
    // The contract the host calls after a notification is clicked; the wrapper keeps the
    // registered function from going stale as the view changes. A real browser has no host, and
    // nothing to register.
    hostOf()?.onOpenWindow((key, windowId, source) =>
      openWindowRef.current(source ?? "", whoseOfKey(key), windowId),
    );
  }, []);

  useEffect(() => {
    const onPop = (): void => {
      const next = viewOf(window.location.pathname + window.location.search, pagesRef.current);
      if (guard.current?.dirty) {
        // The history pointer has already moved, so the guarded view's own URL is pushed back:
        // the page on screen stays the one the URL names, and the popped target waits in the
        // prompt. Which page that is belongs to the guard, not to here.
        window.history.pushState(null, "", pathOf(guard.current.view));
        setLeaving({ target: next, subject: guard.current.subject });
        return;
      }
      setViewState(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The pages are the server's, and they may arrive after the first view was resolved: a link
  // or a reload on /azure-devops reads as home until then. Once known, the whole URL is re-read
  // (search included, as the initial state and popstate do). Only the views whose existence
  // depends on the page list are re-resolved: a change view does not, and rebuilding it would
  // drop the `?source=` that names its server and the transient `provision` a creation just put
  // on it — neither of which the URL can restore.
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => {
    setViewState((current) => {
      // A retarget clears the page list while it re-reads. Keep the open page across that clear so
      // it can remount for the new target (its key carries the generation); leave it only once the
      // settled list says the target no longer offers it. Without the settle check, the clearing
      // alone would navigate home and lose the page.
      if (current.name === "ext-page" && !pagesSettled) return current;
      if (current.name !== "home" && current.name !== "ext-page") return current;
      const next = viewOf(window.location.pathname + window.location.search, pages);
      const same =
        current.name === "ext-page" && next.name === "ext-page"
          ? current.id === next.id && current.extension === next.extension
          : next.name === current.name && pathOf(next) === pathOf(current);
      return same ? current : next;
    });
  }, [pages, pagesSettled]);

  // What the OS calls this window: the change's name, where Mission Control, the Dock menu and
  // the task switcher read it. The page draws no title of its own — its first row is the
  // change's — so this is the one place the window says what it is showing. index.html's title
  // is what it says on the pages that are about no change.
  // With the project it is of: the next one shows nothing of it while its own is read.
  const [projectTitle, setProjectTitle] = useState({ of: "", title: "" });
  const projectShown = changeKey(terminalSource, terminalOwner ?? "");
  const viewTitle =
    view.name === "project"
      ? projectTitle.of === projectShown
        ? projectTitle.title
        : view.id
      : (change?.title ?? change?.branch ?? "");
  useEffect(() => {
    document.title = viewTitle === "" ? "Corvi" : viewTitle;
  }, [viewTitle]);

  /** Open a project where it was left, or on one of its views. */
  const openProject = (of: string, id: string, page?: string): void => {
    const at = workspaces.find((one) => one.id === of);
    const place = at === undefined ? undefined : placeOfWorkspace(at);
    setView({
      name: "project",
      workspace: of,
      id,
      page:
        page ??
        (place === undefined
          ? PROJECT_HOME
          : lastViewOf(changeKey(place.source, windowsKeyOf(place, id)), PROJECT_HOME)),
    });
  };
  /** An idea in a project: the draft gets the project and the repositories it lacks, a draft already
   * begun included. The wizard makes a change where the switcher is, so that moves to the project. */
  const newChangeIn = (of: string, project: string, repositories: readonly string[]): void => {
    if (workspace !== undefined && workspace.id !== of) choose(of);
    setDraft((d) =>
      applyPatch(d ?? { ...EMPTY_DRAFT }, projectPatch({ workspace: of, id: project }, repositories)),
    );
    setView({ name: "new" });
  };

  // The right-click menu is the host's to draw and the setting's to decide (packages/ui-corvi/src/app-root/contextMenu.ts).
  // Read here rather than in the settings page, because the page has to behave by it either way.
  const [contextMenu, setContextMenu] = useState(true);
  const reloadSettings = useCallback((): void => {
    apiClient.settings
      .read()
      .then((view) => {
        setContextMenu(view.effective.contextMenu);
        // Where a link goes, by the same read (packages/ui-corvi/src/browser/client/links.ts).
        setLinkClicks({ terminal: view.effective.terminalLinkClick, page: view.effective.pageLinkClick });
      })
      .catch(() => {
        // A settings file that cannot be read leaves the default: a menu, like any browser.
      });
  }, []);
  useEffect(reloadSettings, [reloadSettings]);
  useContextMenu(contextMenu);

  // The window's own chrome, where there is a window: the height of the page's first row, and the
  // traffic lights macOS keeps in it (packages/ui-corvi/src/domain/chrome.ts). A browser has neither, so the row is
  // an ordinary one and nothing is laid out around it.
  const bridge = hostOf();
  // The app's own new version: the icon in the column's bottom row, the notice, and the dialog
  // behind them (packages/ui-corvi/src/app-update/state.ts).
  const appUpdate = useAppUpdate();
  // The terminal host this server is not running, and the restart it offers instead of taking
  // (packages/ui-corvi/src/terminals/client/hostRestart.ts).
  const hostRestart = useHostRestart();
  const zoom = useSteppedSize(interfaceSize) / 100;
  useInterfaceSizeChords();
  const chrome = {
    "--titlebar-height": `${TITLE_BAR_HEIGHT}px`,
    "--traffic-inset": bridge?.platform === "darwin" ? `${trafficLightInset(zoom)}px` : "0px",
  } as CSSProperties;

  // Leader mode's keys sit on the column, so on a window narrow enough to have it as a drawer,
  // the mode opens it and closes it again — unless you had opened it yourself. Read on the
  // transition only: closing the drawer during the mode is yours to do, not something the mode
  // undoes (app-root/keyboard/leader.tsx).
  const leaderActive = useLeaderActive();
  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const leaderOpenedDrawer = useRef(false);
  // Where the last press landed. A press inside the drawer ends the mode on mousedown, and closing
  // the drawer then would take the control out from under the click: the gesture finishes first
  // (app-root/keyboard/leader.tsx).
  const pressedInDrawer = useRef(false);
  const leaderActiveRef = useRef(leaderActive);
  leaderActiveRef.current = leaderActive;
  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      // Only the press that ends the mode is this flag's business, and it is read in the effect
      // that ends it. A press while the mode is off must not leave it set for a later session.
      if (!leaderActiveRef.current) return;
      // The drawer's own controls, and the toggle that closes it, finish their press before the
      // drawer may move: a navigation closes it, and the toggle closes it itself.
      pressedInDrawer.current =
        event.target instanceof Element && event.target.closest(".sidebar, .drawer-toggle") !== null;
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, []);
  useEffect(() => {
    if (leaderActive) {
      // A flag from a press in an earlier session is not this session's.
      pressedInDrawer.current = false;
      if (!window.matchMedia("(max-width: 720px)").matches) return;
      leaderOpenedDrawer.current = !drawerOpenRef.current;
      setDrawerOpen(true);
      return;
    }
    if (!leaderOpenedDrawer.current) return;
    leaderOpenedDrawer.current = false;
    if (pressedInDrawer.current) {
      // The click on the drawer's control navigates, and that closes it; a click on its blank
      // space leaves it open, which is what was pressed.
      pressedInDrawer.current = false;
      return;
    }
    setDrawerOpen(false);
  }, [leaderActive]);
  // A window that narrows under the mode has to give it the drawer too: the column is
  // off-screen otherwise, and its keys would be alive with nothing on screen to learn them from.
  // Mounted once and reading `leaderActiveRef` so toggling the mode never tears down and
  // re-attaches the MediaQueryList across a resize.
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 720px)");
    const onChange = (): void => {
      if (!leaderActiveRef.current || !narrow.matches) return;
      leaderOpenedDrawer.current = leaderOpenedDrawer.current || !drawerOpenRef.current;
      setDrawerOpen(true);
    };
    narrow.addEventListener("change", onChange);
    return () => narrow.removeEventListener("change", onChange);
  }, []);

  return (
    <div className={bridge ? "app hosted" : "app"} style={chrome}>
      {/* The narrow window's navigation: a backdrop, and the toggle that stays above it (and the
          drawer) so it can close what it opened. Both exist only below the breakpoint. */}
      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />}
      <button
        className={drawerOpen ? "drawer-toggle open" : "drawer-toggle"}
        title={drawerOpen ? "close navigation" : "open navigation"}
        aria-label="Navigation"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen((open) => !open)}
      >
        <MenuIcon title="Navigation" />
      </button>
      <Notifier
        onScreen={{
          source: terminalSource,
          whose: terminalWhose,
          terminalShown: framed && terminalShown,
          windows: ownWindows ?? [],
          orchestratorShown: view.name === "project" && view.page === "orchestrator",
        }}
        onOpen={openWindow}
      />
      <UpdateNotice
        status={appUpdate.status}
        visible={appUpdate.notice}
        onOpen={appUpdate.open}
        onDismiss={appUpdate.dismissNotice}
      />
      <Sidebar
        open={drawerOpen}
        changes={changes}
        workspaces={workspaces}
        chosen={chosen}
        onChooseWorkspace={choose}
        current={change ?? (selected ? ({ id: selected, source: selectedSource } as Change) : undefined)}
        terminalShown={framed && terminalShown}
        windows={terminals.windows}
        onHome={() => setView({ name: "home" })}
        onNew={() => setView({ name: "new" })}
        newBlocked={createBlocked}
        draft={draft}
        wizard={view.name === "new"}
        // The server's pages: which extensions exist here, and which have nothing to show, is not
        // the page's to know.
        pages={listedPages(pages, view.name === "ext-page" ? view.id : undefined)}
        onPage={(id) => {
          const page = pages.find((p) => p.id === id);
          if (page) setView({ name: "ext-page", id: page.id, extension: page.extension });
        }}
        extPage={view.name === "ext-page" ? view.id : undefined}
        onConfiguration={() => setView({ name: "configuration" })}
        configuration={view.name === "configuration"}
        onProjects={() => setView({ name: "projects" })}
        projects={view.name === "projects" || view.name === "project"}
        onFeedback={() => setView({ name: "feedback" })}
        feedback={view.name === "feedback"}
        onQuestions={() => setView({ name: "questions" })}
        questions={view.name === "questions"}
        onEvents={() => setView({ name: "events" })}
        events={view.name === "events"}
        openQuestions={openQuestions}
        onNewFeedback={() => {
          // The narrow window's drawer closes behind a modal, as it does for a page: its own
          // Escape would otherwise take the dialog's.
          setDrawerOpen(false);
          setNewFeedback(true);
        }}
        newFeedbackOpen={newFeedback}
        newFeedbackBlocked={pageAvailability.status._tag !== "available"}
        onSettings={() => setView({ name: "settings" })}
        settings={view.name === "settings"}
        update={appUpdate.status}
        onUpdate={appUpdate.open}
        hostReason={
          hostRestart.stale && hostRestart.status !== null
            ? hostMismatchTitle(hostRestart.status.stale)
            : undefined
        }
        onRestartHost={hostRestart.open}
        onOpenChange={(c) =>
          setView({
            name: "change",
            source: c.source ?? "",
            id: c.id,
            page: lastViewOf(changeKey(c.source ?? "", c.id)),
          })
        }
        onSelectWindow={(c, windowId) => {
          pickWindow(c.source ?? "", c.id, windowId);
          setView({ name: "change", source: c.source ?? "", id: c.id, page: "terminals" });
        }}
      />
      <PageLinks menuEnabled={contextMenu} />
      {/* The banner and the page share the space beside the column: the banner is a row above the
          content, not a third column of the app's row layout. */}
      <div className="app-body">
        <RemoteAvailabilityBanner
          source={viewedSource}
          name={viewedName}
          onSettings={() => setView({ name: "settings" })}
        />
        <main className={`content${framed ? " flush" : ""}`}>
          {view.name === "home" && (
            <Home
              changes={changes}
              error={error}
              stale={staleSources.length > 0}
              staleSources={staleSources}
              newBlocked={createBlocked}
              onOpen={(c) =>
                setView({
                  name: "change",
                  source: c.source ?? "",
                  id: c.id,
                  page: lastViewOf(changeKey(c.source ?? "", c.id)),
                })
              }
              onNew={() => setView({ name: "new" })}
            />
          )}
          {view.name === "ext-page" && (
            // A page belongs to the workspace that is selected; the source tells its own requests
            // which server to reach through the gateway, and the workspace prop names its id there.
            <WorkspaceSourceContext.Provider value={pageSource}>
              {/* The page belongs to this target and to this page: a same-id retarget remounts it
                rather than carrying the old target's React state (an expanded row, a half-filled
                dialog) onto the new one. A same-generation outage keeps the key, so the page
                keeps its loaded facts, and its transport's identity is what re-reads on recovery.
                The disabled fieldset is the read-only boundary: a blocked workspace disables the
                page's controls without unmounting it. Settings is not a PageHost, so its local
                editor is deliberately outside this boundary. */}
              <fieldset
                key={`${pageSource}\u0000${pageAvailability.generation}\u0000${pageWorkspace ?? ""}\u0000${view.extension}\u0000${view.id}`}
                className="widgets-fieldset"
                disabled={pageAvailability.status._tag !== "available"}
              >
                <PageHost info={view} workspace={pageWorkspace} />
              </fieldset>
            </WorkspaceSourceContext.Provider>
          )}
          {view.name === "configuration" && (
            <ConfigurationPage
              onGuard={onGuard}
              target={view.open}
              activeChanges={(everything ?? [])
                .filter((change) => !isFinished(change))
                .map((change) => ({
                  source: change.source ?? "",
                  id: change.id,
                  title: change.title ?? change.id,
                }))}
              // The change's Files tab: the review extension's tab.
              onOpenFiles={(change) =>
                setView({ name: "change", source: change.source, id: change.id, page: "review" })
              }
            />
          )}
          {view.name === "sandbox-file-browser" && <FileBrowserSandbox />}
          {view.name === "projects" && (
            <WorkspaceSourceContext.Provider value={pageSource}>
              <fieldset
                key={`${pageSource}\u0000${pageAvailability.generation}\u0000${pageWorkspace ?? ""}\u0000projects`}
                className="widgets-fieldset"
                disabled={pageAvailability.status._tag !== "available"}
              >
                <ProjectsPage
                  workspace={pageWorkspace}
                  workspaces={workspaces}
                  changes={everything ?? []}
                  windows={terminals.windows}
                  onOpen={openProject}
                  onOpenWindow={openWindow}
                />
              </fieldset>
            </WorkspaceSourceContext.Provider>
          )}
          {view.name === "project" && projectPlace === undefined && ready && (
            <div className="page">
              <p className="hint">There is no workspace called {view.workspace} here.</p>
            </div>
          )}
          {view.name === "project" && projectPlace !== undefined && terminalOwner !== null && (
            <SourceContext.Provider value={projectPlace.source}>
              <ProjectView
                // Its reads and what is typed belong to one project of one target, as a change's do.
                key={`${changeKey(projectPlace.source, terminalOwner)}@${projectGeneration}`}
                place={projectPlace}
                id={view.id}
                page={view.page}
                platform={platform}
                changes={changesOfProject(
                  everything ?? [],
                  { workspace: view.workspace, id: view.id },
                  workspaces,
                )}
                terminal={terminal}
                windows={ownWindows ?? []}
                windowsKnown={terminals.fresh[projectPlace.source] === true}
                windowError={terminals.errors[changeKey(projectPlace.source, terminalOwner)]}
                onSelectWindow={(windowId) => terminals.select(projectPlace.source, terminalOwner, windowId)}
                onMoveWindow={(from, to) => terminals.move(projectPlace.source, terminalOwner, from, to)}
                onRenameWindow={(windowId, title) =>
                  terminals.rename(projectPlace.source, terminalOwner, windowId, title)
                }
                onCloseWindow={(windowId) => terminals.close(projectPlace.source, terminalOwner, windowId)}
                onWindowsCreated={(windows) => terminals.adopt(projectPlace.source, terminalOwner, windows)}
                onTerminalShown={setTerminalShown}
                onOpenPage={(page) => setView({ ...view, page })}
                onOpenChange={({ source, id }) => {
                  void reload();
                  setView({ name: "change", source, id, page: lastViewOf(changeKey(source, id)) });
                }}
                onNewChange={(repositories) => newChangeIn(view.workspace, view.id, repositories)}
                onTitle={(title) => setProjectTitle({ of: projectShown, title })}
              />
            </SourceContext.Provider>
          )}
          {view.name === "feedback" && (
            <WorkspaceSourceContext.Provider value={pageSource}>
              <fieldset
                key={`${pageSource}\u0000${pageAvailability.generation}\u0000${pageWorkspace ?? ""}\u0000feedback`}
                className="widgets-fieldset"
                disabled={pageAvailability.status._tag !== "available"}
              >
                <FeedbackPage
                  workspace={pageWorkspace}
                  changes={pageChanges}
                  onOpenProject={(source, of, project) =>
                    openProject(workspaceHere({ source, workspace: of }), project, "orchestrator")
                  }
                  onOpenChange={(source, id) => {
                    void reload();
                    setView({ name: "change", source, id, page: "plan" });
                  }}
                />
              </fieldset>
            </WorkspaceSourceContext.Provider>
          )}
          {view.name === "questions" && (
            <WorkspaceSourceContext.Provider value={pageSource}>
              <fieldset
                key={`${pageSource}\u0000${pageAvailability.generation}\u0000${pageWorkspace ?? ""}\u0000questions`}
                className="widgets-fieldset"
                disabled={pageAvailability.status._tag !== "available"}
              >
                <QuestionsPage
                  workspace={pageWorkspace}
                  onOpenChange={(source, id) => setView({ name: "change", source, id, page: "plan" })}
                  windows={terminals.windows}
                  windowsKnown={terminals.fresh}
                  platform={platform}
                />
              </fieldset>
            </WorkspaceSourceContext.Provider>
          )}
          {view.name === "events" && (
            <WorkspaceSourceContext.Provider value={pageSource}>
              <EventLogPage
                key={`${pageSource}\u0000${pageAvailability.generation}\u0000${pageWorkspace ?? ""}\u0000events`}
                workspace={pageWorkspace}
                windows={terminals.windows}
                onOpen={(source, whose) =>
                  whose.role === "change"
                    ? setView({ name: "change", source, id: whose.change, page: "plan" })
                    : openProject(
                        workspaceHere({ source, workspace: whose.workspace }),
                        whose.project,
                        whose.role === "orchestrator" ? "orchestrator" : undefined,
                      )
                }
                onOpenWindow={openWindow}
                onNotificationSettings={() => setView({ name: "settings", section: "notifications" })}
              />
            </WorkspaceSourceContext.Provider>
          )}
          {view.name === "settings" && (
            <SettingsPage
              section={view.section}
              onGuard={onGuard}
              onSaved={() => {
                // A save may have toggled an extension's enablement, which the workspaces carry
                // and the sidebar's pages answer to — both are asked again — and it may have
                // changed the right-click menu, which this shell behaves by. The workspaces and
                // the sources are one read: a remote added or retargeted follows with it.
                reloadSources();
                reloadPages();
                reloadSettings();
              }}
            />
          )}
          {view.name === "new" && draft && (
            <Wizard
              workspaces={workspaces}
              workspace={workspace?.id}
              draft={draft}
              onChange={changeDraft}
              onCreated={(c, provision, source) => {
                // Only a created change takes the draft: a refused create keeps the form.
                setDraft(undefined);
                void reload();
                // A new change opens on its Plan: the wizard just wrote it, and anything an old
                // record of this id left in the page's memory is not this change's.
                forgetChange(changeKey(source, c.id));
                // The source it was created in: a remote workspace's change routes to its server
                // from here on, exactly as one read from its list does.
                setView({ name: "change", source, id: c.id, page: "plan", provision });
              }}
              onDiscard={discardDraft}
            />
          )}
          {view.name === "change" && (
            <SourceContext.Provider value={selectedSource}>
              <ChangeView
                // Keyed by the change: its state — the cached reads, the notes and plan being typed,
                // the widgets, the open terminal — belongs to one change. Reusing the instance across
                // a switch is what let the previous change's notes stay on screen after its read
                // came back, with nothing left to read them again (packages/ui-corvi/src/change-page/client/ChangeView.tsx).
                key={`${changeKey(selectedSource, view.id)}@${selectedGeneration}`}
                id={view.id}
                source={selectedSource}
                page={view.page}
                platform={platform}
                provision={view.provision}
                onOpenPage={(page) => setView({ ...view, page, provision: undefined })}
                onOpenConfigFile={(open) => setView({ name: "configuration", open })}
                onOpenProject={(of, project) =>
                  openProject(workspaceHere({ source: selectedSource, workspace: of }), project)
                }
                terminal={terminal}
                windows={terminals.windows[changeKey(selectedSource, view.id)] ?? []}
                // An answered list with no entry for this change means it has no windows; a source
                // that has not answered is not known. Source-level, so a change worked on elsewhere
                // reads as "none" until the next look corrects it.
                windowsKnown={terminals.fresh[selectedSource] === true}
                windowError={terminals.errors[changeKey(selectedSource, view.id)]}
                onWindowsCreated={(windows) => terminals.adopt(selectedSource, view.id, windows)}
                // The terminal is beside the open view, so choosing a window keeps the page; the
                // change page itself gives up a full-page view for it.
                onSelectWindow={(windowId) => terminals.select(selectedSource, view.id, windowId)}
                onMoveWindow={(from, to) => terminals.move(selectedSource, view.id, from, to)}
                onCloseWindow={(windowId) => terminals.close(selectedSource, view.id, windowId)}
                onRenameWindow={(windowId, title) =>
                  terminals.rename(selectedSource, view.id, windowId, title)
                }
                onChanged={reload}
                onTerminalShown={setTerminalShown}
                windowPick={windowPick}
              />
            </SourceContext.Provider>
          )}
        </main>
      </div>
      {leaving && (
        <UnsavedChangesDialog
          subject={leaving.subject}
          busy={leaveSaving}
          onSaveAndLeave={() => void saveAndLeave()}
          onDiscardAndLeave={discardAndLeave}
          onStay={stay}
        />
      )}
      {appUpdate.dialog && appUpdate.status && (
        <UpdateDialog
          status={appUpdate.status}
          busy={appUpdate.busy}
          checking={appUpdate.checking}
          error={appUpdate.error}
          canRestart={appUpdate.canRestart}
          onClose={appUpdate.close}
          onCheck={appUpdate.check}
          onStart={appUpdate.start}
          onInstallWorktree={appUpdate.installWorktree}
          onRestart={appUpdate.restart}
        />
      )}
      {newFeedback && (
        <WorkspaceSourceContext.Provider value={pageSource}>
          <NewFeedbackDialog
            workspace={pageWorkspace}
            changes={pageChanges}
            // The change on screen, when it belongs to the workspace the entry is written in.
            initialChange={view.name === "change" && selectedSource === pageSource ? view.id : undefined}
            onClose={() => setNewFeedback(false)}
          />
        </WorkspaceSourceContext.Provider>
      )}
      {hostRestart.dialog && hostRestart.status !== null && (
        <HostRestartDialog
          status={hostRestart.status}
          busy={hostRestart.busy}
          error={hostRestart.error}
          onClose={hostRestart.close}
          onRestart={hostRestart.restart}
        />
      )}
    </div>
  );
}

/**
 * Get the document ready before the first render: the theme and monospace face this device chose,
 * and the icon font, waited for a bounded time. The app's entry awaits it, then renders `CorviApp`.
 */
export async function preparePage(): Promise<void> {
  // The theme this device chose. `index.html`'s own script already set it ahead of the first
  // paint; this applies it again for what a small script trusts and this module validates, and puts
  // the sky's follow and the browser chrome on it.
  applyStoredTheme();
  // The monospace face this device chose, likewise before anything monospace is drawn.
  applyStoredMonoFont();
  // The interface size this device chose, where the window can be scaled.
  applyInterfaceSize();
  // The icon font, before the first render rather than when the first icon needs it. Chromium keeps
  // the boxes it drew for text laid out while the font was still loading (seen in the editor), and a
  // font that lands after the render makes CodeMirror re-measure, so the page shifts under the
  // reader. Locally it takes milliseconds; a slow remote link waits at most this long, then the
  // page renders and the font arrives late.
  await Promise.race([
    loadSymbolsFont(),
    new Promise<void>((resolve) => setTimeout(resolve, SYMBOLS_FONT_WAIT_MS)),
  ]);
}

const SYMBOLS_FONT_WAIT_MS = 1000;

/** The Corvi UI, whole: the session gate, the sources, leader mode and the app, with the terminal
 * the app composes into the change page (`terminalSlot.ts`). */
export function CorviApp({ terminal }: { readonly terminal: TerminalSlot }): JSX.Element {
  return (
    <TerminalSlotProvider value={terminal}>
      <SessionGate>
        <SourcesProvider>
          <LeaderProvider>
            <App />
          </LeaderProvider>
        </SourcesProvider>
      </SessionGate>
    </TerminalSlotProvider>
  );
}
