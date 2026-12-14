/**
 * The toolbar: the view's tools (new file, new folder, templates, actions, collapse), the filter,
 * and the key list it unfolds.
 */
import type { JSX, RefObject } from "react";
import { ToolIcon, type ToolGlyph } from "./icons.tsx";
import type { EntryKind, FileEntry } from "./provider.ts";

export type Tool = {
  readonly id: string;
  readonly glyph: ToolGlyph;
  readonly label: string;
  readonly run: (button: HTMLButtonElement | null) => void;
  readonly disabled: boolean;
  /** Pressing it opens a menu. */
  readonly menu?: boolean;
};

export type ToolsContext = {
  /** The folder a new entry goes into. */
  readonly dir: string;
  /** The cursor's entry, whose actions the actions tool opens. */
  readonly entry: FileEntry | null;
  readonly readOnly: boolean;
  readonly directoriesOnly: boolean;
  readonly hasTemplates: (dir: string) => boolean;
  readonly hasActions: boolean;
  /** Some folder is open: there is something to collapse. */
  readonly anyOpen: boolean;
  readonly startNew: (dir: string, kind: EntryKind) => void;
  readonly openMenu: (
    button: HTMLButtonElement | null,
    menu:
      | { readonly kind: "templates"; readonly dir: string }
      | { readonly kind: "entry"; readonly entry: FileEntry | null },
  ) => void;
  readonly collapseAll: () => void;
};

/** The view's tools, in the order they are laid out: a read-only root makes nothing, and a picker
 * makes only folders. */
export const viewTools = (context: ToolsContext): readonly Tool[] => {
  const { dir, entry, readOnly, directoriesOnly } = context;
  const tools: Tool[] = [];
  if (!readOnly && !directoriesOnly)
    tools.push({
      id: "new-file",
      glyph: "new-file",
      label: "New file",
      run: () => context.startNew(dir, "file"),
      disabled: false,
    });
  if (!readOnly)
    tools.push({
      id: "new-folder",
      glyph: "new-folder",
      label: "New folder",
      run: () => context.startNew(dir, "directory"),
      disabled: false,
    });
  if (!readOnly && !directoriesOnly && context.hasTemplates(dir))
    tools.push({
      id: "templates",
      glyph: "template",
      label: "New from a template",
      run: (button) => context.openMenu(button, { kind: "templates", dir }),
      disabled: false,
      menu: true,
    });
  tools.push(
    {
      id: "actions",
      glyph: "actions",
      label: entry === null ? "Actions for the folder" : `Actions for ${entry.name}`,
      run: (button) => context.openMenu(button, { kind: "entry", entry }),
      // A read-only root's folder has no actions: nothing to make, and nothing chosen to copy.
      disabled: !context.hasActions,
      menu: true,
    },
    {
      id: "collapse",
      glyph: "collapse",
      label: "Collapse all folders",
      run: context.collapseAll,
      disabled: !context.anyOpen,
    },
  );
  return tools;
};

export type ToolbarProps = {
  readonly tools: readonly Tool[];
  readonly toolRefs: RefObject<Map<string, HTMLButtonElement | null>>;
  readonly filter: string;
  readonly filterInput: RefObject<HTMLInputElement | null>;
  readonly onFilter: (filter: string) => void;
  /** Escape in an empty filter, or ArrowDown or Enter: the tree takes over. */
  readonly onFilterDone: (how: "escape" | "first") => void;
  readonly showKeys: boolean;
  readonly onKeys: () => void;
  readonly directoriesOnly: boolean;
};

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** A clipboard chord as this platform writes it. */
export const chord = (letter: string): string => (isMac() ? `⌘${letter}` : `Ctrl+${letter}`);

/** Where a button's menu opens: under it. */
export const belowButton = (
  button: HTMLElement | null | undefined,
): { readonly x: number; readonly y: number } => {
  const box = button?.getBoundingClientRect();
  return box === undefined ? { x: 0, y: 0 } : { x: box.left, y: box.bottom + 2 };
};

export function Toolbar(props: ToolbarProps): JSX.Element {
  return (
    <>
      <div className="fb-toolbar" role="toolbar" aria-label="File actions">
        {props.tools.map((tool) => (
          <button
            key={tool.id}
            ref={(button) => {
              props.toolRefs.current.set(tool.id, button);
            }}
            type="button"
            className="fb-tool"
            aria-label={tool.label}
            title={tool.label}
            aria-haspopup={tool.menu === true ? "menu" : undefined}
            disabled={tool.disabled}
            onClick={(event) => tool.run(event.currentTarget)}
          >
            <ToolIcon glyph={tool.glyph} />
          </button>
        ))}
        <input
          ref={props.filterInput}
          className="fb-filter"
          type="search"
          aria-label="Filter the loaded files"
          placeholder="Filter"
          value={props.filter}
          spellCheck={false}
          onChange={(event) => props.onFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (props.filter !== "") props.onFilter("");
              else props.onFilterDone("escape");
            } else if (event.key === "ArrowDown" || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              props.onFilterDone("first");
            }
          }}
        />
        <button
          type="button"
          className="fb-tool fb-keys-toggle"
          aria-label="Keys"
          title="Keys"
          aria-expanded={props.showKeys}
          onClick={props.onKeys}
        >
          <ToolIcon glyph="keys" />
        </button>
      </div>
      {props.showKeys && <KeyList directoriesOnly={props.directoriesOnly} />}
    </>
  );
}

function KeyList({ directoriesOnly }: { readonly directoriesOnly: boolean }): JSX.Element {
  const lines: readonly (readonly [string, string])[] = [
    ["↑ ↓", "move"],
    ["← →", "fold, unfold, parent, first child"],
    ["Home End", "first, last"],
    ["Enter", directoriesOnly ? "choose the folder" : "open the file, fold or unfold the folder"],
    // A picker chooses a folder: it renames, deletes and moves nothing from the keyboard.
    ...(directoriesOnly
      ? []
      : ([
          ["F2", "rename"],
          ["Del", "delete"],
          [`${chord("C")} ${chord("X")} ${chord("V")}`, "copy, cut, paste"],
        ] as const)),
    ["Shift+F10", "the menu"],
    ["a–z", "jump to a name"],
    ["Esc", directoriesOnly ? "clear the filter" : "clear the filter, then the cut"],
  ];
  return (
    <dl className="fb-keys">
      {lines.map(([keys, what]) => (
        <div key={keys} className="fb-key-line">
          <dt>
            <kbd>{keys}</kbd>
          </dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}
