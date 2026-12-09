import { type JSX, type ReactNode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

const MARGIN = 8;

/**
 * A right-click menu at the pointer. It is drawn on the body, not where it was opened: a theme's
 * blurred surface (`--surface-blur`, the page's chrome among them) is what a `position: fixed`
 * child is placed from, so a menu inside one lands a navigation column away from the pointer. Near
 * the bottom or the right edge it opens up or to the left, to stay inside the window.
 *
 * Closing it is its owner's: the menu only keeps its own pointerdown from counting as elsewhere.
 */
export function PointerMenu({
  x,
  y,
  className = "window-menu",
  children,
}: {
  /** The pointer, in the window's coordinates (`clientX`, `clientY`). */
  x: number;
  y: number;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const menu = useRef<HTMLDivElement>(null);
  // Before paint, so it never shows cut off.
  useLayoutEffect(() => {
    const element = menu.current;
    if (element === null) return;
    const { width, height } = element.getBoundingClientRect();
    const left = Math.max(MARGIN, Math.min(x, window.innerWidth - MARGIN - width));
    const top = y + height > window.innerHeight - MARGIN ? y - height : y;
    element.style.left = `${left}px`;
    element.style.top = `${Math.max(MARGIN, top)}px`;
  }, [x, y]);
  return createPortal(
    <div
      ref={menu}
      className={className}
      role="menu"
      style={{ left: x, top: y }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}
