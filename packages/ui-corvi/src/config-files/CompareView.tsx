/** A workspace's file compared with the built-in it hides, one of two ways, the choice remembered:
 * unified, one text with the built-in's lines drawn above the ones the file changed, or side by side
 * (`SideBySide.tsx`). Either edits the same draft as the file's own editor, so what is taken from the
 * built-in, or typed, is saved by the same Save. */
import { type JSX, useEffect, useMemo, useState } from "react";
import { unifiedMergeView } from "@codemirror/merge";
import type { Extension } from "@codemirror/state";

import { getPref, setPref } from "../app-root/prefs.ts";
import { EditorChrome } from "../app-root/ui/EditorChrome.tsx";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { languageForFile } from "../editor/client/languages.ts";
import type { ConfigEditorFile } from "./configFiles.ts";
import { COLLAPSE, SideBySide, TAKE, TAKE_TITLE } from "./SideBySide.tsx";

/** Which way the last comparison was looked at. */
const LAYOUT_PREF = "corvi:compare-layout";
type Layout = "unified" | "side-by-side";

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
  button.textContent = TAKE;
  button.title = TAKE_TITLE;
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

function Unified({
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
  // The unchanged lines fold from the text the comparison starts with: it starts once the editor
  // holds the draft, which its own effects have put there by the time this one runs.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setLoaded(true), []);
  const compared = useMemo(
    () => [unifiedMergeView({ original: builtin, mergeControls: controlFor, collapseUnchanged: COLLAPSE })],
    [builtin],
  );
  return (
    <CodeEditor
      fill
      language={language}
      value={draft}
      onChange={onDraft}
      extensions={loaded ? compared : NONE}
    />
  );
}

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
  const [layout, setLayout] = useState<Layout>(() =>
    getPref(LAYOUT_PREF) === "side-by-side" ? "side-by-side" : "unified",
  );
  const choose = (next: Layout): void => {
    setLayout(next);
    setPref(LAYOUT_PREF, next);
  };
  const language = useMemo(() => languageForFile(file.path), [file.path]);
  return (
    <>
      <EditorChrome title={file.id} notice={null} saving={saving} onCancel={onCancel} onSave={onSave}>
        <span className="view-switch" role="group" aria-label="comparison layout">
          <button type="button" aria-pressed={layout === "unified"} onClick={() => choose("unified")}>
            Unified
          </button>
          <button
            type="button"
            aria-pressed={layout === "side-by-side"}
            onClick={() => choose("side-by-side")}
          >
            Side by side
          </button>
        </span>
        <button type="button" onClick={onBack}>
          Back to the editor
        </button>
      </EditorChrome>
      <p className="hint" role="status">
        {draft === builtin
          ? "No differences: this file says what the built-in says."
          : layout === "side-by-side"
            ? "Compared with the built-in: its text is on the left, this file's, which you can edit, on the right."
            : "Compared with the built-in: its lines are struck out above this file's, which you can edit here."}
      </p>
      <div className="file-editor-body compare-view">
        {layout === "side-by-side" ? (
          <SideBySide language={language} draft={draft} builtin={builtin} onDraft={onDraft} />
        ) : (
          <Unified language={language} draft={draft} builtin={builtin} onDraft={onDraft} />
        )}
      </div>
    </>
  );
}
