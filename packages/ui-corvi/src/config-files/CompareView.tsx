/** A workspace's file compared with the built-in it hides, in the editor itself: one text, the
 * file's own, with the built-in's lines it changed drawn above them. It edits the same draft as the
 * file's own editor, so what is taken from the built-in, or typed, is saved by the same Save. */
import { type JSX, useEffect, useMemo, useState } from "react";
import { unifiedMergeView } from "@codemirror/merge";
import type { Extension } from "@codemirror/state";

import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { languageForFile } from "../editor/client/languages.ts";
import type { ConfigEditorFile } from "./configFiles.ts";

/** A difference's one button. The package makes two: "accept" would move the built-in's side to the
 * file's, which changes no file, so it draws nothing. */
const controlFor = (type: "accept" | "reject", act: (event: MouseEvent) => void): HTMLElement => {
  if (type === "accept") {
    const none = document.createElement("span");
    none.hidden = true;
    return none;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Use the built-in's";
  button.title = "Put the built-in's lines here in place of the file's";
  // On the press, before the editor takes it as a place for the caret; a key's click has no press.
  button.addEventListener("mousedown", (event) => {
    if (event.button === 0) act(event);
  });
  button.addEventListener("click", (event) => {
    if (event.detail === 0) act(event);
  });
  return button;
};

const NONE: readonly Extension[] = [];

export function CompareView({
  file,
  draft,
  builtin,
  saving,
  onDraft,
  onSave,
  onCancel,
  onBack,
}: {
  readonly file: ConfigEditorFile;
  readonly draft: string;
  /** The built-in's text. A new one needs a new view (a `key`). */
  readonly builtin: string;
  readonly saving: boolean;
  readonly onDraft: (draft: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  /** To the file's own editor, with the draft. */
  readonly onBack: () => void;
}): JSX.Element {
  // The unchanged lines fold from the text the comparison starts with: it starts once the editor
  // holds the draft, which its own effects have put there by the time this one runs.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setLoaded(true), []);
  const compared = useMemo(
    () => [
      unifiedMergeView({
        original: builtin,
        mergeControls: controlFor,
        collapseUnchanged: { margin: 3, minSize: 4 },
      }),
    ],
    [builtin],
  );
  const language = useMemo(() => languageForFile(file.path), [file.path]);
  return (
    <>
      <EditorChrome title={file.id} notice={null} saving={saving} onCancel={onCancel} onSave={onSave}>
        <button type="button" onClick={onBack}>
          Back to the editor
        </button>
      </EditorChrome>
      <p className="hint" role="status">
        {draft === builtin
          ? "No differences: this file says what the built-in says."
          : "Compared with the built-in: its lines are struck out above this file's, which you can edit here."}
      </p>
      <div className="file-editor-body compare-view">
        <CodeEditor
          fill
          language={language}
          value={draft}
          onChange={onDraft}
          extensions={loaded ? compared : NONE}
        />
      </div>
    </>
  );
}
