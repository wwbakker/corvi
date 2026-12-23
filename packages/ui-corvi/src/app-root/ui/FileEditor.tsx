/** One Markdown-backed file being edited, in the frame the plan's editor takes: a Form of the
 * kind's fields or its Text (the shared `MarkdownEditor`, every character visible, with the
 * kind's completion and lint), or its View, as the document reads; and the field documentation docked
 * to the right. Every view shows the same draft, so switching loses nothing. The page owns the save; this is the editing
 * experience. Which view, and whether the documentation panel is open, are furniture and live in
 * cookie prefs (`prefs.ts`). */
import { type ComponentType, type JSX, useMemo, useState } from "react";
import type { FieldSpec } from "@corvi/markdown/fields";

import { MarkdownEditor } from "../../editor/client/CodeEditor.tsx";
import { frontmatterFields } from "../../editor/client/frontmatterFields.ts";
import { isMarkdownDocument } from "../../editor/client/languages.ts";
import { leavePlace, MarkdownDocument, useCarriedPlace } from "../../editor/client/MarkdownDocument.tsx";
import { FieldForm } from "./FieldForm.tsx";
import { getPref, setPref } from "../prefs.ts";
import { fieldAtLine } from "./caretField.ts";
import { documentKey } from "../remember.ts";
import { EditorChrome, type WayBack } from "./EditorChrome.tsx";

/** The cookie pref that remembers the view last used, across every kind of file. Text until another
 * has been chosen: the file is what the editor always opened on. */
const VIEW_PREF = "corvi:file-editor-view";

type FileView = "form" | "text" | "view";

const preferredView = (): FileView => {
  const preferred = getPref(VIEW_PREF);
  return preferred === "form" || preferred === "view" ? preferred : "text";
};

export type EditorFile = {
  readonly id: string;
  readonly path: string;
  readonly problems?: readonly string[];
  /** Worth a look, never a reason it is not usable: what its harness does not act on. */
  readonly warnings?: readonly string[];
  /** Where the file came from; a harness editor uses it to find the matching resolved view. */
  readonly scope?: "builtin" | "workspace" | "repository";
  readonly workspace?: string;
  readonly repository?: string;
};

/** What a kind's own form is given: the draft, its change, and the field being edited (for the
 * documentation panel to light). */
export type FormProps = {
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly onField: (name: string) => void;
};

export function FileEditor({
  file,
  draft,
  notice,
  saving = false,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  onOpenPath,
  back,
  documentName,
  placeholder,
  docsKey,
  Docs,
  fields,
  form,
  aside,
  extras,
  pathShown = false,
}: {
  file: EditorFile;
  /** The text as written so far. */
  draft: string;
  /** What the last save or delete said, while it lasts. */
  notice: string | null;
  /** A save is on its way. */
  saving?: boolean;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  /** Open the file at a path beside this one's: where a link in the document leads. */
  onOpenPath: (path: string) => void;
  back: WayBack | undefined;
  /** The remembered-document name, so two kinds of file keep separate scroll positions. */
  documentName: string;
  placeholder: string;
  /** The cookie pref that remembers whether the panel is open. */
  docsKey: string;
  Docs: ComponentType<{ highlight?: string; file: EditorFile; draft: string }>;
  /** The kind's fields: the form's controls and the text editor's completion and lint. */
  fields: readonly FieldSpec[];
  /** The kind's own form, in place of one control per field. */
  form?: (props: FormProps) => JSX.Element;
  /** Beside the form or text, on the left: a kind's navigator. */
  aside?: JSX.Element;
  /** What the kind has beside its text, between the file's name and its editor. */
  extras?: JSX.Element;
  /** The host shows the file's path already: it is not said again here. */
  pathShown?: boolean;
}): JSX.Element {
  const [caret, setCaret] = useState(1);
  const [docs, setDocs] = useState<boolean>(() => getPref(docsKey) !== "closed");
  const [chosen, setChosen] = useState<FileView>(preferredView);
  // A script's body is code: it has no View, and one chosen for another kind is its Text here.
  const readable = isMarkdownDocument(file.path);
  const view = chosen === "view" && !readable ? "text" : chosen;
  const [formField, setFormField] = useState<string | undefined>(undefined);
  const textExtensions = useMemo(() => [frontmatterFields(fields)], [fields]);
  const problems = file.problems ?? [];
  const warnings = file.warnings ?? [];
  const separator = pathShown ? "" : " — ";
  const place = useCarriedPlace();
  const choose = (next: FileView): void => {
    if (next === view) return;
    leavePlace(place);
    setChosen(next);
    // A new text view's caret starts on line 1, or says where else it is put.
    setCaret(1);
    setPref(VIEW_PREF, next);
  };
  const source = {
    value: draft,
    onChange: onDraft,
    onCaret: setCaret,
    remember: documentKey(documentName, file.path),
    placeholder,
    extensions: textExtensions,
  };
  return (
    <>
      <EditorChrome
        title={file.id}
        notice={notice}
        saving={saving}
        back={back}
        onCancel={onCancel}
        onSave={onSave}
        {...(onDelete === undefined ? {} : { onDelete })}
      >
        <span className="view-switch" role="group" aria-label="editor view">
          <button aria-pressed={view === "form"} onClick={() => choose("form")}>
            Form
          </button>
          <button aria-pressed={view === "text"} onClick={() => choose("text")}>
            Text
          </button>
          {readable && (
            <button aria-pressed={view === "view"} onClick={() => choose("view")}>
              View
            </button>
          )}
        </span>
        <button
          title={docs ? "close the field documentation" : "open the field documentation"}
          onClick={() => {
            setDocs(!docs);
            setPref(docsKey, docs ? "closed" : "open");
          }}
        >
          {docs ? "Hide docs" : "Show docs"}
        </button>
      </EditorChrome>
      {(!pathShown || problems.length > 0 || warnings.length > 0) && (
        <p className="hint">
          {!pathShown && <code>{file.path}</code>}
          {problems.length > 0 && (
            <>
              {separator}
              {problems.join("; ")}
            </>
          )}
          {warnings.length > 0 && (
            <span className="file-editor-warnings">
              {problems.length > 0 ? " — " : separator}
              {warnings.join("; ")}
            </span>
          )}
        </p>
      )}
      {extras}
      <div className="file-editor-body">
        {aside}
        {view === "form" ? (
          form !== undefined ? (
            form({ text: draft, onText: onDraft, onField: setFormField })
          ) : (
            <FieldForm specs={fields} text={draft} onText={onDraft} onField={setFormField} />
          )
        ) : readable ? (
          <MarkdownDocument
            mode={view === "view" ? "view" : "edit"}
            choose={(mode) => choose(mode === "view" ? "view" : "text")}
            place={place}
            files={{ from: file.path, onOpen: onOpenPath }}
            {...source}
          />
        ) : (
          <MarkdownEditor fill {...source} />
        )}
        {docs && (
          <Docs
            highlight={view === "form" ? formField : view === "text" ? fieldAtLine(draft, caret) : undefined}
            file={file}
            draft={draft}
          />
        )}
      </div>
    </>
  );
}
