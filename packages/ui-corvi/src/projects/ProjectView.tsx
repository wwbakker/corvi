/** One project's page, laid out as a change's: its terminal windows' row above its terminal, and one
 * of its views — the overview, its files, its schedules, its orchestrator — in the panel beside it or over
 * it. Browser tabs, scripts, prompts and subagents are a change's. */
import { type CSSProperties, type JSX, useEffect, useRef, useState } from "react";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import type { ProjectRef } from "@corvi/contracts/projects";
import type { Platform } from "@corvi/terminals/model";

import type { Change } from "../app-root/api.ts";
import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import type { Page } from "../app-root/Sidebar.tsx";
import { changeKey, useSourceAvailability, useSourceClient } from "../app-root/sources/sources.ts";
import { StaleMarker } from "../app-root/sources/RemoteAvailability.tsx";
import { terminalPage } from "../app-root/terminalPage.ts";
import { useTerminalSlot } from "../app-root/terminalSlotContext.ts";
import { ResizeHandle } from "../app-root/ui/ResizeEdge.tsx";
import { PanelHeader, ToolStrip } from "../change-page/client/ChangePanel.tsx";
import { useChromeHeight, windowListTarget } from "../change-page/client/pageFrame.ts";
import { useTerminalKeyboard } from "../change-page/client/useTerminalKeyboard.ts";
import { useViewPanel } from "../change-page/client/useViewPanel.ts";
import type { TerminalWindow } from "../domain/terminal.ts";
import { NewTerminalDialog, type NewTerminalOpener } from "../terminals/client/NewTerminalDialog.tsx";
import { SelectTerminalDialog } from "../terminals/client/SelectTerminalDialog.tsx";
import { WindowTabs } from "../terminals/client/WindowTabs.tsx";
import { PROJECT_HOME, PROJECT_NAV, type ProjectPlace, resolveProjectPage, windowsKeyOf } from "./model.ts";
import { ProjectFiles } from "./ProjectFiles.tsx";
import { ProjectOrchestrator } from "./ProjectOrchestrator.tsx";
import { ProjectOverview } from "./ProjectOverview.tsx";
import { ProjectSchedules } from "./ProjectSchedules.tsx";
import { useProject } from "./useProject.ts";

