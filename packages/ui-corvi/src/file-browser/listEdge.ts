/** The file list beside a file (a change's Files tab, a project's Files view): one width and one
 * "put away" for all of them, kept like the view panel's. */
import type { RefObject } from "react";

import { type CollapsiblePane, useCollapsiblePane } from "../app-root/ui/CollapsiblePane.tsx";
import { type ResizeEdge, useResizeEdge } from "../app-root/ui/ResizeEdge.tsx";

const LIST_WIDTH_KEY = "corvi:files-list-width";
const LIST_DEFAULT = 340;
const FILES_LIST_MIN = 220;

/** Whether the list is put away. */
const LIST_PANE_KEY = "corvi:files-list";

/** What the viewer keeps beside a list dragged as wide as it goes. */
const FILES_VIEWER_MIN = 280;

/** What the edge and the gaps beside it take: the stylesheet's `.local` columns. */
const EDGE = 10;

/** A list width that leaves the viewer its minimum in a view `available` pixels wide, and is never
 * narrower than the list's own. */
export const clampListWidth = (width: number, available: number): number =>
  Math.max(FILES_LIST_MIN, Math.min(width, available - FILES_VIEWER_MIN - EDGE));

/** The list's edge in `body`, the row it shares with the viewer, and whether it is put away. */
export const useFileList = (
  body: RefObject<HTMLElement | null>,
): { readonly edge: ResizeEdge; readonly list: CollapsiblePane } => {
  const edge = useResizeEdge({
    pref: LIST_WIDTH_KEY,
    initial: LIST_DEFAULT,
    min: FILES_LIST_MIN,
    side: "left",
    room: () => {
      if (body.current === null) return null;
      const { left, width } = body.current.getBoundingClientRect();
      return { fixed: left, clamp: (wanted) => clampListWidth(wanted, width) };
    },
  });
  return { edge, list: useCollapsiblePane(LIST_PANE_KEY) };
};
