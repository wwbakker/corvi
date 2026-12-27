/**
 * The view panel of a change's page and of a project's: the strip of views down the page's right edge, the panel's width
 * (stored, and dragged like the sidebar's edge) and the handle that drags it. `ChangeView`
 * and `ProjectView` compose them around the terminal; which view is open is the page's URL, not state here.
 */
import { type JSX, type ReactNode, type RefObject, useLayoutEffect, useState } from "react";
import { useResizeEdge, type ResizeEdge } from "../../app-root/ui/ResizeEdge.tsx";
import {
  AgentIcon,
  DashboardIcon,
  MaximizeIcon,
  PageIcon,
  PlanIcon,
  RestoreIcon,
  ReviewIcon,
  ScheduleIcon,
  WorkflowIcon,
} from "../../app-root/ui/icons.tsx";
import type { ViewNavItem } from "./changeTabs.ts";

/** The panel's width, one for every view, remembered between visits like the sidebar's
 * (a cookie: see prefs.ts). */
const PANEL_WIDTH_KEY = "corvi:change-panel-width";

/** The narrowest panel a view is laid out for: the views' narrow layouts start here. */
export const PANEL_MIN = 320;

/** What the terminal keeps beside a panel dragged as wide as it goes. */
export const TERMINAL_MIN = 240;

const PANEL_DEFAULT = 560;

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

/** The panel's edge, its width with it, and whether the page is too narrow to split. `body` is the
 * row the terminal and the panel share: the panel's right edge is fixed against the strip. The body
 * is measured as it resizes (the window, the sidebar beside it), not the viewport: the sidebar takes
 * its share of the window. */
export const usePanelWidth = (
  body: RefObject<HTMLElement | null>,
): { readonly edge: ResizeEdge; readonly narrow: boolean } => {
  const edge = useResizeEdge({
    pref: PANEL_WIDTH_KEY,
    initial: PANEL_DEFAULT,
    min: PANEL_MIN,
    side: "right",
    room: () => {
      if (body.current === null) return null;
      const { right, width } = roomIn(body.current);
      return { fixed: right, clamp: (wanted) => clampPanelWidth(wanted, width) };
    },
  });
  const [narrow, setNarrow] = useState(false);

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

  return { edge, narrow };
};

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

const iconOf = (item: ViewNavItem): ReactNode =>
  item.id === "plan" ? (
    <PlanIcon title={item.title} />
  ) : item.id === "dashboard" || item.id === "overview" ? (
    <DashboardIcon title={item.title} />
  ) : item.id === "schedules" ? (
    <ScheduleIcon title={item.title} />
  ) : item.id === "orchestrator" ? (
    <AgentIcon title={item.title} />
  ) : item.id === "review" || item.id === "files" ? (
    <ReviewIcon title={item.title} />
  ) : item.id === "workflow" ? (
    <WorkflowIcon title={item.title} />
  ) : (
    <PageIcon title={item.title} />
  );

/** The page's views down its right edge, each its icon over its name written downwards.
 * A click opens the view; a click on the open one hides it again (`toggledPage`). */
export function ToolStrip({
  label,
  nav,
  activeId,
  onToggle,
  buttonRef,
}: {
  /** What the strip is, for assistive technology: whose views. */
  label: string;
  nav: readonly ViewNavItem[];
  /** The open view's id, or none. */
  activeId: string | null;
  onToggle: (id: string) => void;
  /** Each button as it mounts (and `null` as it goes): the leader mode's keys sit on them. */
  buttonRef: (id: string, element: HTMLButtonElement | null) => void;
}): JSX.Element {
  return (
    <nav className="tool-strip" aria-label={label}>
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
