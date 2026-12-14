/**
 * The tree's rows: entries with their chevron, icon, name (the filter's match marked) and the
 * host's mark; the placeholders of folders still loading or empty; and the inline name field of
 * a rename, or of a new entry at the top of its folder.
 */
import { type JSX, type MouseEvent, type ReactNode, type RefObject, useEffect, useRef } from "react";
import type { Naming, Point } from "./browserState.ts";
import { FileIcon, iconKindOf, ToolIcon } from "./icons.tsx";
import { NameField } from "./NameField.tsx";
import { isWithin } from "./paths.ts";
import type { FileEntry } from "./provider.ts";
import type { Row } from "./treeModel.ts";
import type { Decoration } from "./types.ts";

export type TreeRowsProps = {
  readonly rows: readonly Row[];
  readonly top: string;
  readonly cursor: string | null;
  /** The selected rows' paths: drawn selected (`aria-selected`), the cursor's among them. */
  readonly selection: ReadonlySet<string>;
  /** The host's open file. */
  readonly selected: string | null | undefined;
  readonly filter: string;
  readonly naming: Naming | null;
  readonly namingError: string | null;
  readonly rootLabel: string;
  /** The entries the clip cut, drawn faint with everything below them. */
  readonly cut: readonly string[];
  /** Whether a row may be dragged. */
  readonly draggable: (entry: FileEntry) => boolean;
  /** The folder a drag would drop into: its row and the rows below it are highlighted. The
   * tree's own top is highlighted by the tree, not by its rows. */
  readonly dropTarget: string | null;
  readonly rowId: (index: number) => string;
  readonly decorate: ((entry: FileEntry) => Decoration | undefined) | undefined;
  readonly iconFor: ((entry: FileEntry, expanded: boolean) => ReactNode | undefined) | undefined;
  /** A click, and how: Shift for a range from the anchor, Ctrl/Cmd to toggle the row. */
  readonly onClick: (entry: FileEntry, how: "plain" | "toggle" | "range") => void;
  readonly onDoubleClick: (entry: FileEntry) => void;
  readonly onMenu: (entry: FileEntry, at: Point) => void;
  readonly onSubmitName: (name: string) => void;
  readonly onCancelName: () => void;
};

const indent = (depth: number, extra = 0): { readonly paddingInlineStart: string } => ({
  paddingInlineStart: `${6 + depth * 14 + extra}px`,
});

