/**
 * The browser's menus: the context menu, the root switcher and the templates. A fixed-position
 * list of buttons at a point, driven by the arrows, Home/End, Enter and Escape, and closed by a
 * press outside it. Its element and items are what the host's leader numbers.
 *
 * It is drawn in `container` (the dialog the browser is in, or the body) rather than inside the
 * browser: an ancestor with `overflow` would clip it there. A fixed box is placed relative to its
 * containing block, which is the viewport only until an ancestor has a `backdrop-filter` or a
 * `transform` (a themed dialog does), so it measures where it landed and corrects by that much.
 */
import { type JSX, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type MenuItem = {
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  /** A line above this item: the start of a new group. */
  readonly separatorBefore?: boolean;
  /** The key that does the same, shown at the end of the row. */
  readonly hint?: string;
};

export function Menu({
  label,
  items,
  at,
  onClose,
  trigger,
  menuRef,
  container,
}: {
  /** What assistive technology calls the menu. */
  readonly label: string;
  readonly items: readonly MenuItem[];
  /** The point the menu opens at, in viewport pixels. */
  readonly at: { readonly x: number; readonly y: number };
  readonly onClose: () => void;
  /** The button that opened the menu: a press on it is not outside, since it closes the menu
   * itself. */
  readonly trigger?: Element | null | undefined;
  /** The menu's element, for the host's leader. */
  readonly menuRef: RefObject<HTMLDivElement | null>;
  /** Where it is drawn: the browser's dialog, or the body. */
  readonly container: Element;
}): JSX.Element {
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // At the point, kept on screen (near the right or bottom edge it opens the other way), and
  // corrected for a containing block that is not the viewport.
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (element === null) return;
    element.style.left = "0px";
    element.style.top = "0px";
    const origin = element.getBoundingClientRect();
    const x = Math.max(4, Math.min(at.x, window.innerWidth - origin.width - 4));
    const y = Math.max(4, at.y + origin.height > window.innerHeight - 4 ? at.y - origin.height : at.y);
    element.style.left = `${x - origin.left}px`;
    element.style.top = `${y - origin.top}px`;
  }, [at, menuRef]);

  useEffect(() => {
    // The first item that can act has the focus; with none, the menu itself, so Escape still
    // reaches it.
    const first = itemRefs.current.find((button) => button !== null && !button.disabled);
    (first ?? menuRef.current)?.focus();
    const outside = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (trigger?.contains(target) === true) return;
      if (menuRef.current !== null && !menuRef.current.contains(target)) onClose();
    };
    document.addEventListener("mousedown", outside, true);
    return () => document.removeEventListener("mousedown", outside, true);
  }, [menuRef, onClose, trigger]);

  const onKeyDown = (event: KeyboardEvent): void => {
    const enabled = itemRefs.current.filter(
      (button): button is HTMLButtonElement => button !== null && !button.disabled,
    );
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (next: number): void => enabled[(next + enabled.length) % enabled.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        focus(index + 1);
        break;
      case "ArrowUp":
        focus(index < 0 ? enabled.length - 1 : index - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(enabled.length - 1);
        break;
      case "Escape":
      case "Tab":
        onClose();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return createPortal(
    <div
      ref={menuRef}
      className="fb-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <div key={`${index}-${item.label}`} role="none">
          {item.separatorBefore === true && index > 0 && (
            <div className="fb-menu-separator" role="separator" />
          )}
          <button
            ref={(button) => {
              itemRefs.current[index] = button;
            }}
            type="button"
            role="menuitem"
            className="fb-menu-item"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.run();
            }}
          >
            <span className="fb-menu-label">{item.label}</span>
            {item.hint !== undefined && <kbd className="fb-menu-hint">{item.hint}</kbd>}
          </button>
        </div>
      ))}
    </div>,
    container,
  );
}

/** The menu's items as elements, in order, for the host's leader. */
export const menuItemElements = (menu: HTMLElement | null): readonly HTMLElement[] =>
  menu === null ? [] : [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
