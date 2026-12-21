/**
 * The view's open menu, whichever it is: an entry's (or the folder's) actions, the roots, or the
 * templates for a new file. One menu is open at a time, so this draws one `Menu`, labelled and
 * filled for its kind.
 */
import type { JSX, RefObject } from "react";
import type { MenuState } from "./browserState.ts";
import { namesOf } from "./dialogs.tsx";
import type { EntryActions } from "./entryActions.ts";
import { Menu, type MenuItem } from "./Menu.tsx";
import type { FileRoot } from "./provider.ts";
import type { FileBrowserProps } from "./types.ts";

export function RootMenu(props: {
  readonly menu: MenuState;
  readonly root: FileRoot;
  readonly roots: readonly FileRoot[];
  readonly top: string;
  readonly actions: EntryActions;
  readonly templates: FileBrowserProps["templates"];
  readonly onRootChosen: (id: string) => void;
  readonly onClose: () => void;
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly container: Element;
}): JSX.Element {
  const { menu, root, actions } = props;
  const [label, items] = ((): readonly [string, readonly MenuItem[]] => {
    switch (menu.kind) {
      case "entry": {
        const named =
          menu.entries.length === 0 ? (props.top === "" ? root.label : props.top) : namesOf(menu.entries);
        return [`Actions for ${named}`, actions.entryItems(menu.entries)];
      }
      case "roots":
        return [
          "Roots",
          props.roots.map((candidate) => ({
            label: candidate.readOnly === true ? `${candidate.label} (read-only)` : candidate.label,
            run: () => props.onRootChosen(candidate.id),
            disabled: candidate.id === root.id,
          })),
        ];
      case "templates":
        return [
          "New from a template",
          (props.templates?.(menu.dir) ?? []).map((template) => ({
            label: template.label,
            run: () => actions.startNew(menu.dir, "file", template),
          })),
        ];
    }
  })();
  return (
    <Menu
      label={label}
      items={items}
      at={menu.at}
      onClose={props.onClose}
      menuRef={props.menuRef}
      trigger={menu.trigger}
      container={props.container}
    />
  );
}
