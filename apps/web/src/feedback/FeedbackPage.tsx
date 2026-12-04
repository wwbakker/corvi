/**
 * The Feedback page: log issues, improvements and ideas for the selected workspace, filter and
 * triage them, edit their details and metadata, attach screenshots, and turn an entry into an
 * idea change.
 */
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type JSX,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FeedbackEntryDto, FeedbackKind, FeedbackStatus } from "@corvi/contracts/feedback";
import type { Change } from "../app-root/api.ts";
import { useServerEvent } from "../app-root/events.ts";
import { moment } from "../app-root/moment.ts";
import { sourceOf, useWorkspaceClient, useWorkspaceSource } from "../app-root/sources/sources.ts";
import { clipboardFileName } from "../terminals/client/payload.ts";

export type FeedbackPageProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  /** The changes in the selected workspace, for the optional change picker. */
  readonly changes: readonly Change[];
  /** Open a change (the link an entry gets after it is converted). */
  readonly onOpenChange: (source: string, changeId: string) => void;
};

type QueuedImage = {
  readonly id: string;
  readonly name: string;
  readonly blob: Blob;
  readonly previewUrl: string;
};

const KINDS: readonly FeedbackKind[] = ["issue", "improvement", "idea"];
const STATUSES: readonly FeedbackStatus[] = ["open", "done", "dismissed"];

const relativeTime = (iso: string): string => {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return moment(iso);
};

const parseTags = (raw: string): string[] => [
  ...new Set(
    raw
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ""),
  ),
];

const parseLines = (raw: string): string[] =>
  raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

const imageFilesFrom = (list: FileList | readonly File[]): { name: string; blob: Blob }[] =>
  Array.from(list)
    .filter(
      (file) => file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(file.name),
    )
    .map((file) => ({
      name: file.name || clipboardFileName(file.type || "image/png", new Date()),
      blob: file,
    }));

const pastedImagesFrom = (event: ClipboardEvent): { name: string; blob: Blob }[] => {
  const files: { name: string; blob: Blob }[] = [];
  for (const item of Array.from(event.clipboardData.items)) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const name =
      file.name && file.name !== "image.png" ? file.name : clipboardFileName(file.type, new Date());
    files.push({ name, blob: file });
  }
  return files;
};

const imageUrlFor = (source: string, workspace: string | undefined, id: string, name: string): string => {
  const base = sourceOf(source).baseUrl;
  const query = workspace ? `?workspace=${encodeURIComponent(workspace)}` : "";
  return `${base}/api/feedback/${encodeURIComponent(id)}/images/${encodeURIComponent(name)}${query}`;
};

