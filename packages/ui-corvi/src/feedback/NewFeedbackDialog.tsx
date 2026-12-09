/**
 * The new-feedback dialog: write an issue, improvement or idea down without leaving the screen
 * you are on. Opened from the sidebar's bottom row and from the Feedback page's "New".
 */
import { type DragEvent, type JSX, type SyntheticEvent, useEffect, useRef, useState } from "react";
import type { FeedbackEntryDto, FeedbackKind } from "@corvi/contracts/feedback";
import type { Change, Selection } from "../app-root/api.ts";
import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useWorkspaceClient } from "../app-root/sources/sources.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import { useRecentRepositories } from "../workspace/client/RecentRepositories.tsx";
import { ReposField } from "../workspace/client/ReposField.tsx";
import { addRepository, patchRepository, removeRepository } from "../workspace/client/selections.ts";
import {
  type ImageFile,
  imageFilesFrom,
  KINDS,
  NEW_CHANGE_BRANCH,
  parseTags,
  pastedImagesFrom,
  repositoryFrom,
} from "./model.ts";

export type NewFeedbackDialogProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  /** The changes of that workspace, for the change picker. */
  readonly changes: readonly Change[];
  /** The change picked when the dialog opens: the one on screen, if any. */
  readonly initialChange?: string;
  /** The entry as written; a page listing entries adds it at once rather than at the next read. */
  readonly onCreated?: (entry: FeedbackEntryDto) => void;
  readonly onClose: () => void;
};

type QueuedImage = ImageFile & { readonly id: string; readonly previewUrl: string };

const repositoriesOf = (changes: readonly Change[], id: string): Selection[] =>
  (changes.find((c) => c.id === id)?.checkouts ?? []).map(repositoryFrom);

