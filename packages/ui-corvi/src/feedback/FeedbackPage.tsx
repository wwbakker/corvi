/**
 * The Feedback page: the selected workspace's issues, improvements and ideas — filter and triage
 * and search them, write a new one ("New", the same dialog the sidebar opens), edit an entry's
 * details, metadata and repositories, attach screenshots, comment on it, merge others into it,
 * turn it into an idea change, or mark it for automated pickup. Its second tab has what the projects'
 * orchestrators, which pick the marked entries up, share (`OrchestratorPanel.tsx`).
 */
import type { EventNameDto } from "@corvi/contracts/events";
import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  FeedbackEntryDto,
  FeedbackKind,
  FeedbackMergeResultDto,
  FeedbackSource,
  FeedbackStatus,
} from "@corvi/contracts/feedback";
import type { Change, Entry, Selection } from "../app-root/api.ts";
import { useSourceEvents } from "../app-root/events.ts";
import { moment } from "../app-root/moment.ts";
import { sourceOf, useWorkspaceClient, useWorkspaceSource } from "../app-root/sources/sources.ts";
import { rememberedStartAgent, rememberStartAgent } from "../app-root/startAgentPref.ts";
import { useRecentRepositories } from "../workspace/client/RecentRepositories.tsx";
import { ReposField } from "../workspace/client/ReposField.tsx";
import { addRepository, patchRepository, removeRepository } from "../workspace/client/selections.ts";
import {
  imageFilesFrom,
  KINDS,
  matchesSearch,
  NEW_CHANGE_BRANCH,
  pastedImagesFrom,
  rememberedPickupWorkflow,
  rememberPickupWorkflow,
  STATUSES,
} from "./model.ts";
import {
  conflictingFields,
  discardEdits,
  editField,
  editsAfterSave,
  type FeedbackEdits,
  type FeedbackField,
  type FeedbackFields,
  formFields,
  labelOf,
  unsavedFields,
  updateFrom,
} from "./edits.ts";
import { MergeFeedbackDialog } from "./MergeFeedbackDialog.tsx";
import { CoverDialog } from "./CoverDialog.tsx";
import { NewFeedbackDialog } from "./NewFeedbackDialog.tsx";
import { OrchestratorPanel } from "./OrchestratorPanel.tsx";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";

const FEEDBACK_EVENTS: readonly EventNameDto[] = ["feedback"];
/** What moves which entries a project covers: the entries, and the projects' repositories. */
const COVER_EVENTS: readonly EventNameDto[] = ["feedback", "projects"];

/** A workflow template an entry's change can follow, as the wizard lists them. */
type WorkflowChoice = { readonly key: string; readonly label: string };

/** Why a marked entry stays where it is. */
const UNCOVERED = "No project has all of this entry's repositories, so no orchestrator picks it up.";

type FeedbackTab = "entries" | "orchestrator";

export type FeedbackPageProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  /** The changes in the selected workspace, for the optional change picker. */
  readonly changes: readonly Change[];
  /** Open a project's Orchestrator view, by the project's workspace on its own server. */
  readonly onOpenProject: (source: string, workspace: string, project: string) => void;
  /** Open a change: the one an entry was converted to, right after converting or later. */
  readonly onOpenChange: (source: string, changeId: string) => void;
};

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

const imageUrlFor = (source: string, workspace: string | undefined, id: string, name: string): string => {
  const base = sourceOf(source).baseUrl;
  const query = workspace ? `?workspace=${encodeURIComponent(workspace)}` : "";
  return `${base}/api/feedback/${encodeURIComponent(id)}/images/${encodeURIComponent(name)}${query}`;
};

