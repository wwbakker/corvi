/**
 * An edge between two panes that is dragged, or moved with the arrow keys, to size the pane on one
 * side of it. The width is the user's own, kept in a cookie (prefs.ts): stored when a drag ends, not
 * on every move, and applied once a frame.
 */
import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { getPref, setPref } from "../prefs.ts";

/** How far one press of an arrow key moves an edge. */
const KEY_STEP = 16;

/** Where the pane's room lies now: its fixed side, in the viewport, and how wide it may be. */
export type ResizeRoom = { readonly fixed: number; readonly clamp: (width: number) => number };

export type ResizeEdge = {
  readonly width: number;
  readonly min: number;
  readonly startResize: (event: ReactMouseEvent) => void;
  readonly moveByKey: (event: ReactKeyboardEvent) => void;
};

/** The sized pane's width and what moves its edge. `side` is where the pane is, seen from the edge;
 * `room` measures the page as it is when it is called, and is null while there is nothing to
 * measure. A stored width is not clamped to the room here: the stylesheet holds it there. */
export const useResizeEdge = ({
  pref,
  initial,
  min,
  side,
  room,
}: {
  readonly pref: string;
  readonly initial: number;
  readonly min: number;
  readonly side: "left" | "right";
  readonly room: () => ResizeRoom | null;
}): ResizeEdge => {
  const [width, setWidth] = useState(() => {
    const stored = Number(getPref(pref));
    return Number.isFinite(stored) && stored >= min ? stored : initial;
  });
  const dragging = useRef(false);
  const latest = useRef(width);
  latest.current = width;
  const measure = useRef(room);
  measure.current = room;

  useEffect(() => {
    let frame = 0;
    let pointer = 0;
    /** The width at the pointer, applied (and returned) now. */
    const apply = (): number | null => {
      const now = measure.current();
      if (now === null) return null;
      const next = now.clamp(side === "left" ? pointer - now.fixed : now.fixed - pointer);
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
      setPref(pref, String(Math.round(flushed ?? latest.current)));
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
  }, [pref, side]);

  const startResize = useCallback((event: ReactMouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging.current = true;
    document.body.classList.add("resizing");
  }, []);

  const moveByKey = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const now = measure.current();
      if (now === null) return;
      event.preventDefault();
      const wider = (event.key === "ArrowRight") === (side === "left");
      const next = now.clamp(now.clamp(latest.current) + (wider ? KEY_STEP : -KEY_STEP));
      latest.current = next;
      setWidth(next);
      setPref(pref, String(Math.round(next)));
    },
    [pref, side],
  );
  return { width, min, startResize, moveByKey };
};

/** The edge itself: the whole of it is the handle. */
export function ResizeHandle({ edge, label }: { edge: ResizeEdge; label: string }): JSX.Element {
  return (
    <div
      className="resize-edge"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(edge.width)}
      aria-valuemin={edge.min}
      title="drag to resize, or use the arrow keys"
      onMouseDown={edge.startResize}
      onKeyDown={edge.moveByKey}
    />
  );
}
