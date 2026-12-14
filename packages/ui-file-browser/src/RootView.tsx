/**
 * One root's view: its state (`browserState.ts`), its listings (`useListings.ts`) and its
 * operations (`useOperations.ts`), drawn as the address bar, the toolbar, the tree, the menus and
 * the dialogs. The shell (`FileBrowser.tsx`) mounts one per root and provider, so a new root starts
 * over by remounting; the clip is the shell's.
 */
import {
  type JSX,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { AddressBar } from "./AddressBar.tsx";
import { initialState, reduce, targets, wantedDirs, type MenuState, type Point } from "./browserState.ts";
import { DeleteDialog, MoveDialog, namesOf } from "./dialogs.tsx";
import { entryActions } from "./entryActions.ts";
import { Menu, menuItemElements } from "./Menu.tsx";
import { locate, type Clip } from "./operations.ts";
import { isWithin, normalizePath, parentOf } from "./paths.ts";
import type { FileEntry, FileRoot } from "./provider.ts";
import { belowButton, ClipBanner, Toolbar, viewTools } from "./Toolbar.tsx";
import { treeClick, treeKeyDown, treeMenuClick, type TreeKeysView } from "./treeKeys.ts";
import { visibleRows } from "./treeModel.ts";
import { TreeRows, useCursorInView } from "./TreeRows.tsx";
import type { FileBrowserHandle, FileBrowserProps } from "./types.ts";
import { useListings } from "./useListings.ts";
import { useOperations } from "./useOperations.ts";

export type RootViewProps = Omit<FileBrowserProps, "root"> & {
  readonly root: FileRoot;
  /** The clip, when it was taken from this root. */
  readonly clip: Clip | null;
  readonly onClip: (clip: Clip | null) => void;
  /** An entry moved or was deleted: a clip of it, or of something inside it, is gone. */
  readonly onClipGone: (path: string) => void;
  readonly onRootChosen: (root: string) => void;
  /** The view comes in by the person's choice of root: the tree takes the focus. */
  readonly focusOnMount: boolean;
  /** The host's file carried over from the root shown before: not news here, so not revealed. */
  readonly carried: string | null;
};

const startAt = (selected: string | null | undefined): string | null =>
  selected === null || selected === undefined || selected === "" ? null : selected;

const ignore = (): void => undefined;

export function RootView(props: RootViewProps): JSX.Element {
  const { root, roots, decorate, clip } = props;
  const directoriesOnly = props.mode === "directories";
  const readOnly = root.readOnly === true;
  const provider = root.provider;
  // The host's callbacks are read through a ref: an answer that comes late tells the host that
  // is rendered now, and a new function each render is not a change.
  const host = useRef(props);
  host.current = props;

  const [state, dispatch] = useReducer(reduce, props.selected, (selected) =>
    initialState(selected === props.carried ? null : startAt(selected)),
  );
  const { top, expanded, cursor, filter, naming, menu, dialog } = state;

  const wanted = useMemo(() => wantedDirs(top, expanded), [top, expanded]);
  const { listings, failure, reload, forget } = useListings(provider, wanted, props.generation);
  const rows = useMemo(
    () => visibleRows(listings, { top, expanded, filter, directoriesOnly }),
    [listings, top, expanded, filter, directoriesOnly],
  );
  const entryAt = (path: string | null): FileEntry | null => {
    if (path === null) return null;
    for (const row of rows) if (row.type === "entry" && row.entry.path === path) return row.entry;
    return null;
  };
  const cursorEntry = entryAt(cursor);
  const drawn = useMemo(() => rows.flatMap((row) => (row.type === "entry" ? [row.entry] : [])), [rows]);
  /** What the keys, the menu and the toolbar act on: the selection, or the cursor's entry. */
  const chosen = targets(state, drawn);
  const run = useOperations(dispatch, reload);

  const idBase = useId();
  const treeRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootButton = useRef<HTMLButtonElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const toolRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const typed = useRef({ text: "", at: 0 });
  const addressTries = useRef(0);

  const focusTree = useCallback(() => treeRef.current?.focus(), []);
  const focusFirst = useRef(props.focusOnMount);
  useEffect(() => {
    if (focusFirst.current) focusTree();
  }, [focusTree]);

  // The host's open file is revealed whenever it changes.
  useEffect(() => {
    const path = startAt(props.selected);
    if (path !== null && path !== host.current.carried) dispatch({ type: "revealed", path });
  }, [props.selected]);

  // A cursor whose row is not drawn (the filter hides it, or its folder is still being listed) is
  // not news: the host keeps the last row it heard of.
  useEffect(() => {
    if (cursor !== null && cursorEntry === null) return;
    host.current.onCursorChange?.(cursorEntry, top);
  }, [cursor, cursorEntry, top]);

  useCursorInView(treeRef, cursor, rows);

  const menuOpen = menu !== null;
  useEffect(() => host.current.onMenuChange?.(menuOpen), [menuOpen]);

  // --- what the view does ------------------------------------------------------------------

  const actions = entryActions({
    root,
    state,
    rows,
    clip,
    directoriesOnly,
    dispatch,
    run,
    forget,
    focusTree,
    host,
    decorate,
    templates: props.templates,
    menuItems: props.menuItems,
    confirmDelete: props.confirmDelete,
    onClip: props.onClip,
    onClipGone: props.onClipGone,
  });

  // --- menus -------------------------------------------------------------------------------

  const openEntryMenu = (entries: readonly FileEntry[], at?: Point): void => {
    if (actions.entryItems(entries).length === 0) return;
    const row = entries.length === 0 ? null : treeRef.current?.querySelector<HTMLElement>("[data-cursor]");
    const box = (row ?? treeRef.current)?.getBoundingClientRect();
    const anchor =
      at ??
      (box === undefined ? { x: 0, y: 0 } : { x: box.left + 24, y: row === null ? box.top : box.bottom });
    dispatch({ type: "menuToggled", menu: { kind: "entry", at: anchor, entries } });
  };
  const toggleMenu = (next: MenuState): void => dispatch({ type: "menuToggled", menu: next });
  const closeMenu = useCallback(() => {
    dispatch({ type: "menuClosed" });
    // The menu's item has run by now: the focus goes back to the tree unless it moved on (a name
    // field, a dialog).
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement === null) focusTree();
    });
  }, [focusTree]);
  /** Where a menu is drawn: the dialog the browser is in (a modal's top layer hides the body), or
   * the body. */
  const menuContainer = (): Element => treeRef.current?.closest("dialog") ?? document.body;

  // --- the keyboard ------------------------------------------------------------------------

  const pointer: TreeKeysView = {
    state,
    rows,
    cursorEntry,
    targets: chosen,
    clip,
    directoriesOnly,
    typed,
    actions,
    dispatch,
    onClip: props.onClip,
    openMenu: openEntryMenu,
    focusTree,
  };

  // --- the address bar ---------------------------------------------------------------------

  const goTo = (typedPath: string): void => {
    // Only the latest try, while the field is still open, may answer: leaving the field counts
    // as a try. The count is a ref too, for an answer that comes before the next render.
    const attempt = ++addressTries.current;
    const path = normalizePath(typedPath);
    if (path === null) {
      dispatch({ type: "addressTried", attempt, error: `${typedPath} is not a path inside ${root.label}.` });
      return;
    }
    dispatch({ type: "addressTried", attempt });
    run(locate(provider, path, { files: !directoriesOnly }), {
      // Going somewhere changes no file.
      changes: false,
      onSuccess: (kind) => {
        if (addressTries.current !== attempt) return;
        dispatch({ type: "addressAnswered", attempt, answer: { kind, path } });
        focusTree();
      },
      onFailure: (error) => dispatch({ type: "addressAnswered", attempt, answer: { error } }),
    });
  };

  // --- the controls, for the host's keyboard layer ----------------------------------------

  const tools = viewTools({
    dir: actions.targetDir(cursorEntry),
    entries: chosen,
    readOnly,
    directoriesOnly,
    hasTemplates: (dir) => (props.templates?.(dir).length ?? 0) > 0,
    hasActions: actions.entryItems(chosen).length > 0,
    anyOpen: expanded.size > 0,
    startNew: actions.startNew,
    openMenu: (button, next) => toggleMenu({ ...next, at: belowButton(button), trigger: button }),
    collapseAll: () => dispatch({ type: "collapsedAll" }),
  });

  useImperativeHandle(props.ref, (): FileBrowserHandle => ({
    controls: () => [
      ...(roots.length > 1 ? [{ label: "Switch root", element: rootButton.current, keep: true }] : []),
      { label: "Go to a path", element: crumbsRef.current, run: () => dispatch({ type: "addressOpened" }) },
      ...tools.map((tool) => ({
        label: tool.label,
        element: toolRefs.current.get(tool.id) ?? null,
        keep: tool.menu,
      })),
      { label: "Filter", element: filterInput.current, run: () => filterInput.current?.focus() },
    ],
    menu: () =>
      menu === null
        ? null
        : {
            items: () =>
              menuItemElements(menuRef.current).map((element) => ({
                label: element.textContent ?? "",
                element,
              })),
            outline: () => menuRef.current,
            close: closeMenu,
          },
    focusTree,
  }));

  // --- rendering ---------------------------------------------------------------------------

  const rowId = (index: number): string => `${idBase}-row-${index}`;
  const cursorIndex = rows.findIndex((row) => row.type === "entry" && row.entry.path === cursor);
  const shownNotice = state.notice ?? failure?.message ?? null;
  const menuProps = { at: menu?.at ?? { x: 0, y: 0 }, onClose: closeMenu, menuRef, trigger: menu?.trigger };

  return (
    <div className={`fb${directoriesOnly ? " fb-directories" : ""}`} data-root={root.id}>
      <AddressBar
        rootLabel={root.label}
        readOnly={readOnly}
        switchable={roots.length > 1}
        rootsOpen={menu?.kind === "roots"}
        top={top}
        address={state.address}
        rootButton={rootButton}
        crumbs={crumbsRef}
        onRoots={() =>
          toggleMenu({ kind: "roots", at: belowButton(rootButton.current), trigger: rootButton.current })
        }
        onEdit={() => dispatch({ type: "addressOpened" })}
        onGoUp={(dir) => dispatch({ type: "wentUp", dir })}
        onTry={goTo}
        onLeave={(back) => {
          addressTries.current += 1;
          dispatch({ type: "addressLeft" });
          if (back) focusTree();
        }}
      />
      <Toolbar
        tools={tools}
        toolRefs={toolRefs}
        filter={filter}
        filterInput={filterInput}
        onFilter={(text) => dispatch({ type: "filterChanged", filter: text })}
        onFilterDone={(how) => {
          if (how === "first") {
            const needle = filter.trim().toLowerCase();
            const first = rows.find((row) => row.type === "entry" && (needle === "" || row.match));
            if (first !== undefined && first.type === "entry")
              dispatch({ type: "cursorSet", path: first.entry.path });
          }
          focusTree();
        }}
        showKeys={state.showKeys}
        onKeys={() => dispatch({ type: "keysToggled" })}
        directoriesOnly={directoriesOnly}
      />
      <ClipBanner clip={clip} />
      <div
        ref={treeRef}
        className="fb-tree"
        role="tree"
        aria-label={props.label ?? `Files in ${root.label}`}
        aria-multiselectable={directoriesOnly ? undefined : true}
        aria-activedescendant={cursorIndex >= 0 ? rowId(cursorIndex) : undefined}
        tabIndex={0}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => treeKeyDown(event, pointer)}
        onContextMenu={(event) => {
          event.preventDefault();
          openEntryMenu([], { x: event.clientX, y: event.clientY });
        }}
      >
        <TreeRows
          rows={rows}
          top={top}
          cursor={cursor}
          selection={state.selection}
          selected={props.selected}
          filter={filter}
          naming={naming}
          namingError={state.namingError}
          rootLabel={root.label}
          cut={clip?.mode === "cut" ? clip.entries.map((entry) => entry.path) : []}
          rowId={rowId}
          decorate={decorate}
          iconFor={props.iconFor}
          onClick={(entry, how) => treeClick(entry, how, pointer)}
          onDoubleClick={(entry) => {
            if (directoriesOnly && entry.kind === "directory" && !actions.disabledEntry(entry))
              host.current.onPick?.(entry.path);
          }}
          onMenu={(entry, at) => treeMenuClick(entry, at, pointer)}
          onSubmitName={actions.submitName}
          onCancelName={actions.finishNaming}
        />
      </div>
      {shownNotice !== null && (
        <p className="fb-notice fb-notice-error" role="alert">
          {shownNotice}
        </p>
      )}
      {menu?.kind === "entry" && (
        <Menu
          {...menuProps}
          label={`Actions for ${menu.entries.length === 0 ? (top === "" ? root.label : top) : namesOf(menu.entries)}`}
          items={actions.entryItems(menu.entries)}
          container={menuContainer()}
        />
      )}
      {menu?.kind === "roots" && (
        <Menu
          {...menuProps}
          label="Roots"
          items={roots.map((candidate) => ({
            label: candidate.readOnly === true ? `${candidate.label} (read-only)` : candidate.label,
            run: () => props.onRootChosen(candidate.id),
            disabled: candidate.id === root.id,
          }))}
          container={menuContainer()}
        />
      )}
      {menu?.kind === "templates" && (
        <Menu
          {...menuProps}
          label="New from a template"
          items={(props.templates?.(menu.dir) ?? []).map((template) => ({
            label: template.label,
            run: () => actions.startNew(menu.dir, "file", template),
          }))}
          container={menuContainer()}
        />
      )}
      {dialog?.kind === "delete" && (
        <DeleteDialog
          entries={dialog.entries}
          busy={state.busy}
          onConfirm={() => actions.deleteNow(dialog.entries)}
          onCancel={() => {
            dispatch({ type: "dialogClosed" });
            focusTree();
          }}
        />
      )}
      {dialog?.kind === "move" && (
        <MoveDialog
          entries={dialog.entries}
          target={dialog.target}
          error={dialog.error}
          busy={state.busy}
          onMove={() => actions.moveNow(dialog.entries, dialog.target)}
          onCancel={() => {
            dispatch({ type: "dialogClosed" });
            focusTree();
          }}
        >
          <Picker
            root={root}
            moving={dialog.entries}
            reload={reload}
            onTarget={(dir) => dispatch({ type: "moveTargetChanged", dir })}
            onPick={(dir) => actions.moveNow(dialog.entries, dir)}
            onChanged={(change) => host.current.onChanged?.(change)}
          />
        </MoveDialog>
      )}
    </div>
  );
}