/** Mounted while it is open: every opening starts empty. Escape and Cancel close it unsaved. */
export function NewFeedbackDialog({
  workspace,
  changes,
  initialChange,
  onCreated,
  onClose,
}: NewFeedbackDialogProps): JSX.Element {
  const client = useWorkspaceClient();
  const recent = useRecentRepositories(workspace, client);
  const descriptionRef = useRef<HTMLInputElement>(null);
  // The dialog unmounts rather than closes, so the keyboard goes back to what opened it here:
  // the sidebar's button, the page's "New", or the terminal that had it. Read at the first render,
  // before the dialog takes the focus.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const ref = useDialog(true, descriptionRef);
  useEffect(
    () => () => {
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );

  const known = initialChange !== undefined && changes.some((c) => c.id === initialChange);
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<FeedbackKind>("idea");
  const [details, setDetails] = useState("");
  const [tags, setTags] = useState("");
  const [change, setChange] = useState(known ? initialChange : "");
  const [repos, setRepos] = useState<Selection[]>(() =>
    known ? repositoriesOf(changes, initialChange) : [],
  );
  // The repositories follow the picked change until they are edited; then they are yours.
  const [reposTouched, setReposTouched] = useState(false);
  // The change on screen, picked once the changes are known when they were not at opening —
  // unless a change was picked by hand meanwhile.
  const [changePicked, setChangePicked] = useState(known);
  useEffect(() => {
    if (changePicked || initialChange === undefined) return;
    if (!changes.some((c) => c.id === initialChange)) return;
    setChangePicked(true);
    setChange(initialChange);
    if (!reposTouched) setRepos(repositoriesOf(changes, initialChange));
  }, [changePicked, initialChange, changes, reposTouched]);
  const [images, setImages] = useState<QueuedImage[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const imagesRef = useRef(images);
  imagesRef.current = images;
  useEffect(
    () => () => {
      for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
    },
    [],
  );

  const enqueue = (files: readonly ImageFile[]): void => {
    if (files.length === 0) return;
    setImages((prev) => [
      ...prev,
      ...files.map((file) => ({
        ...file,
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        previewUrl: URL.createObjectURL(file.blob),
      })),
    ]);
  };

  const dequeue = (id: string): void =>
    setImages((prev) => {
      const removed = prev.find((image) => image.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((image) => image.id !== id);
    });

  const pickChange = (id: string): void => {
    setChangePicked(true);
    setChange(id);
    if (!reposTouched) setRepos(repositoriesOf(changes, id));
  };

  const editRepos = (next: Selection[]): void => {
    setReposTouched(true);
    setRepos(next);
  };

  const create = async (): Promise<void> => {
    const text = description.trim();
    if (!text || creating) return;
    setCreating(true);
    setError(null);
    try {
      let created = await client.feedback.create(
        {
          description: text,
          source: "user",
          kind,
          ...(details.trim() ? { details: details.trim() } : {}),
          ...(parseTags(tags).length ? { tags: parseTags(tags) } : {}),
          ...(change ? { change } : {}),
          repositories: repos,
        },
        workspace ? { workspace } : undefined,
      );
      // The images go where the entry went: with no workspace named, the picked change decided it.
      for (const image of images) {
        created = await client.feedback.uploadImage(created.id, image.name, image.blob, {
          workspace: created.metadata.workspace,
        });
      }
      onCreated?.(created);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  };

  useConfirmShortcut(ref, true, () => void create());

  // Events from a dialog opened inside this one (the repository editor) are that dialog's own.
  const fromNested = (event: SyntheticEvent): boolean =>
    event.target instanceof Element && event.target.closest("dialog") !== event.currentTarget;

  const onDrop = (event: DragEvent): void => {
    if (fromNested(event)) return;
    event.preventDefault();
    setDragOver(false);
    enqueue(imageFilesFrom(event.dataTransfer.files));
  };

  return (
    <dialog
      ref={ref}
      className={`feedback-dialog${dragOver ? " drag-over" : ""}`}
      aria-label="New feedback"
      onCancel={(event) => {
        // React carries a nested dialog's cancel up to this one: Escape in the repository editor
        // closes that editor only.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!creating) onClose();
      }}
      onPaste={(event) => {
        if (fromNested(event)) return;
        const files = pastedImagesFrom(event);
        if (files.length === 0) return;
        event.preventDefault();
        enqueue(files);
      }}
      onDragOver={(event) => {
        if (fromNested(event)) return;
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(event) => {
        // Leaving for one of its own fields is not leaving the dialog.
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <h3>New feedback</h3>
      {error && <div className="error-banner">{error}</div>}

      <div className="feedback-dialog-fields">
        <div className="feedback-field-row">
          <label>
            <span>Description</span>
            <input
              ref={descriptionRef}
              type="text"
              aria-label="Description"
              placeholder="What went wrong or could be better?"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                  e.preventDefault();
                  void create();
                }
              }}
            />
          </label>
          <label>
            <span>Kind</span>
            <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as FeedbackKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label>
          <span>Details / examples (Markdown)</span>
          <textarea
            aria-label="Details"
            rows={4}
            placeholder="Optional — paste or drop screenshots anywhere in this dialog"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
          />
        </label>

        <div className="feedback-field-row">
          <label>
            <span>Tags</span>
            <input
              type="text"
              aria-label="Tags"
              placeholder="comma-separated"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </label>
          <label>
            <span>Change</span>
            <select aria-label="Change" value={change} onChange={(e) => pickChange(e.target.value)}>
              <option value="">No change</option>
              {changes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title ? `${c.title} (${c.id})` : c.id}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="feedback-repos">
          <ReposField
            workspace={workspace}
            client={client}
            branchLabel={NEW_CHANGE_BRANCH}
            repos={repos}
            recent={recent}
            onAdd={(path) => editRepos(addRepository(repos, path))}
            onRemove={(path) => editRepos(removeRepository(repos, path))}
            onChange={(path, patch) => editRepos(patchRepository(repos, path, patch))}
          />
        </div>

        <div className="feedback-images-section">
          <div className="feedback-images-head">
            <span>Images ({images.length})</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) enqueue(imageFilesFrom(e.target.files));
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => fileInputRef.current?.click()}>
              Attach image
            </button>
          </div>
          {images.length > 0 && (
            <div className="feedback-thumbs">
              {images.map((image) => (
                <div key={image.id} className="feedback-thumb">
                  <img src={image.previewUrl} alt={image.name} />
                  <span className="feedback-thumb-name">{image.name}</span>
                  <button
                    type="button"
                    className="feedback-thumb-remove"
                    aria-label={`Remove ${image.name}`}
                    onClick={() => dequeue(image.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={creating}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={creating || !description.trim()}
          onClick={() => void create()}
        >
          {creating ? "Adding…" : "Add"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
