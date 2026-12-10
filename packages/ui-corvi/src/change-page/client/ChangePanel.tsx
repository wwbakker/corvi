/**
 * The change page's view panel: the strip of views down the page's right edge, the panel's width
 * (stored, and dragged like the sidebar's edge) and the handle that drags it. `ChangeView`
 * composes them around the terminal; which view is open is the page's URL, not state here.
 */
import {
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { getPref, setPref } from "../../app-root/prefs.ts";
import {
  DashboardIcon,
  MaximizeIcon,
  PageIcon,
  PlanIcon,
  RestoreIcon,
  ReviewIcon,
  WorkflowIcon,
} from "../../app-root/ui/icons.tsx";
import type { ChangeNavItem } from "./changeTabs.ts";

/** The panel's width, one for every view, remembered between visits like the sidebar's
 * (a cookie: see prefs.ts). */
const PANEL_WIDTH_KEY = "corvi:change-panel-width";

/** The narrowest panel a view is laid out for: the views' narrow layouts start here. */
export const PANEL_MIN = 320;

/** What the terminal keeps beside a panel dragged as wide as it goes. */
export const TERMINAL_MIN = 240;

const PANEL_DEFAULT = 560;

/** The stored width, or the default when there is none or it is not a width. Clamped to the room
 * the page has when it is drawn (`clampPanelWidth`), not here: the window may have shrunk since. */
const storedPanelWidth = (): number => {
  const stored = Number(getPref(PANEL_WIDTH_KEY));
  return Number.isFinite(stored) && stored >= PANEL_MIN ? stored : PANEL_DEFAULT;
};

/** A panel width that leaves the terminal its minimum in a body `available` pixels wide, and is
 * never narrower than the panel's own minimum. Pure, so the rule is a unit test's. */
export const clampPanelWidth = (width: number, available: number): number =>
  Math.max(PANEL_MIN, Math.min(width, available - TERMINAL_MIN));

/** Whether a body `available` pixels wide (the strip already taken off) is too narrow for the
 * narrowest panel and the terminal's minimum side by side: then every view takes the page. */
export const tooNarrowToSplit = (available: number): boolean => available < PANEL_MIN + TERMINAL_MIN;

/** The room the terminal and the panel share in `body`: its width less the strip's. */
const roomIn = (body: HTMLElement): { right: number; width: number } => {
  const box = body.getBoundingClientRect();
  const strip = body.querySelector<HTMLElement>(".tool-strip")?.offsetWidth ?? 0;
  return { right: box.right - strip, width: box.width - strip };
};

/** The panel's width, the drag that changes it, and whether the page is too narrow to split.
 * `body` is the row the terminal and the panel share: the panel's right edge is fixed against the
 * strip, so the width is that edge minus the pointer. The body is measured as it resizes (the
 * window, the sidebar beside it), not the viewport: the sidebar takes its share of the window.
 * The width is stored when the drag ends, not on every move, and the move is applied once a
 * frame. */
export const usePanelWidth = (
  body: RefObject<HTMLElement | null>,
): {
  readonly width: number;
  readonly narrow: boolean;
  readonly startResize: (event: ReactMouseEvent) => void;
} => {
  const [width, setWidth] = useState(storedPanelWidth);
  const [narrow, setNarrow] = useState(false);
  const dragging = useRef(false);
  const latest = useRef(width);
  latest.current = width;

  // Measured before the first paint, so a narrow page never shows a split frame first.
  useLayoutEffect(() => {
    const element = body.current;
    if (element === null) return;
    const measure = (): void => setNarrow(tooNarrowToSplit(roomIn(element).width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [body]);

  useEffect(() => {
    let frame = 0;
    let pointer = 0;
    /** The width at the pointer, applied (and returned) now. */
    const apply = (): number | null => {
      if (body.current === null) return null;
      const room = roomIn(body.current);
      const next = clampPanelWidth(room.right - pointer, room.width);
      setWidth(next);
      return next;
    };
    const stop = (): void => {
      if (!dragging.current) return;
      dragging.current = false;
      // A move still waiting for its frame is the drag's last: it is where the edge was let go.
      const flushed = frame !== 0 ? apply() : null;
      cancelAnimationFrame(frame);
      frame = 0;
      document.body.classList.remove("resizing");
      setPref(PANEL_WIDTH_KEY, String(Math.round(flushed ?? latest.current)));
    };
    // Listened for on the window, so the pointer may leave the handle — which it always does,
    // since the edge being dragged moves out from under it.
    const move = (event: MouseEvent): void => {
      if (!dragging.current) return;
      event.preventDefault(); // otherwise the drag selects the text it passes over
      pointer = event.clientX;
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        apply();
      });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
    // A release the window never hears (the pointer let go over another window) ends the drag too.
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
      // Leaving mid-drag must not leave the whole app with a resize cursor and no text selection.
      stop();
    };
  }, [body]);

  const startResize = useCallback((event: ReactMouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging.current = true;
    document.body.classList.add("resizing");
  }, []);
  return { width, narrow, startResize };
};

/** The edge between the terminal and the panel: the whole edge is the handle. */
export function PanelResizeHandle({ onStart }: { onStart: (event: ReactMouseEvent) => void }): JSX.Element {
  return (
    <div
      className="change-panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel"
      title="drag to resize"
      onMouseDown={onStart}
    />
  );
}

/** The panel's header: the open view's name, the button that gives it the whole page (or the split
 * back), and the one that hides it (the strip's button does the same). A button whose handler is
 * left out would do nothing here, and is not drawn. */
export function PanelHeader({
  title,
  maximized,
  maximizeRef,
  onToggleMaximized,
  onHide,
}: {
  title: string;
  maximized: boolean;
  /** The maximize button, while there is one: the leader mode's key sits on it. */
  maximizeRef: RefObject<HTMLButtonElement | null>;
  onToggleMaximized?: () => void;
  onHide?: () => void;
}): JSX.Element {
  const resize = maximized ? "Restore" : "Maximize";
  return (
    <div className="change-panel-header">
      <h2 className="change-panel-title">{title}</h2>
      {onToggleMaximized && (
        <button
          ref={maximizeRef}
          type="button"
          className="change-panel-button"
          aria-label={`${resize} ${title}`}
          title={resize}
          onClick={onToggleMaximized}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </button>
      )}
      {onHide && (
        <button
          type="button"
          className="change-panel-button"
          aria-label={`Hide ${title}`}
          title="Hide"
          onClick={onHide}
        >
          ×
        </button>
      )}
    </div>
  );
}

const iconOf = (item: ChangeNavItem): ReactNode =>
  item.id === "plan" ? (
    <PlanIcon title={item.title} />
  ) : item.id === "dashboard" ? (
    <DashboardIcon title={item.title} />
  ) : item.id === "review" ? (
    <ReviewIcon title={item.title} />
  ) : item.id === "workflow" ? (
    <WorkflowIcon title={item.title} />
  ) : (
    <PageIcon title={item.title} />
  );

/** The change's views down the page's right edge, each its icon over its name written downwards.
 * A click opens the view; a click on the open one hides it again (`toggledPage`). */
export function ToolStrip({
  nav,
  activeId,
  onToggle,
  buttonRef,
}: {
  nav: readonly ChangeNavItem[];
  /** The open view's id, or none. */
  activeId: string | null;
  onToggle: (id: string) => void;
  /** Each button as it mounts (and `null` as it goes): the leader mode's keys sit on them. */
  buttonRef: (id: string, element: HTMLButtonElement | null) => void;
}): JSX.Element {
  return (
    <nav className="tool-strip" aria-label="Change views">
      {nav.map((item) => {
        const open = activeId === item.id;
        return (
          <button
            key={item.id}
            ref={(element) => buttonRef(item.id, element)}
            type="button"
            className={open ? "tool-tab current" : "tool-tab"}
            title={item.title}
            aria-label={item.title}
            aria-pressed={open}
            onClick={() => onToggle(item.id)}
          >
            <span className="ic" aria-hidden="true">
              {iconOf(item)}
            </span>
            <span className="tool-tab-label" aria-hidden="true">
              {item.title}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