export function ProjectView({
  place,
  id,
  page,
  platform,
  changes,
  terminal,
  windows,
  windowsKnown,
  windowError,
  onSelectWindow,
  onMoveWindow,
  onRenameWindow,
  onCloseWindow,
  onWindowsCreated,
  onTerminalShown,
  onOpenPage,
  onOpenChange,
  onNewChange,
  onTitle,
}: {
  readonly place: ProjectPlace;
  readonly id: string;
  /** Which view is open beside the terminal, or `terminals` for none. */
  readonly page: Page;
  readonly platform: Platform;
  /** The project's changes, finished ones included. */
  readonly changes: readonly Change[];
  /** The project's terminal session, owned by the app as a change's is. */
  readonly terminal: {
    readonly url: string | null;
    readonly error: string | null;
    readonly unavailable?: RemoteAvailabilityReasonDto | null;
  };
  readonly windows: TerminalWindow[];
  /** Whether the window list has been read: an unread list is not an empty one. */
  readonly windowsKnown: boolean;
  readonly windowError?: string;
  readonly onSelectWindow: (windowId: string) => void;
  readonly onMoveWindow: (from: number, to: number) => void;
  readonly onRenameWindow: (windowId: string, title: string) => void;
  readonly onCloseWindow: (windowId: string) => void;
  readonly onWindowsCreated: (windows: readonly TerminalWindow[]) => Promise<void>;
  /** Whether the terminal is on screen, each time that changes. */
  readonly onTerminalShown: (shown: boolean) => void;
  readonly onOpenPage: (page: Page) => void;
  readonly onOpenChange: (change: { readonly source: string; readonly id: string }) => void;
  /** Start an idea in the project, on its repositories. */
  readonly onNewChange: (repositories: readonly string[]) => void;
  /** The project's title once it is read: what the window is called. */
  readonly onTitle: (title: string) => void;
}): JSX.Element {
  const { source, workspace } = place;
  const client = useSourceClient(source);
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const { project, error, update } = useProject({ client, source, workspace, id, wanted: !blocked });
  const { Pane: TerminalPane } = useTerminalSlot();
  const of: ProjectRef = { workspace, project: id };
  const title = project?.title ?? id;
  useEffect(() => onTitle(title), [title]);

  const hasWindows = windows.length > 0;
  const nothingOpen = windowsKnown && !hasWindows;
  const archived = project?.archived === true;
  const bodyRef = useRef<HTMLDivElement>(null);
  const panel = useViewPanel({
    memoryKey: changeKey(source, windowsKeyOf(place, id)),
    page,
    nav: PROJECT_NAV,
    resolve: resolveProjectPage,
    home: PROJECT_HOME,
    known: true,
    nothingOpen,
    body: bodyRef,
    onOpenPage,
  });
  const { nav, activeId, activeTitle, layout } = panel;
  const mainShows = layout !== "full";
  useEffect(() => {
    onTerminalShown(mainShows && hasWindows);
  }, [mainShows, hasWindows, onTerminalShown]);
  const { focusRequest, giveTerminalKeyboard } = useTerminalKeyboard(mainShows && hasWindows);

  const [newTerminal, setNewTerminal] = useState<NewTerminalOpener | null>(null);
  const [selecting, setSelecting] = useState(false);
  const selectWindow = (windowId: string): void => {
    onSelectWindow(windowId);
    panel.showMain();
  };

  const chromeRef = useRef<HTMLDivElement>(null);
  useChromeHeight(chromeRef);
  const viewButtons = useRef(new Map<string, HTMLButtonElement>());
  const tabRowRef = useRef<HTMLDivElement>(null);
  const newWindowRef = useRef<HTMLButtonElement>(null);
  const maximizeRef = useRef<HTMLButtonElement>(null);
  // The change page's keys for what the two pages share; a view's own controls take the letters after.
  useLeaderGroup("view", "asdg", () => [
    {
      kind: "selector",
      align: "start",
      items: () =>
        nav.map((item) => ({ element: viewButtons.current.get(item.id) ?? null, align: "start" as const })),
    },
    {
      kind: "target",
      element: newWindowRef.current,
      align: "above",
      run: () => setNewTerminal("keyboard"),
    },
    {
      kind: "target",
      element: windowListTarget(tabRowRef.current),
      align: "above",
      run: () => setSelecting(true),
    },
    { kind: "target", element: maximizeRef.current },
  ]);

  const activeWindow = windows.find((window) => window.active);
  return (
    <div className="page change-page project-page">
      <div className="page-chrome change-chrome" ref={chromeRef}>
        <header className="change-bar">
          <div className="change-title">
            <h1 className="change-name" title={title}>
              {title}
            </h1>
          </div>
          {blocked && <StaleMarker>unavailable</StaleMarker>}
          {archived && <span className="badge">archived</span>}
        </header>
        <div className="change-tabs" ref={tabRowRef}>
          <WindowTabs
            leaderNewRef={newWindowRef}
            terminals={mainShows}
            windows={windows}
            disabled={blocked || archived}
            onSelectWindow={selectWindow}
            onNewWindow={setNewTerminal}
            onMoveWindow={onMoveWindow}
            onRenameWindow={onRenameWindow}
            onCloseWindow={onCloseWindow}
          />
        </div>
      </div>
      {(error ?? windowError) && <div className="error-banner">{error ?? windowError}</div>}
      <div
        className={`change-body${layout === "none" ? "" : ` panel-${layout}`}`}
        ref={bodyRef}
        style={{ "--panel-width": `${panel.edge.width}px` } as CSSProperties}
      >
        <div className="change-main" hidden={!mainShows}>
          {hasWindows && (
            <div className="terminal-host">
              <TerminalPane
                owner={{
                  role: "project",
                  workspace,
                  project: id,
                  attach: async (upload) =>
                    (await client.terminals.attach(of, upload.name, upload.blob)).path,
                }}
                url={terminal.url}
                sessionId={activeWindow?.activePane ?? activeWindow?.id ?? null}
                error={terminal.error}
                unavailable={terminal.unavailable}
                visible={mainShows}
                focusRequest={focusRequest}
                platform={platform}
                page={terminalPage}
              />
            </div>
          )}
        </div>
        {layout === "split" && <ResizeHandle edge={panel.edge} label="Resize the panel" />}
        {layout !== "none" && (
          <section className="change-panel" key={activeId} aria-label={activeTitle}>
            {panel.headed && (
              <PanelHeader
                title={activeTitle}
                maximized={panel.maximized}
                maximizeRef={maximizeRef}
                onToggleMaximized={panel.toggleMaximized}
                onHide={panel.hide}
              />
            )}
            <div className="view-slot">
              {project === undefined ? (
                error === null && <p className="hint">loading…</p>
              ) : activeId === "files" ? (
                <ProjectFiles project={project} />
              ) : activeId === "schedules" ? (
                <ProjectSchedules
                  project={project}
                  blocked={blocked}
                  openWindows={new Set(windows.map((window) => window.id))}
                  onOpenWindow={selectWindow}
                  onOpenChange={(change) => onOpenChange({ source, id: change })}
                />
              ) : activeId === "orchestrator" ? (
                <ProjectOrchestrator
                  workspace={workspace}
                  project={id}
                  archived={archived}
                  blocked={blocked}
                  onOpenWindow={selectWindow}
                  onOpenChange={(change) => onOpenChange({ source, id: change })}
                />
              ) : (
                <ProjectOverview
                  project={project}
                  generation={availability.generation}
                  blocked={blocked}
                  changes={changes}
                  onUpdate={update}
                  onNewChange={() => onNewChange(project.repositories)}
                  onOpenChange={(change) => onOpenChange({ source, id: change.id })}
                />
              )}
            </div>
          </section>
        )}
        <ToolStrip
          label="Project views"
          nav={nav}
          activeId={layout === "none" ? null : activeId}
          onToggle={panel.toggleView}
          buttonRef={(view, element) => {
            if (element === null) viewButtons.current.delete(view);
            else viewButtons.current.set(view, element);
          }}
        />
      </div>
      <NewTerminalDialog
        open={newTerminal !== null}
        opener={newTerminal ?? "pointer"}
        of={of}
        client={client}
        windows={windows}
        currentDirectory={activeWindow?.cwd}
        onClose={() => setNewTerminal(null)}
        onCreated={async (created) => {
          await onWindowsCreated(created);
          panel.showMain();
          giveTerminalKeyboard();
        }}
      />
      <SelectTerminalDialog
        open={selecting}
        windows={windows}
        onPick={selectWindow}
        onClose={() => setSelecting(false)}
      />
    </div>
  );
}