/** The Move dialog's picker: a view of the same root in directories-only mode, starting at the
 * first entry's folder. A folder being moved, and what is inside it, is drawn disabled: nothing
 * moves into itself. A folder made in the picker is made in this view's root too: this view lists
 * it again, and the host hears of it as of any other. */
function Picker(props: {
  readonly root: FileRoot;
  readonly moving: readonly FileEntry[];
  readonly reload: () => void;
  readonly onTarget: (dir: string) => void;
  readonly onPick: (dir: string) => void;
  readonly onChanged: NonNullable<FileBrowserProps["onChanged"]>;
}): JSX.Element {
  const parent = parentOf(props.moving[0]?.path ?? "");
  const inside = (entry: FileEntry): boolean =>
    props.moving.some((moving) => moving.kind === "directory" && isWithin(entry.path, moving.path));
  return (
    <RootView
      roots={[props.root]}
      root={props.root}
      mode="directories"
      label={`Folders in ${props.root.label}`}
      selected={parent === "" ? null : parent}
      decorate={(entry) => (inside(entry) ? { disabled: true, title: "Being moved" } : undefined)}
      onCursorChange={(entry, pickerTop) => props.onTarget(entry?.path ?? pickerTop)}
      onPick={props.onPick}
      onChanged={(change) => {
        props.reload();
        props.onChanged(change);
      }}
      clip={null}
      onClip={ignore}
      onClipGone={ignore}
      onRootChosen={ignore}
      focusOnMount={false}
      carried={null}
    />
  );
}
