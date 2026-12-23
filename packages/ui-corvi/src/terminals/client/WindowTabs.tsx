import { runnerBadge } from "../runner.ts";
import {
  type JSX,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { PointerMenu } from "../../app-root/ui/PointerMenu.tsx";
import {
  browserTabLabel,
  BROWSER_TITLE_MAX,
  type BrowserPlacementDto,
  type BrowserTabDto,
} from "@corvi/contracts/browser";
import { placementsChange, placementsOf, tabRow, type RowTab } from "../../browser/model.ts";
import { AgentIcon, GlobeIcon, PlusIcon, TerminalIcon } from "../../app-root/ui/icons.tsx";
import { WINDOW_TITLE_MAX, type TerminalWindow } from "../../domain/terminal.ts";
import type { NewTerminalOpener } from "./NewTerminalDialog.tsx";

/** What a tab's menu and the rename dialog act on: a terminal window, or a browser tab. Each keeps
 * its own name; the dialog starts from it (empty when there is none) and offers the label. */
type Named =
  | { readonly kind: "window"; readonly id: string; readonly title: string; readonly label: string }
  | { readonly kind: "browser"; readonly id: string; readonly title: string; readonly label: string };

const namedWindow = (w: TerminalWindow): Named => ({
  kind: "window",
  id: w.id,
  title: w.title ?? "",
  label: w.label,
});
const namedBrowserTab = (tab: BrowserTabDto): Named => ({
  kind: "browser",
  id: tab.id,
  title: tab.title ?? "",
  label: browserTabLabel(tab),
});

/** The icon's colour class: green while working, the warning colour while the agent is blocked
 * on your input, quiet otherwise (done, or at a prompt). */
const windowStateClass = (w: Pick<TerminalWindow, "state" | "attention" | "attentionReason">): string =>
  w.state === "ok" ? "state-ok" : w.attention && w.attentionReason === "input" ? "state-warn" : "state-idle";

/** A tab's marks while a drag is on: faded when it is the one carried, outlined when the carried
 * one would land on it. By the tab's place in the whole row. */
const dragClasses = (
  drag: { readonly from: number; readonly over: number | null } | null,
  index: number,
): string[] => {
  if (drag === null) return [];
  if (drag.from === index) return ["dragging"];
  return drag.over === index ? ["drop-target"] : [];
};

/** What a drop asks for: the tab at `from` takes the place of the one at `to`, in the whole row.
 * A window that moved among the windows is a window move (by the windows' own positions); the browser
 * tabs are placed again by the row as it now stands, so each lands exactly where it was dropped, and
 * a window dropped between two browser tabs splits them. Either is absent when it changes nothing. */
const dropOf = (
  row: readonly RowTab<TerminalWindow>[],
  tabs: readonly BrowserTabDto[],
  from: number,
  to: number,
): {
  readonly window?: { readonly from: number; readonly to: number };
  readonly placements?: readonly BrowserPlacementDto[];
} => {
  const next = [...row];
  const [carried] = next.splice(from, 1);
  if (carried === undefined) return {};
  next.splice(to, 0, carried);
  const windowsBefore = row.flatMap((item) => (item.kind === "window" ? [item.window] : []));
  const windowsAfter = next.flatMap((item) => (item.kind === "window" ? [item.window] : []));
  // The registry moves a window by position: the carried one takes the place of the window that is
  // now at its new position among the windows, named by that window's own index.
  const newPosition = carried.kind === "window" ? windowsAfter.indexOf(carried.window) : -1;
  const displaced = windowsBefore[newPosition];
  const windowMove =
    carried.kind === "window" && displaced !== undefined && displaced !== carried.window
      ? { from: carried.window.index, to: displaced.index }
      : undefined;
  const placements = placementsOf(next);
  return {
    ...(windowMove === undefined ? {} : { window: windowMove }),
    ...(placementsChange(tabs, placements) ? { placements } : {}),
  };
};

/** The change's terminal windows as tabs, under the change's views: the same icon in the same
 * colour as the column's window rows, the same name, and "+" to open another. They share the
 * row with the views because a window is one click from any of them. "+" comes first in the group
 * — beside the separator that says these are windows — because a window you open arrives at the
 * row's start too, so the control and what it creates are in the same place. */
export function WindowTabs({
  terminals,
  windows,
  browserTabs = [],
  shownBrowserTab,
  disabled,
  onSelectWindow,
  onNewWindow,
  onMoveWindow,
  onRenameWindow,
  onCloseWindow,
  onSelectBrowserTab,
  onPlaceBrowserTabs,
  onRenameBrowserTab,
  onCloseBrowserTab,
  leaderNewRef,
}: {
  /** Whether the terminal is the surface on screen: only then is a window tab the current one.
   * While a view shows, the view's tab is what says where you are. */
  terminals: boolean;
  /** This change's terminal windows: what the terminal page's tabs are. */
  windows: TerminalWindow[];
  /** This change's browser tabs, each after the window it follows, shown in the terminal's place. */
  browserTabs?: readonly BrowserTabDto[];
  /** The browser tab on screen, by id; undefined while the terminal (or a full-page view) is. */
  shownBrowserTab?: string;
  /** The change's workspace is unavailable: the cached tabs stay readable and named, but selecting
   * or creating one would reach the remote, so they are disabled (the gate would refuse anyway). */
  disabled?: boolean;
  /** Switching the session to one of its windows, by the window's id: the row reorders and
   * shrinks under the tabs, so a tab's position is not the window it names. */
  onSelectWindow: (windowId: string) => void;
  /** Another window beside the current one, and how it was asked for: the tab you clicked, or the
   * leader key, which the dialog answers with its own key hints. */
  onNewWindow: (opener: NewTerminalOpener) => void;
  /** A dragged tab landed: the window at `from` takes the place of the one at `to`. */
  onMoveWindow: (from: number, to: number) => void;
  /** Name a window from its tab's menu, or clear the name (blank) back to the default. */
  onRenameWindow: (windowId: string, title: string) => void;
  /** Close a window, and what runs in it, from its tab's menu. */
  onCloseWindow: (windowId: string) => void;
  /** Show a browser tab in the terminal's place. */
  onSelectBrowserTab?: (tabId: string) => void;
  /** A drop moved browser tabs among the windows: the tabs in their new order and places. */
  onPlaceBrowserTabs?: (order: readonly BrowserPlacementDto[]) => void;
  /** Name a browser tab, or clear the name (blank) back to its page's title. */
  onRenameBrowserTab?: (tabId: string, title: string) => void;
  onCloseBrowserTab?: (tabId: string) => void;
  /** The new-terminal tab, where the leader's keycap for it sits (app-root/keyboard/leader.tsx). */
  leaderNewRef?: RefObject<HTMLButtonElement | null>;
}): JSX.Element {
  // The row as it shows: windows and browser tabs mixed, each browser tab after its window.
  const row = tabRow(windows, browserTabs);
  // Which tab a drag is carrying, and which one it is over, by place in the row: "new" is not a
  // tab and takes no part in either. A window and a browser tab drag past each other.
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  // The tab's own menu: where it was opened, and for which window or browser tab. The "new" tab is
  // neither, so it never gets one.
  const [menu, setMenu] = useState<{ x: number; y: number; target: Named } | null>(null);
  // What is being renamed, and the name as it is typed. Null closes the dialog.
  const [renaming, setRenaming] = useState<Named | null>(null);
  const [draft, setDraft] = useState("");
  const renameDialog = useRef<HTMLDialogElement>(null);
  // The window Close asked about, by id: still running something when Close was picked. It is read
  // from the live list, so the dialog goes when the window does.
  const [closingId, setClosingId] = useState<string | null>(null);
  const closing = closingId === null ? undefined : windows.find((w) => w.id === closingId);
  const closeDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = renameDialog.current;
    if (!dialog) return;
    if (renaming !== null && !dialog.open) dialog.showModal();
    if (renaming === null && dialog.open) dialog.close();
  }, [renaming]);

  useEffect(() => {
    const dialog = closeDialog.current;
    if (!dialog) return;
    if (closing !== undefined && !dialog.open) dialog.showModal();
    if (closing === undefined && dialog.open) dialog.close();
  }, [closing]);

  /** Close a window from its menu. One that still runs something asks first, since closing ends
   * it; one at a prompt has nothing to lose and closes at once. Read at the moment Close is
   * picked: a command that finished while the menu was open does not ask. */
  const requestClose = (windowId: string): void => {
    if (windows.find((w) => w.id === windowId)?.busy === true) setClosingId(windowId);
    else onCloseWindow(windowId);
  };

  // Anywhere else dismisses the menu. The menu stops its own pointerdown, so a click on an item
  // runs before this sees it. Escape is taken in the capture phase: focus is still in the terminal
  // when the tab was right-clicked, and xterm's own key handler would consume Escape first, send
  // the shell a ^[ and stop it from ever reaching this listener.
  useEffect(() => {
    if (!menu) return;
    const close = (): void => setMenu(null);
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", escape, true);
    };
  }, [menu]);

  const openMenu = (e: ReactMouseEvent, target: Named): void => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, target });
  };

  const startRename = (target: Named): void => {
    setMenu(null);
    setDraft(target.title);
    setRenaming(target);
  };

  // The form submits on OK and on Enter; `method="dialog"` closes it, and the close is where the
  // commit happens. Escape and Cancel reach the same close without committing.
  const commitOnClose = useRef(false);
  const commitRename = (): void => {
    commitOnClose.current = true;
  };
  const closeRename = (): void => {
    const target = renaming;
    const commit = commitOnClose.current;
    commitOnClose.current = false;
    setRenaming(null);
    if (commit && target !== null) {
      if (target.kind === "window") onRenameWindow(target.id, draft);
      else onRenameBrowserTab?.(target.id, draft);
    }
  };

  const startDrag = (e: ReactMouseEvent<HTMLButtonElement>, from: number): void => {
    // The drag needs the mousedown that keeps the keyboard in the terminal after a plain click,
    // so it is tracked by hand: mousedown, the window's mouse moves, mouseup. HTML5 drag events
    // would not start at all once the default is prevented.
    e.preventDefault();
    if (e.button !== 0) return;
    const strip = e.currentTarget.closest(".window-tabs");
    if (!strip) return;
    const under = (x: number, y: number): number | null => {
      for (const tab of strip.querySelectorAll<HTMLElement>("[data-row-index]")) {
        const box = tab.getBoundingClientRect();
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
          return Number(tab.getAttribute("data-row-index"));
        }
      }
      return null;
    };
    const startedAt = e.clientX;
    const startedAtY = e.clientY;
    let dragging = false;
    const move = (ev: MouseEvent): void => {
      // A few pixels of travel in any direction: a click that wobbles is still a click, and a
      // near-vertical drag down to a wrapped second row is a drag, not a wobble.
      if (!dragging && Math.abs(ev.clientX - startedAt) < 4 && Math.abs(ev.clientY - startedAtY) < 4) return;
      dragging = true;
      setDrag({ from, over: under(ev.clientX, ev.clientY) });
    };
    const up = (ev: MouseEvent): void => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setDrag(null);
      const to = dragging ? under(ev.clientX, ev.clientY) : null;
      if (to === null || to === from) return;
      const drop = dropOf(row, browserTabs, from, to);
      if (drop.window !== undefined) onMoveWindow(drop.window.from, drop.window.to);
      if (drop.placements !== undefined) onPlaceBrowserTabs?.(drop.placements);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <nav className="window-tabs">
      {/* The window you open lands at this end of the row, so the control that opens it does too.
          A change with no window still has this control: it is the way the first one is opened, and
          the dialog it opens is what creates a window — never arriving at the page. */}
      <button
        ref={leaderNewRef}
        className="window-tab new"
        disabled={disabled}
        aria-label="new terminal"
        title="new terminal"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onNewWindow("pointer")}
      >
        <PlusIcon title="new terminal" />
      </button>
      {/* The windows and the browser tabs — web pages kept with the change — in one row, each browser
          tab where it was dragged. A browser tab shows in the terminal's place, so picking one is the
          same gesture as picking a window. */}
      {/* Keyed by place, as the window tabs always were: the row's last button stays the last
          element when windows reorder, so the leader's key for the list stays on the row's end. */}
      {row.map((item, at) => {
        if (item.kind === "window") {
          const w = item.window;
          const classes = ["window-tab"];
          if (w.active && terminals) classes.push("current");
          if (w.unreachable === true) classes.push("unreachable");
          const badge = runnerBadge(w);
          classes.push(...dragClasses(drag, at));
          return (
            <button
              key={at}
              data-row-index={at}
              data-window-index={w.index}
              data-window-id={w.id}
              disabled={disabled}
              className={classes.join(" ")}
              title={
                w.unreachable === true
                  ? `${w.detail}\nIts machine cannot be reached: what it holds is unknown, not gone.`
                  : w.detail
              }
              // Focus is what a mousedown moves, and a terminal you cannot type in after clicking
              // a tab is useless; the drag rides the same mousedown (see startDrag).
              onMouseDown={(e) => startDrag(e, at)}
              onClick={() => onSelectWindow(w.id)}
              onContextMenu={(e) => openMenu(e, namedWindow(w))}
            >
              <span className={windowStateClass(w)}>
                {w.icon === "agent" ? <AgentIcon title={w.label} /> : <TerminalIcon title={w.label} />}
              </span>
              <span className="label">{w.label}</span>
              {badge !== undefined && (
                <span className="runner" title={`runs on ${badge}`}>
                  {badge}
                </span>
              )}
              {/* Not for the window you are looking at: you see its output already. */}
              {w.activity && !(w.active && terminals) && <span className="bell" title="new output" />}
            </button>
          );
        }
        const tab = item.tab;
        const label = browserTabLabel(tab);
        const classes = ["window-tab", "browser-tab"];
        if (shownBrowserTab === tab.id) classes.push("current");
        classes.push(...dragClasses(drag, at));
        return (
          <button
            key={at}
            data-row-index={at}
            data-browser-id={tab.id}
            disabled={disabled}
            className={classes.join(" ")}
            // The whole title: the row cuts a long one short.
            title={label === tab.url ? tab.url : `${label}\n${tab.url}`}
            onMouseDown={(e) => startDrag(e, at)}
            onClick={() => onSelectBrowserTab?.(tab.id)}
            onContextMenu={(e) => openMenu(e, namedBrowserTab(tab))}
          >
            <span className="state-idle">
              <GlobeIcon title="web page" />
            </span>
            <span className="label">{label}</span>
          </button>
        );
      })}
      {menu && (
        <PointerMenu x={menu.x} y={menu.y}>
          <button role="menuitem" onClick={() => startRename(menu.target)}>
            Rename
          </button>
          <button
            role="menuitem"
            onClick={() => {
              const { kind, id } = menu.target;
              setMenu(null);
              if (kind === "browser") onCloseBrowserTab?.(id);
              else requestClose(id);
            }}
          >
            Close
          </button>
        </PointerMenu>
      )}
      {/* The name a window is given belongs to the window, not to the shell in it, so the field
          starts from the user's name (empty when there is none) rather than the composed label. */}
      <dialog ref={renameDialog} className="window-rename" onClose={closeRename}>
        <form method="dialog" onSubmit={commitRename}>
          <h3>{renaming?.kind === "browser" ? "Rename tab" : "Rename window"}</h3>
          <label>
            Name
            <input
              value={draft}
              maxLength={renaming?.kind === "browser" ? BROWSER_TITLE_MAX : WINDOW_TITLE_MAX}
              placeholder={renaming?.label ?? ""}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <p className="hint">
            {renaming?.kind === "browser"
              ? "Leave empty to use the page's own title."
              : "Leave empty to use the default name."}
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={() => setRenaming(null)}>
              Cancel
            </button>
            <button type="submit" className="primary">
              OK
            </button>
          </div>
        </form>
      </dialog>
      {/* Close on a window that is still running something, and that closing ends it. Escape and
          Cancel keep the window. */}
      <dialog ref={closeDialog} className="window-close" onClose={() => setClosingId(null)}>
        <h3>Close {closing?.label}?</h3>
        {/* The detail is the focused pane's, so it names what runs only when there is one pane: in a
            split window the busy pane may be one that is not focused. */}
        <p className="hint">
          {closing !== undefined && closing.panes.length > 1
            ? "Something is still running in one of its panes. Closing ends it, and every pane of the window."
            : `Something is still running in it: ${closing?.detail ?? ""}. Closing ends it.`}
        </p>
        <div className="dialog-actions">
          <button type="button" onClick={() => setClosingId(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (closing !== undefined) onCloseWindow(closing.id);
              setClosingId(null);
            }}
          >
            Close
          </button>
        </div>
      </dialog>
    </nav>
  );
}
