/** The chrome of a page that edits one file: the file's name, what the last save or delete said,
 * the editor's own view controls, then Cancel, Save and Delete — one row for every file editor
 * (`FileEditor`, the workflow template's), so they cannot drift apart.
 *
 * The title is a name somebody else wrote: it truncates rather than pushing Save and Delete off the
 * row (`.editor-chrome`, `app-root/styles/files-settings.css`). */
import type { JSX, ReactNode } from "react";

import { PageChrome } from "./PageChrome.tsx";

/** The way back to the file this one was opened from, when it was. */
export type WayBack = { readonly label: string; readonly onBack: () => void };

export function EditorChrome({
  title,
  notice,
  saving = false,
  back,
  children,
  onCancel,
  onSave,
  onDelete,
}: {
  /** The file's name. */
  readonly title: string;
  /** What the last save or delete said, while it lasts. */
  readonly notice: string | null;
  /** A save is on its way: nothing that would race it can be pressed. */
  readonly saving?: boolean;
  readonly back?: WayBack | undefined;
  /** The editor's view controls (Form/Text, Graph/YAML, the documentation toggle), before Cancel. */
  readonly children?: ReactNode;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  /** Absent where the file is deleted elsewhere (the Files tab's heading). */
  readonly onDelete?: () => void;
}): JSX.Element {
  return (
    <PageChrome title={title} className="editor-chrome">
      <span className="spacer" />
      {notice && <span className="summary">{notice}</span>}
      {back && (
        <button
          type="button"
          title="save or keep these changes first, then open it again"
          onClick={back.onBack}
        >
          Back to {back.label}
        </button>
      )}
      {children}
      <button onClick={onCancel} disabled={saving}>
        Cancel
      </button>
      <button className="create" onClick={onSave} disabled={saving}>
        {saving ? "Saving…" : "Save"}
      </button>
      {onDelete && (
        <button onClick={onDelete} disabled={saving}>
          Delete
        </button>
      )}
    </PageChrome>
  );
}