export function FeedbackPage({
  workspace,
  changes,
  onOpenProject,
  onOpenChange,
}: FeedbackPageProps): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  // Read here rather than in the detail, which starts over for every entry opened.
  const recent = useRecentRepositories(workspace, client);
  const target = useMemo(() => (workspace ? { workspace } : undefined), [workspace]);

  const [entries, setEntries] = useState<readonly FeedbackEntryDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters: open by default, newest first (the server's order).
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | "all">("open");
  const [kindFilter, setKindFilter] = useState<FeedbackKind | "all">("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [pickupFilter, setPickupFilter] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<FeedbackSource | "all">("all");
  const [search, setSearch] = useState("");

  const [tab, setTab] = useState<FeedbackTab>("entries");
  // Mounted on its first visit and only hidden afterwards, so what it read is there at once.
  const [orchestratorOpened, setOrchestratorOpened] = useState(false);

  // The workflow templates an entry's change can follow, for the pickup select.
  const [workflows, setWorkflows] = useState<readonly WorkflowChoice[]>([]);
  useEffect(() => {
    let alive = true;
    client.wizard
      .spec(workspace)
      .then((found) => {
        if (alive) setWorkflows((found.workflows ?? []).map(({ key, label }) => ({ key, label })));
      })
      .catch(() => {}); // the select then offers only what an entry already names
    return () => {
      alive = false;
    };
  }, [client, workspace]);

  // Selected entry for the detail panel.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // The new-entry dialog, mounted while it is open.
  const [creating, setCreating] = useState(false);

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
  useSourceEvents(source, FEEDBACK_EVENTS, load);

  // The marked entries nobody picks up: no project has all of their repositories.
  const [uncovered, setUncovered] = useState<ReadonlySet<string>>(new Set());
  const loadCover = useCallback(() => {
    client.orchestrator
      .overview(workspace)
      .then((overview) => setUncovered(new Set(overview.uncovered)))
      .catch(() => {}); // a mark on the entries: the list stands without it
  }, [client, workspace]);
  useEffect(loadCover, [loadCover]);
  useSourceEvents(source, COVER_EVENTS, loadCover);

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
        if (pickupFilter && entry.pickup === undefined) return false;
        if (sourceFilter !== "all" && entry.source !== sourceFilter) return false;
        return matchesSearch(entry, search);
      }),
    [entries, statusFilter, kindFilter, tagFilter, pickupFilter, sourceFilter, search],
  );

  const selected = useMemo(
    () => (entries ?? []).find((entry) => entry.id === selectedId) ?? null,
    [entries, selectedId],
  );

  const replaceEntry = useCallback((updated: FeedbackEntryDto) => {
    setEntries((prev) => (prev ?? []).map((one) => (one.id === updated.id ? updated : one)));
  }, []);

  // The target as it is now; the entries merged into it changed too, so the list is read again.
  const mergedEntries = useCallback(
    (result: FeedbackMergeResultDto) => {
      replaceEntry(result.entry);
      load();
    },
    [replaceEntry, load],
  );

  const removeEntry = useCallback((id: string) => {
    setEntries((prev) => (prev ?? []).filter((one) => one.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  return (
    <div className="page feedback-page">
      <PageChrome
        title="Feedback"
        tabs={
          <nav className="tabs feedback-tabs" aria-label="Feedback">
            {(["entries", "orchestrator"] as const).map((one) => (
              <button
                key={one}
                type="button"
                className={tab === one ? "tab current" : "tab"}
                aria-current={tab === one ? "page" : undefined}
                onClick={() => {
                  setTab(one);
                  if (one === "orchestrator") setOrchestratorOpened(true);
                }}
              >
                {one === "entries" ? "Entries" : "Orchestrator"}
              </button>
            ))}
          </nav>
        }
      />
      {error && <div className="error-banner">{error}</div>}
      {orchestratorOpened && (
        <div hidden={tab !== "orchestrator"}>
          <OrchestratorPanel
            workspace={workspace}
            visible={tab === "orchestrator"}
            onOpenProject={(of, project) => onOpenProject(source, of, project)}
          />
        </div>
      )}
      <div className={`feedback-body${selected ? " with-detail" : ""}`} hidden={tab !== "entries"}>
        <section className="widget feedback-list-card">
          <div className="feedback-list-head">
            <div className="feedback-filters">
              <input
                type="search"
                className="feedback-search"
                aria-label="Search feedback"
                placeholder="Search…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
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
              <select
                aria-label="Filter by source"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value as FeedbackSource | "all")}
              >
                <option value="all">All sources</option>
                <option value="agent">agent</option>
                <option value="user">user</option>
              </select>
              <label className="feedback-pickup-filter">
                <input
                  type="checkbox"
                  checked={pickupFilter}
                  onChange={(e) => setPickupFilter(e.target.checked)}
                />
                <span>Automated pickup</span>
              </label>
            </div>
            {/* The list's own end: how many show, and "New" — at the top right however the
                filters wrap. */}
            <div className="feedback-list-head-end">
              <span className="summary">
                {entries === null ? "loading…" : `${filtered.length} of ${entries.length}`}
              </span>
              <button type="button" className="primary" onClick={() => setCreating(true)}>
                New
              </button>
            </div>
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
                    {entry.pickup && !entry.convertedTo && (
                      <span className="tag feedback-pickup-tag" title={`Workflow: ${entry.pickup.workflow}`}>
                        pickup
                      </span>
                    )}
                    {uncovered.has(entry.id) && (
                      <span className="tag feedback-uncovered-tag" title={UNCOVERED}>
                        no project
                      </span>
                    )}
                    {entry.convertedTo && (
                      <span className="tag feedback-converted-tag">→ {entry.convertedTo}</span>
                    )}
                    {entry.mergedInto && (
                      <span className="tag feedback-merged-tag">merged → {entry.mergedInto}</span>
                    )}
                    {(entry.comments ?? []).length > 0 && (
                      <span className="tag feedback-comments-tag">
                        {(entry.comments ?? []).length === 1
                          ? "1 comment"
                          : `${(entry.comments ?? []).length} comments`}
                      </span>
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
            entries={entries ?? []}
            source={source}
            workspace={workspace}
            workflows={workflows}
            uncovered={uncovered.has(selected.id)}
            recent={recent}
            onUpdated={replaceEntry}
            onMerged={mergedEntries}
            onSelect={setSelectedId}
            onDeleted={removeEntry}
            onClose={() => setSelectedId(null)}
            onOpenChange={(changeId) => onOpenChange(source, changeId)}
          />
        )}
      </div>

      {creating && (
        <NewFeedbackDialog
          workspace={workspace}
          changes={changes}
          // The entry may belong to another workspace (a change picked under "All work"), so the list
          // is read again rather than added to.
          onCreated={load}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}

type FeedbackDetailProps = {
  readonly entry: FeedbackEntryDto;
  /** Every entry of the workspace: what the merge dialog offers. */
  readonly entries: readonly FeedbackEntryDto[];
  readonly source: string;
  readonly workspace?: string;
  /** The workflow templates a picked-up entry's change can follow. */
  readonly workflows: readonly WorkflowChoice[];
  /** It is marked for pickup, and no project's orchestrator will pick it up. */
  readonly uncovered: boolean;
  /** The repositories recent changes used, offered under the repositories field. */
  readonly recent: readonly Entry[];
  readonly onUpdated: (entry: FeedbackEntryDto) => void;
  readonly onMerged: (result: FeedbackMergeResultDto) => void;
  /** Show another entry in the panel: the one this was merged into. */
  readonly onSelect: (id: string) => void;
  readonly onDeleted: (id: string) => void;
  readonly onClose: () => void;
  readonly onOpenChange: (changeId: string) => void;
};

function FeedbackDetail({
  entry,
  entries,
  source,
  workspace,
  workflows,
  uncovered,
  recent,
  onUpdated,
  onMerged,
  onSelect,
  onDeleted,
  onClose,
  onOpenChange,
}: FeedbackDetailProps): JSX.Element {
  const client = useWorkspaceClient();
  const target = useMemo(() => (workspace ? { workspace } : undefined), [workspace]);

  const [edits, setEdits] = useState<FeedbackEdits>({});
  const form = formFields(entry, edits);
  const unsaved = unsavedFields(entry, edits);
  const conflicts = conflictingFields(entry, edits);
  const edit = <Field extends FeedbackField>(field: Field, value: FeedbackFields[Field]): void =>
    setEdits((before) => editField(entry, before, field, value));
  const editRepositories = (next: (repositories: readonly Selection[]) => Selection[]): void =>
    setEdits((before) =>
      editField(entry, before, "repositories", next(formFields(entry, before).repositories)),
    );

  const [status, setStatus] = useState<FeedbackStatus>(entry.status);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [merging, setMerging] = useState(false);
  const [covering, setCovering] = useState(false);
  const [startAgent, setStartAgent] = useState(() => rememberedStartAgent("convert", workspace));
  const [comment, setComment] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Keep status synced if updated externally.
  useEffect(() => {
    setStatus(entry.status);
  }, [entry.status]);

  const save = async (): Promise<void> => {
    if (!form.description.trim()) {
      setError("Description is required.");
      return;
    }
    if (form.pickup.marked && form.pickup.workflow === "") {
      setError("Automated pickup needs a workflow: pick the one the change should follow.");
      return;
    }
    if (form.pickup.marked && form.repositories.length === 0) {
      setError("Automated pickup needs a repository: the change's agent works in its checkout.");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const updated = await client.feedback.update(entry.id, updateFrom(entry, edits), target);
      setEdits((now) => editsAfterSave(now, edits, updated));
      onUpdated(updated);
      if (updated.pickup !== undefined) rememberPickupWorkflow(workspace, updated.pickup.workflow);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  /** Turn automated pickup on or off. On, with no workflow chosen yet, it proposes the one last
   * saved with pickup in this workspace, while that one is still offered. */
  const togglePickup = (on: boolean): void => {
    const remembered = on && form.pickup.workflow === "" ? rememberedPickupWorkflow(workspace) : null;
    const proposed = workflows.some((one) => one.key === remembered) ? remembered : null;
    edit("pickup", { marked: on, workflow: proposed ?? form.pickup.workflow });
  };

  const addComment = async (): Promise<void> => {
    if (!comment.trim() || busy !== null) return;
    setBusy("comment");
    setError(null);
    try {
      const updated = await client.feedback.comment(
        entry.id,
        { text: comment.trim(), source: "user" },
        target,
      );
      onUpdated(updated);
      setComment("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const removeComment = async (commentId: string): Promise<void> => {
    setBusy(`comment:${commentId}`);
    setError(null);
    try {
      onUpdated(await client.feedback.deleteComment(entry.id, commentId, target));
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
      setStatus(entry.status);
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const convert = async (): Promise<void> => {
    setBusy("convert");
    setError(null);
    try {
      rememberStartAgent("convert", workspace, startAgent);
      const result = await client.feedback.convert(entry.id, startAgent ? { startAgent: true } : {}, target);
      onUpdated(result.entry);
      if (result.agentProblem !== undefined) {
        // The change is made all the same: stay, so the reason is read; its button opens it.
        setError(
          `The change ${result.changeId} was made, but its agent did not start: ${result.agentProblem}`,
        );
        setBusy(null);
        return;
      }
      onOpenChange(result.changeId);
    } catch (e) {
      setError((e as Error).message);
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

      {entry.mergedInto && (
        <p className="hint feedback-merged-note">
          Merged into{" "}
          <button type="button" className="link" onClick={() => onSelect(entry.mergedInto!)}>
            {entry.mergedInto}
          </button>
          : its content lives on there.
        </p>
      )}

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
        {entry.convertedTo === undefined && entry.mergedInto === undefined && (
          <button type="button" disabled={busy !== null} onClick={() => setMerging(true)}>
            Merge into this…
          </button>
        )}
        {entry.convertedTo ? (
          <button type="button" onClick={() => onOpenChange(entry.convertedTo!)}>
            Open change {entry.convertedTo}
          </button>
        ) : (
          <span className="feedback-convert">
            <label
              className="feedback-start-agent"
              title="Start an agent in the new change on its workflow: the entry's pickup workflow, else the workspace's default"
            >
              <input
                type="checkbox"
                checked={startAgent}
                disabled={busy !== null || entry.mergedInto !== undefined}
                onChange={(e) => setStartAgent(e.target.checked)}
              />
              <span>Start agent</span>
            </label>
            <button
              type="button"
              disabled={busy !== null || entry.mergedInto !== undefined}
              onClick={() => void convert()}
            >
              {busy === "convert"
                ? "Converting…"
                : startAgent
                  ? "Convert and start agent"
                  : "Convert to change"}
            </button>
          </span>
        )}
        <button type="button" className="danger" disabled={busy !== null} onClick={() => void remove()}>
          {busy === "delete" ? "Deleting…" : "Delete"}
        </button>
      </div>

      <div className="feedback-detail-fields">
        <label>
          <span>Description</span>
          <input type="text" value={form.description} onChange={(e) => edit("description", e.target.value)} />
        </label>

        <div className="feedback-field-row">
          <label>
            <span>Kind</span>
            <select value={form.kind} onChange={(e) => edit("kind", e.target.value as FeedbackKind)}>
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
              value={form.tags}
              onChange={(e) => edit("tags", e.target.value)}
            />
          </label>
        </div>

        <label>
          <span>Details / examples (Markdown)</span>
          <textarea rows={5} value={form.details} onChange={(e) => edit("details", e.target.value)} />
        </label>

        <div className="feedback-pickup">
          <label className="feedback-pickup-switch">
            <input
              type="checkbox"
              checked={form.pickup.marked}
              disabled={
                entry.convertedTo !== undefined || (entry.mergedInto !== undefined && !form.pickup.marked)
              }
              onChange={(e) => togglePickup(e.target.checked)}
            />
            <span>Automated pickup</span>
          </label>
          {form.pickup.marked && (
            <label>
              <span>Workflow (required)</span>
              <select
                aria-label="Pickup workflow"
                value={form.pickup.workflow}
                disabled={entry.convertedTo !== undefined}
                onChange={(e) => edit("pickup", { marked: true, workflow: e.target.value })}
              >
                <option value="">Choose a workflow…</option>
                {/* A workflow the entry names that is no longer offered stays selectable, so
                    opening the entry does not silently change it. */}
                {form.pickup.workflow !== "" &&
                  !workflows.some((one) => one.key === form.pickup.workflow) && (
                    <option value={form.pickup.workflow}>{form.pickup.workflow}</option>
                  )}
                {workflows.map((one) => (
                  <option key={one.key} value={one.key}>
                    {one.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="hint">
            {entry.convertedTo !== undefined
              ? "This entry has been turned into a change."
              : uncovered
                ? UNCOVERED
                : "The orchestrator turns a marked entry into a change that follows this workflow, with an agent of its own. Save to apply."}
          </p>
          {uncovered && entry.convertedTo === undefined && (
            <button type="button" className="feedback-cover" onClick={() => setCovering(true)}>
              Add to a project…
            </button>
          )}
        </div>

        <section className="feedback-comments" aria-label="Comments">
          <span className="feedback-comments-head">Comments ({(entry.comments ?? []).length})</span>
          {(entry.comments ?? []).length > 0 && (
            <ul className="feedback-comment-list">
              {(entry.comments ?? []).map((one) => (
                <li key={one.id} className="feedback-comment">
                  <div className="feedback-comment-head">
                    <span className={`feedback-source feedback-source-${one.source}`}>
                      {one.agent ?? one.source}
                    </span>
                    {one.status !== undefined && <span>marked {one.status}</span>}
                    <span className="feedback-time" title={moment(one.createdAt)}>
                      {relativeTime(one.createdAt)}
                    </span>
                    <button
                      type="button"
                      className="feedback-comment-remove"
                      aria-label={`Delete comment ${one.id}`}
                      disabled={busy !== null}
                      onClick={() => void removeComment(one.id)}
                    >
                      ×
                    </button>
                  </div>
                  <p className="feedback-comment-text">{one.text}</p>
                </li>
              ))}
            </ul>
          )}
          <textarea
            aria-label="New comment"
            rows={2}
            placeholder="Add a comment — Ctrl+Enter to post"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                e.preventDefault();
                void addComment();
              }
            }}
          />
          <div className="feedback-comment-actions">
            <button
              type="button"
              disabled={busy !== null || !comment.trim()}
              onClick={() => void addComment()}
            >
              {busy === "comment" ? "Posting…" : "Comment"}
            </button>
          </div>
        </section>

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
              <input type="text" value={form.machine} onChange={(e) => edit("machine", e.target.value)} />
            </label>
            <label>
              <span>Change</span>
              <input type="text" value={form.changeId} onChange={(e) => edit("changeId", e.target.value)} />
            </label>
            <label>
              <span>Harness</span>
              <input type="text" value={form.harness} onChange={(e) => edit("harness", e.target.value)} />
            </label>
            <label>
              <span>Agent</span>
              <input type="text" value={form.agent} onChange={(e) => edit("agent", e.target.value)} />
            </label>
            <label>
              <span>Session</span>
              <input
                type="text"
                value={form.sessionName}
                onChange={(e) => edit("sessionName", e.target.value)}
              />
            </label>
          </div>
        </details>

        <div className="feedback-repos">
          <ReposField
            workspace={workspace}
            client={client}
            branchLabel={NEW_CHANGE_BRANCH}
            repos={[...form.repositories]}
            recent={recent}
            onAdd={(path) => editRepositories((prev) => addRepository(prev, path))}
            onRemove={(path) => editRepositories((prev) => removeRepository(prev, path))}
            onChange={(path, patch) => editRepositories((prev) => patchRepository(prev, path, patch))}
          />
        </div>

        {conflicts.length > 0 && (
          <div className="feedback-conflict" role="status">
            <span>
              Changed elsewhere while you were editing: {conflicts.map(labelOf).join(", ")}. Saving replaces
              that with your version.
            </span>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setEdits((before) => discardEdits(before, conflicts))}
            >
              {conflicts.length === 1 ? "Discard my edit" : "Discard my edits"}
            </button>
          </div>
        )}
        <div className="feedback-save-row">
          <button
            type="button"
            className="primary"
            disabled={busy !== null || unsaved.length === 0}
            onClick={() => void save()}
          >
            {busy === "save" ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
      {covering && (
        <CoverDialog
          workspace={workspace}
          // As the entry is saved: what the orchestrators go by.
          repositories={entry.metadata.repositories.map(({ path }) => path)}
          onClose={() => setCovering(false)}
        />
      )}
      {merging && (
        <MergeFeedbackDialog
          target={entry}
          entries={entries}
          workspace={workspace}
          onMerged={onMerged}
          onClose={() => setMerging(false)}
        />
      )}
    </section>
  );
}