export function TreeRows(props: TreeRowsProps): JSX.Element {
  const { rows, naming, namingError } = props;
  const needle = props.filter.trim().toLowerCase();

  const highlighted = (name: string): ReactNode => {
    const at = needle === "" ? -1 : name.toLowerCase().indexOf(needle);
    if (at < 0) return name;
    return (
      <>
        {name.slice(0, at)}
        <mark className="fb-match">{name.slice(at, at + needle.length)}</mark>
        {name.slice(at + needle.length)}
      </>
    );
  };

  const icon = (entry: FileEntry, expanded: boolean): ReactNode =>
    props.iconFor?.(entry, expanded) ?? <FileIcon kind={iconKindOf(entry, expanded)} />;

  const nameRow = (key: string, depth: number, field: JSX.Element): JSX.Element => (
    <div key={key} className="fb-row fb-row-naming" role="none" style={indent(depth)}>
      {field}
    </div>
  );

  const newField = (dir: string, depth: number): JSX.Element | null => {
    if (naming?.kind !== "new" || naming.dir !== dir) return null;
    const where = dir === "" ? props.rootLabel : dir;
    return nameRow(
      `new:${dir}`,
      depth,
      <>
        <span className="fb-chevron" aria-hidden="true" />
        <FileIcon kind={naming.entryKind === "directory" ? "folder" : "file"} />
        <NameField
          label={
            naming.entryKind === "directory"
              ? `Name of the new folder in ${where}`
              : `Name of the new file in ${where}`
          }
          initial={naming.initial}
          isNew
          error={namingError}
          onSubmit={props.onSubmitName}
          onCancel={props.onCancelName}
        />
      </>,
    );
  };

  const drawn: JSX.Element[] = [];
  const topField = newField(props.top, 0);
  if (topField !== null) drawn.push(topField);
  rows.forEach((row, index) => {
    if (row.type === "placeholder") {
      drawn.push(
        <div
          key={`placeholder:${row.dir}`}
          className="fb-placeholder"
          role="none"
          style={indent(row.depth, 20)}
        >
          {row.state === "loading" ? "loading…" : "empty"}
        </div>,
      );
      return;
    }
    const { entry, depth } = row;
    if (naming?.kind === "rename" && naming.entry.path === entry.path) {
      drawn.push(
        nameRow(
          `rename:${entry.path}`,
          depth,
          <>
            <span className="fb-chevron" aria-hidden="true" />
            {icon(entry, row.expanded)}
            <NameField
              label={`New name for ${entry.path}`}
              initial={entry.name}
              isNew={false}
              error={namingError}
              onSubmit={props.onSubmitName}
              onCancel={props.onCancelName}
            />
          </>,
        ),
      );
      return;
    }
    const decoration = props.decorate?.(entry);
    const classes = ["fb-row"];
    const selected = props.selection.has(entry.path);
    if (entry.path === props.cursor) classes.push("fb-cursor");
    if (selected) classes.push("fb-selected");
    if (entry.path === props.selected) classes.push("fb-open");
    if (decoration?.dimmed === true) classes.push("fb-dimmed");
    if (decoration?.disabled === true) classes.push("fb-disabled");
    if (props.cut.some((cut) => entry.path === cut || entry.path.startsWith(`${cut}/`)))
      classes.push("fb-cut");
    if (props.dropTarget !== null && props.dropTarget !== props.top && isWithin(entry.path, props.dropTarget))
      classes.push("fb-drop-target");
    drawn.push(
      <div
        key={entry.path}
        id={props.rowId(index)}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={entry.kind === "directory" ? row.expanded : undefined}
        aria-selected={selected}
        data-cursor={entry.path === props.cursor ? "" : undefined}
        aria-disabled={decoration?.disabled === true ? true : undefined}
        aria-label={
          decoration?.mark?.label === undefined ? entry.name : `${entry.name}, ${decoration.mark.label}`
        }
        data-path={entry.path}
        className={classes.join(" ")}
        draggable={props.draggable(entry) ? true : undefined}
        style={indent(depth)}
        title={decoration?.title ?? entry.path}
        onMouseDown={(event) => {
          // The tree keeps the focus (rows are not focusable themselves), and a Shift click
          // selects rows, not text. Any other press on a row that can be dragged is let through,
          // since it may start a drag (Ctrl or Option held copies); the tree, focusable, still
          // takes the focus.
          if (event.button === 0 && (event.shiftKey || !props.draggable(entry))) event.preventDefault();
        }}
        onClick={(event) =>
          props.onClick(entry, event.shiftKey ? "range" : event.ctrlKey || event.metaKey ? "toggle" : "plain")
        }
        onDoubleClick={() => props.onDoubleClick(entry)}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          props.onMenu(entry, { x: event.clientX, y: event.clientY });
        }}
      >
        <span className="fb-chevron" aria-hidden="true">
          {entry.kind === "directory" && (
            <span className={row.expanded ? "fb-chevron-open" : undefined}>
              <ToolIcon glyph="chevron" />
            </span>
          )}
        </span>
        {icon(entry, row.expanded)}
        <span className="fb-name">{highlighted(entry.name)}</span>
        {decoration?.mark !== undefined && (
          <span className={`fb-mark fb-tone-${decoration.mark.tone}`} aria-hidden="true">
            {decoration.mark.text}
          </span>
        )}
      </div>,
    );
    if (entry.kind === "directory" && row.expanded) {
      const field = newField(entry.path, depth + 1);
      if (field !== null) drawn.push(field);
    }
  });
  return <>{drawn}</>;
}

/** The cursor row comes into view when the cursor moves, once its row is drawn (after a move it
 * may wait for a listing); a re-listing that leaves the cursor where it was does not scroll. */
export const useCursorInView = (
  tree: RefObject<HTMLElement | null>,
  cursor: string | null,
  rows: readonly Row[],
): void => {
  const unscrolled = useRef<string | null>(null);
  useEffect(() => {
    unscrolled.current = cursor;
  }, [cursor]);
  useEffect(() => {
    if (unscrolled.current === null) return;
    const row = tree.current?.querySelector("[data-cursor]");
    if (row === null || row === undefined) return;
    row.scrollIntoView({ block: "nearest" });
    unscrolled.current = null;
  }, [tree, cursor, rows]);
};