export function FeedbackPage({ workspace, changes, onOpenChange }: FeedbackPageProps): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const target = useMemo(() => (workspace ? { workspace } : undefined), [workspace]);

  const [entries, setEntries] = useState<readonly FeedbackEntryDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters: open by default, newest first (the server's order).
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | "all">("open");
  const [kindFilter, setKindFilter] = useState<FeedbackKind | "all">("all");
  const [tagFilter, setTagFilter] = useState<string>("");

  // Selected entry for the detail panel.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // New-entry form state.
  const [newDescription, setNewDescription] = useState("");
  const [newKind, setNewKind] = useState<FeedbackKind>("idea");
  const [newDetails, setNewDetails] = useState("");
  const [newTags, setNewTags] = useState("");
  const [newChange, setNewChange] = useState("");
  const [queuedImages, setQueuedImages] = useState<QueuedImage[]>([]);
  const [formDragOver, setFormDragOver] = useState(false);
  const [creating, setCreating] = useState(false);
  const newFileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    client.feedback
      .list(target)
      .then(({ entries: list }) => {
        setEntries(list);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [client, target]);

  useEffect(() => {
    load();
  }, [load]);

  // Live refresh when an agent or another tab writes feedback.
  useServerEvent(
    "feedback",
    useCallback(() => {
      if (source === "") load();
    }, [source, load]),
  );
  useServerEvent(
    "source",
    useCallback(
      (raw) => {
        if (source === "") return;
        try {
          const envelope = JSON.parse(raw) as { source?: string; event?: string };
          if (envelope.source === source && envelope.event === "feedback") load();
        } catch {
          // ignore malformed envelope
        }
      },
      [source, load],
    ),
  );

  // Clean up object URLs on unmount.
  const queuedRef = useRef(queuedImages);
  queuedRef.current = queuedImages;
  useEffect(
    () => () => {
      for (const img of queuedRef.current) URL.revokeObjectURL(img.previewUrl);
    },
    [],
  );

  const enqueueImages = (files: readonly { name: string; blob: Blob }[]): void => {
    if (files.length === 0) return;
    setQueuedImages((prev) => [
      ...prev,
      ...files.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        blob: file.blob,
        previewUrl: URL.createObjectURL(file.blob),
      })),
    ]);
  };

  const removeQueuedImage = (id: string): void => {
    setQueuedImages((prev) => {
      const removed = prev.find((img) => img.id === id);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((img) => img.id !== id);
    });
  };

  const handleCreate = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const description = newDescription.trim();
    if (!description || creating) return;
    setCreating(true);
    setError(null);
    try {
      let created = await client.feedback.create(
        {
          description,
          source: "user",
          kind: newKind,
          ...(newDetails.trim() ? { details: newDetails.trim() } : {}),
          ...(parseTags(newTags).length ? { tags: parseTags(newTags) } : {}),
          ...(newChange ? { change: newChange } : {}),
        },
        target,
      );
      for (const image of queuedImages) {
        created = await client.feedback.uploadImage(created.id, image.name, image.blob, target);
      }
      for (const image of queuedImages) URL.revokeObjectURL(image.previewUrl);
      setNewDescription("");
      setNewKind("idea");
      setNewDetails("");
      setNewTags("");
      setNewChange("");
      setQueuedImages([]);
      setEntries((prev) => [created, ...(prev ?? []).filter((one) => one.id !== created.id)]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries ?? []) {
      for (const tag of entry.tags) set.add(tag);
    }
    return [...set].sort();
  }, [entries]);

  const filtered = useMemo(
    () =>
      (entries ?? []).filter((entry) => {
        if (statusFilter !== "all" && entry.status !== statusFilter) return false;
        if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
        if (tagFilter && !entry.tags.includes(tagFilter)) return false;
        return true;
      }),
    [entries, statusFilter, kindFilter, tagFilter],
  );

  const selected = useMemo(
    () => (entries ?? []).find((entry) => entry.id === selectedId) ?? null,
    [entries, selectedId],
  );

  const replaceEntry = useCallback((updated: FeedbackEntryDto) => {
    setEntries((prev) => (prev ?? []).map((one) => (one.id === updated.id ? updated : one)));
  }, []);

  const removeEntry = useCallback((id: string) => {
    setEntries((prev) => (prev ?? []).filter((one) => one.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  const onFormPaste = (event: ClipboardEvent): void => {
    const files = pastedImagesFrom(event);
    if (files.length === 0) return;
    event.preventDefault();
    enqueueImages(files);
  };

  const onFormDrop = (event: DragEvent): void => {
    event.preventDefault();
    setFormDragOver(false);
    const files = imageFilesFrom(event.dataTransfer.files);
    if (files.length > 0) enqueueImages(files);
  };

  return (
    <div className="page feedback-page">
      <section className="widget feedback-form-card">
        <h3>New feedback</h3>
        {error && <div className="error-banner">{error}</div>}
        <form
          className={`feedback-form${formDragOver ? " drag-over" : ""}`}
          onSubmit={(e) => void handleCreate(e)}
          onPaste={onFormPaste}
          onDragOver={(e) => {
            e.preventDefault();
            setFormDragOver(true);
          }}
          onDragLeave={() => setFormDragOver(false)}
          onDrop={onFormDrop}
        >
          <div className="feedback-form-top">
            <input
              type="text"
              className="feedback-description-input"
              placeholder="What went wrong or could be better?"
              aria-label="Description"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              required
            />
            <select
              aria-label="Kind"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as FeedbackKind)}
            >
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
            <button type="submit" className="primary" disabled={creating || !newDescription.trim()}>
              {creating ? "Adding…" : "Add"}
            </button>
          </div>
          <textarea
            className="feedback-details-input"
            rows={2}
            placeholder="Details or examples (optional Markdown — paste or drop screenshots anywhere in this form)"
            aria-label="Details"
            value={newDetails}
            onChange={(e) => setNewDetails(e.target.value)}
          />
          <div className="feedback-form-meta">
            <input
              type="text"
              placeholder="Tags (comma-separated)"
              aria-label="Tags"
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
            />
            <select aria-label="Change" value={newChange} onChange={(e) => setNewChange(e.target.value)}>
              <option value="">No change</option>
              {changes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title ? `${c.title} (${c.id})` : c.id}
                </option>
              ))}
            </select>
            <input
              ref={newFileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) enqueueImages(imageFilesFrom(e.target.files));
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => newFileInputRef.current?.click()}>
              Attach image
            </button>
          </div>
          {queuedImages.length > 0 && (
            <div className="feedback-thumbs">
              {queuedImages.map((img) => (
                <div key={img.id} className="feedback-thumb">
                  <img src={img.previewUrl} alt={img.name} />
                  <span className="feedback-thumb-name">{img.name}</span>
                  <button
                    type="button"
                    className="feedback-thumb-remove"
                    aria-label={`Remove ${img.name}`}
                    onClick={() => removeQueuedImage(img.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </form>
      </section>

      <div className={`feedback-body${selected ? " with-detail" : ""}`}>
        <section className="widget feedback-list-card">
          <div className="feedback-filters">
            <div className="feedback-filter-group" role="group" aria-label="Status filter">
              {(["open", "done", "dismissed", "all"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  className={statusFilter === status ? "active" : undefined}
                  onClick={() => setStatusFilter(status)}
                >
                  {status}
                </button>
              ))}
            </div>
            <select
              aria-label="Filter by kind"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as FeedbackKind | "all")}
            >
              <option value="all">All kinds</option>
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
            {allTags.length > 0 && (
              <select
                aria-label="Filter by tag"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
              >
                <option value="">All tags</option>
                {allTags.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            )}
            <span className="spacer" />
            <span className="summary">
              {entries === null ? "loading…" : `${filtered.length} of ${entries.length}`}
            </span>
          </div>

          {entries !== null && filtered.length === 0 ? (
            <p className="hint feedback-empty">
              {entries.length === 0 ? "No feedback entries yet." : "No entries match these filters."}
            </p>
          ) : (
            <div className="feedback-list">
              {filtered.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`feedback-row${selectedId === entry.id ? " current" : ""}`}
                  onClick={() => setSelectedId(selectedId === entry.id ? null : entry.id)}
                >
                  <span className={`tag feedback-kind-${entry.kind}`}>{entry.kind}</span>
                  <span className="feedback-row-desc">{entry.description}</span>
                  <span className="feedback-row-tags">
                    {entry.tags.map((tag) => (
                      <span key={tag} className="tag">
                        {tag}
                      </span>
                    ))}
                    {entry.convertedTo && (
                      <span className="tag feedback-converted-tag">→ {entry.convertedTo}</span>
                    )}
                  </span>
                  <span className={`feedback-source feedback-source-${entry.source}`}>{entry.source}</span>
                  <span className="feedback-time" title={moment(entry.createdAt)}>
                    {relativeTime(entry.createdAt)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {selected && (
          <FeedbackDetail
            key={selected.id}
            entry={selected}
            source={source}
            workspace={workspace}
            onUpdated={replaceEntry}
            onDeleted={removeEntry}
            onClose={() => setSelectedId(null)}
            onOpenChange={(changeId) => onOpenChange(source, changeId)}
          />
        )}
      </div>
    </div>
  );
}

type FeedbackDetailProps = {
  readonly entry: FeedbackEntryDto;
  readonly source: string;
  readonly workspace?: string;
  readonly onUpdated: (entry: FeedbackEntryDto) => void;
  readonly onDeleted: (id: string) => void;
  readonly onClose: () => void;
  readonly onOpenChange: (changeId: string) => void;
};

function FeedbackDetail({
  entry,
  source,
  workspace,
  onUpdated,
  onDeleted,
  onClose,
  onOpenChange,
}: FeedbackDetailProps): JSX.Element {
  const client = useWorkspaceClient();
  const target = useMemo(() => (workspace ? { workspace } : undefined), [workspace]);

  const [description, setDescription] = useState(entry.description);
  const [kind, setKind] = useState<FeedbackKind>(entry.kind);
  const [status, setStatus] = useState<FeedbackStatus>(entry.status);
  const [details, setDetails] = useState(entry.details ?? "");
  const [tags, setTags] = useState(entry.tags.join(", "));
  const [machine, setMachine] = useState(entry.metadata.machine ?? "");
  const [changeId, setChangeId] = useState(entry.metadata.changeId ?? "");
  const [repositories, setRepositories] = useState(entry.metadata.repositories.join("\n"));
  const [harness, setHarness] = useState(entry.metadata.harness ?? "");
  const [agent, setAgent] = useState(entry.metadata.agent ?? "");
  const [sessionName, setSessionName] = useState(entry.metadata.sessionName ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Keep status synced if updated externally.
  useEffect(() => {
    setStatus(entry.status);
  }, [entry.status]);

  const save = async (): Promise<void> => {
    if (!description.trim()) {
      setError("Description is required.");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const updated = await client.feedback.update(
        entry.id,
        {
          description: description.trim(),
          kind,
          status,
          details: details.trim() ? details.trim() : null,
          tags: parseTags(tags),
          metadata: {
            machine: machine.trim() || null,
            changeId: changeId.trim() || null,
            repositories: parseLines(repositories),
            harness: harness.trim() || null,
            agent: agent.trim() || null,
            sessionName: sessionName.trim() || null,
          },
        },
        target,
      );
      onUpdated(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const changeStatus = async (next: FeedbackStatus): Promise<void> => {
    setStatus(next);
    setBusy("status");
    setError(null);
    try {
      const updated = await client.feedback.update(entry.id, { status: next }, target);
      onUpdated(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const convert = async (): Promise<void> => {
    setBusy("convert");
    setError(null);
    try {
      const result = await client.feedback.convert(entry.id, target);
      onUpdated(result.entry);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (): Promise<void> => {
    if (!window.confirm("Delete this feedback entry and its images permanently?")) return;
    setBusy("delete");
    setError(null);
    try {
      await client.feedback.delete(entry.id, target);
      onDeleted(entry.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const uploadFiles = async (files: readonly { name: string; blob: Blob }[]): Promise<void> => {
    if (files.length === 0) return;
    setBusy("upload");
    setError(null);
    try {
      let current = entry;
      for (const file of files) {
        current = await client.feedback.uploadImage(entry.id, file.name, file.blob, target);
      }
      onUpdated(current);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const removeImage = async (name: string): Promise<void> => {
    setBusy(`image:${name}`);
    setError(null);
    try {
      const updated = await client.feedback.deleteImage(entry.id, name, target);
      onUpdated(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className={`widget feedback-detail${dragOver ? " drag-over" : ""}`}
      aria-label="Feedback details"
      onPaste={(e) => {
        const files = pastedImagesFrom(e);
        if (files.length === 0) return;
        e.preventDefault();
        void uploadFiles(files);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void uploadFiles(imageFilesFrom(e.dataTransfer.files));
      }}
    >
      <div className="feedback-detail-head">
        <h3>
          {entry.id}
          <span className="summary">
            {entry.source} · {moment(entry.createdAt)}
          </span>
        </h3>
        <button type="button" onClick={onClose} aria-label="Close detail">
          Close
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="feedback-detail-actions">
        <div className="feedback-filter-group" role="group" aria-label="Status">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className={status === s ? "active" : undefined}
              disabled={busy !== null}
              onClick={() => void changeStatus(s)}
            >
              {s}
            </button>
          ))}
        </div>
        <span className="spacer" />
        {entry.convertedTo ? (
          <button type="button" onClick={() => onOpenChange(entry.convertedTo!)}>
            Open change {entry.convertedTo}
          </button>
        ) : (
          <button type="button" disabled={busy !== null} onClick={() => void convert()}>
            {busy === "convert" ? "Converting…" : "Convert to change"}
          </button>
        )}
        <button type="button" className="danger" disabled={busy !== null} onClick={() => void remove()}>
          {busy === "delete" ? "Deleting…" : "Delete"}
        </button>
      </div>

      <div className="feedback-detail-fields">
        <label>
          <span>Description</span>
          <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        <div className="feedback-field-row">
          <label>
            <span>Kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as FeedbackKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Tags</span>
            <input
              type="text"
              placeholder="comma-separated"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </label>
        </div>

        <label>
          <span>Details / examples (Markdown)</span>
          <textarea rows={5} value={details} onChange={(e) => setDetails(e.target.value)} />
        </label>

        <div className="feedback-images-section">
          <div className="feedback-images-head">
            <span>Images ({entry.images.length})</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) void uploadFiles(imageFilesFrom(e.target.files));
                e.target.value = "";
              }}
            />
            <button type="button" disabled={busy !== null} onClick={() => fileInputRef.current?.click()}>
              {busy === "upload" ? "Uploading…" : "Add image"}
            </button>
          </div>
          {entry.images.length > 0 && (
            <div className="feedback-thumbs">
              {entry.images.map((name) => {
                const url = imageUrlFor(source, workspace, entry.id, name);
                return (
                  <div key={name} className="feedback-thumb">
                    <a href={url} target="_blank" rel="noreferrer">
                      <img src={url} alt={name} />
                    </a>
                    <span className="feedback-thumb-name">{name}</span>
                    <button
                      type="button"
                      className="feedback-thumb-remove"
                      aria-label={`Delete ${name}`}
                      disabled={busy !== null}
                      onClick={() => void removeImage(name)}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <details className="feedback-metadata">
          <summary>Metadata</summary>
          <div className="feedback-metadata-grid">
            <label>
              <span>Workspace</span>
              <input type="text" value={entry.metadata.workspace} disabled />
            </label>
            <label>
              <span>Machine</span>
              <input type="text" value={machine} onChange={(e) => setMachine(e.target.value)} />
            </label>
            <label>
              <span>Change</span>
              <input type="text" value={changeId} onChange={(e) => setChangeId(e.target.value)} />
            </label>
            <label>
              <span>Harness</span>
              <input type="text" value={harness} onChange={(e) => setHarness(e.target.value)} />
            </label>
            <label>
              <span>Agent</span>
              <input type="text" value={agent} onChange={(e) => setAgent(e.target.value)} />
            </label>
            <label>
              <span>Session</span>
              <input type="text" value={sessionName} onChange={(e) => setSessionName(e.target.value)} />
            </label>
          </div>
          <label className="feedback-repos-field">
            <span>Repositories (one path per line)</span>
            <textarea rows={2} value={repositories} onChange={(e) => setRepositories(e.target.value)} />
          </label>
        </details>

        <div className="feedback-save-row">
          <button type="button" className="primary" disabled={busy !== null} onClick={() => void save()}>
            {busy === "save" ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    </section>
  );
}
