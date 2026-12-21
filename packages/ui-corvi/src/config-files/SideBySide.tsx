/** A file beside the built-in it hides: the built-in's text on the left, read-only, the file's on the
 * right, unchanged lines level with each other and folded together. The frame scrolls both. */
import { type JSX, useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { sourceEditing } from "../editor/client/sourceEditing.ts";

/** A difference's button, in either layout. */
export const TAKE = "Use the built-in's";
export const TAKE_TITLE = "Put the built-in's lines here in place of the file's";

/** How the unchanged lines fold, in either layout. */
export const COLLAPSE = { margin: 3, minSize: 4 };

/** The button between the texts. The package acts on any press that reaches the column around it: only
 * the main button's may, and a key's click, which has no press, is given one. */
const takeButton = (): HTMLElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "→";
  button.title = TAKE_TITLE;
  button.setAttribute("aria-label", TAKE);
  button.addEventListener("mousedown", (event) => {
    if (event.button !== 0) event.stopPropagation();
  });
  button.addEventListener("click", (event) => {
    if (event.detail === 0) button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  return button;
};

export function SideBySide({
  language,
  draft,
  builtin,
  onDraft,
}: {
  readonly language: Extension;
  readonly draft: string;
  readonly builtin: string;
  readonly onDraft: (draft: string) => void;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const merge = useRef<MergeView | null>(null);
  // Read by the view's long-lived listener, and by the effect that makes the view.
  const latest = useRef({ draft, onDraft });
  latest.current = { draft, onDraft };
  // While a draft from outside is put in the editor: not the user's typing, so not reported.
  const applying = useRef(false);

  useEffect(() => {
    if (host.current === null) return;
    const shared = [...sourceEditing(), language];
    const view = new MergeView({
      parent: host.current,
      a: {
        doc: builtin,
        extensions: [
          ...shared,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ "aria-label": "The built-in's text" }),
        ],
      },
      b: {
        doc: latest.current.draft,
        extensions: [
          ...shared,
          EditorView.contentAttributes.of({ "aria-label": "This file's text" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !applying.current) latest.current.onDraft(update.state.doc.toString());
          }),
        ],
      },
      revertControls: "a-to-b",
      renderRevertControl: takeButton,
      collapseUnchanged: COLLAPSE,
    });
    merge.current = view;
    return () => {
      view.destroy();
      merge.current = null;
    };
  }, [builtin, language]);

  useEffect(() => {
    const file = merge.current?.b;
    if (file === undefined || file.state.doc.toString() === draft) return;
    applying.current = true;
    file.dispatch({ changes: { from: 0, to: file.state.doc.length, insert: draft } });
    applying.current = false;
  }, [draft]);

  return (
    <div className="compare-sides" ref={host}>
      <div className="compare-sides-names">
        <span>Built-in</span>
        <span>This file</span>
      </div>
    </div>
  );
}
