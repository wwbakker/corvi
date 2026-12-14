/**
 * The address bar: the root switcher (a label when there is one root), then the folder the tree
 * starts from as breadcrumbs, which become a path field to type into.
 */
import type { JSX, RefObject } from "react";
import type { ViewState } from "./browserState.ts";

export type AddressBarProps = {
  readonly rootLabel: string;
  readonly readOnly: boolean;
  /** More than one root: the label is a button that opens the roots' menu. */
  readonly switchable: boolean;
  readonly rootsOpen: boolean;
  readonly top: string;
  readonly address: ViewState["address"];
  readonly rootButton: RefObject<HTMLButtonElement | null>;
  readonly crumbs: RefObject<HTMLDivElement | null>;
  readonly onRoots: () => void;
  readonly onEdit: () => void;
  readonly onGoUp: (dir: string) => void;
  readonly onTry: (typed: string) => void;
  /** The field is left (Escape or a click elsewhere); `back` says the tree takes the focus. */
  readonly onLeave: (back: boolean) => void;
};

export function AddressBar(props: AddressBarProps): JSX.Element {
  const { top, address } = props;
  const parts = top === "" ? [] : top.split("/");
  const readOnlyTag = props.readOnly && <span className="fb-read-only">read-only</span>;
  return (
    <>
      <div className="fb-address">
        {props.switchable ? (
          <button
            ref={props.rootButton}
            type="button"
            className="fb-root"
            aria-haspopup="menu"
            aria-expanded={props.rootsOpen}
            title="Switch root"
            onClick={props.onRoots}
          >
            {props.rootLabel}
            {readOnlyTag}
            <span className="fb-root-caret" aria-hidden="true">
              ▾
            </span>
          </button>
        ) : (
          <span className="fb-root fb-root-single">
            {props.rootLabel}
            {readOnlyTag}
          </span>
        )}
        {address.editing ? (
          <span className="fb-path-edit">
            <input
              className="fb-path-input"
              aria-label={`Path inside ${props.rootLabel}`}
              aria-invalid={address.error !== null}
              defaultValue={top}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              placeholder="path/inside/the/root"
              spellCheck={false}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  props.onTry(event.currentTarget.value);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  props.onLeave(true);
                }
              }}
              onBlur={() => props.onLeave(false)}
            />
          </span>
        ) : (
          <div
            ref={props.crumbs}
            className="fb-crumbs"
            role="navigation"
            aria-label="Folder"
            title="Click the empty space to type a path"
            onClick={(event) => {
              if (event.target === event.currentTarget) props.onEdit();
            }}
          >
            <button
              type="button"
              className="fb-crumb"
              onClick={() => props.onGoUp("")}
              aria-current={top === "" ? "location" : undefined}
            >
              /
            </button>
            {parts.map((part, index) => {
              const path = parts.slice(0, index + 1).join("/");
              return (
                <span key={path} className="fb-crumb-part">
                  {index > 0 && (
                    <span className="fb-crumb-sep" aria-hidden="true">
                      /
                    </span>
                  )}
                  <button
                    type="button"
                    className="fb-crumb"
                    onClick={() => props.onGoUp(path)}
                    aria-current={path === top ? "location" : undefined}
                  >
                    {part}
                  </button>
                </span>
              );
            })}
            <button
              type="button"
              className="fb-crumb-edit"
              aria-label="Type a path"
              title="Type a path"
              onClick={props.onEdit}
            >
              …
            </button>
          </div>
        )}
      </div>
      {address.error !== null && (
        <p className="fb-notice fb-notice-error" role="alert">
          {address.error}
        </p>
      )}
    </>
  );
}
