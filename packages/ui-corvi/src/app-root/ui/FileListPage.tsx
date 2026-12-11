/** A page of files by scope: the list, the editor's frame, the create flow, and one change's
 * checkout files. The action, subagent, harness and workflow pages share it; what differs is the
 * API, the editor, the extension, the template a new file starts from and the words. */
import { type ComponentType, type JSX, type ReactNode, useCallback, useEffect, useState } from "react";

import type { FileOperations } from "@corvi/client/files";
import { ChangeId } from "@corvi/contracts/changes";
import type { ProfileFileDto, ProfileFileWriteDto } from "@corvi/contracts/profile-files";
import { writeField } from "@corvi/markdown/fields";
import { apiClient, type Change } from "../api.ts";
import { isFinished } from "../../domain/change.ts";
import { pathOf, type LeaveGuard, type View } from "../navigation.ts";
import { TemplatePicker } from "../../actions/TemplatePicker.tsx";
import { PageChrome } from "./PageChrome.tsx";

type ListingShape<F extends ProfileFileDto> = {
  readonly workspaces: readonly { readonly id: string; readonly name: string }[];
  readonly files: readonly F[];
};

type RepositoriesShape<F extends ProfileFileDto> = {
  readonly repositories: readonly { readonly repository: string; readonly files: readonly F[] }[];
};

/** Where a page write lands. A repository file belongs to one change's checkout: the change
 * names the checkout, the repository name its block in the Repositories view. */
type WriteTarget =
  | { scope: "global" | "workspace"; workspace?: string }
  | { scope: "repository"; changeId: string; repository: string };

type Editing<F> = { file: F; target: WriteTarget };

/** What a write answered: the place it landed in, as listed now. */
type Written<L, R> = { readonly listing?: L; readonly repositories?: R };

type FileEditorProps<F extends ProfileFileDto> = {
  file: F;
  draft: string;
  notice: string | null;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
  /** Open another global or workspace file of this page in the editor, after asking about unsaved
   * edits: one this file points to. Save, Cancel and Back then return here. */
  onOpen: (file: F) => void;
  /** The file this one was opened from, and the way back to it; undefined when opened from the list. */
  back: { readonly label: string; readonly onBack: () => void } | undefined;
};

export function FileListPage<
  F extends ProfileFileDto,
  L extends ListingShape<F>,
  R extends RepositoriesShape<F>,
>({
  onGuard,
  api,
  view,
  pageClass,
  title,
  hint,
  empty,
  repositoryHint,
  subjectNoun,
  what,
  templateFor,
  Editor,
  extension = ".md",
  builtins = false,
  toggles = true,
  tabs,
}: {
  /** The shell's leave guard slot: filled while this page is mounted (app-root/navigation.ts). */
  onGuard: (guard: LeaveGuard | null) => void;
  api: FileOperations<L, R>;
  /** The view this page is, as the leave guard puts it back: a tab of a page is part of it. */
  view: View;
  /** The files' extension, as the page names them: Markdown unless said otherwise. */
  extension?: string;
  pageClass: string;
  title: string;
  hint: ReactNode;
  empty: string;
  repositoryHint: ReactNode;
  subjectNoun: string;
  what: string;
  templateFor: (id: string) => string;
  Editor: ComponentType<FileEditorProps<F>>;
  /** The kind's shipped files were copied into the global folder and are not used from where they
   * ship: the page can still show them, to copy one to global again. */
  builtins?: boolean;
  /** Whether each row has an on/off switch: the kind's files carry `enabled` in their
   * frontmatter. Workflow templates are YAML graphs and have none. */
  toggles?: boolean;
  /** The page's tab row, when this list is one tab of a page: under the list's header. The page's
   * first row stays its header, the window's chrome; an open file is the whole page, as on the
   * other file pages, and leaving it with Cancel or Save brings the tabs back. */
  tabs?: ReactNode;
}): JSX.Element {
  const [listing, setListing] = useState<L | null>(null);
  const [editing, setEditing] = useState<Editing<F> | null>(null);
  // The files the one being edited was opened from, the last one nearest: Save, Cancel and Back go
  // back to it.
  const [trail, setTrail] = useState<readonly Editing<F>[]>([]);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // The Repositories block: the active changes to choose from, the chosen one, and what its
  // checkouts carry. Files are read per request, so a change is read when it is picked.
  const [changes, setChanges] = useState<Change[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [repositories, setRepositories] = useState<R | null>(null);
  // The create flow's open picker and the scope it will write to.
  const [picking, setPicking] = useState<WriteTarget | null>(null);
  const [showBuiltins, setShowBuiltins] = useState(false);

  /** A confirmation, while it lasts. */
  const say = (message: string): void => {
    setNotice(message);
    setTimeout(() => setNotice(null), 2500);
  };

  /** What went wrong, for as long as it takes to see it: a refused save lands back on this
   * page, and a note that has already faded explains nothing. The next attempt replaces it, and an edit
   * clears it. */
  const complain = (message: string): void => {
    setNotice(message);
  };

  useEffect(() => {
    api
      .files()
      .then(setListing)
      .catch((e: Error) => complain(e.message));
    apiClient.changes
      .list()
      .then((all) => setChanges(all.filter((change) => !isFinished(change))))
      .catch((e: Error) => complain(e.message));
  }, []);

  const pick = (id: string): void => {
    setSelected(id);
    setRepositories(null);
    api
      .repositoryFiles(ChangeId.make(id))
      .then(setRepositories)
      .catch((e: Error) => complain(e.message));
  };

  /** Write the draft; resolves to what the place it landed in lists now, or `false` when it was
   * refused. A failure keeps the draft and lands in the notice — whichever button started the save. */
  const write = async (): Promise<Written<L, R> | false> => {
    if (!editing) return false;
    const { file, target } = editing;
    setNotice(null);
    try {
      if (target.scope === "repository") {
        const fresh = await api.writeRepositoryFile(ChangeId.make(target.changeId), {
          repository: target.repository,
          id: file.id,
          text: draft,
        });
        setRepositories(fresh);
        return { repositories: fresh };
      }
      const write: ProfileFileWriteDto = { ...target, id: file.id, text: draft };
      const fresh = await api.writeFile(write);
      setListing(fresh);
      return { listing: fresh };
    } catch (e) {
      complain(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  /** Edit a file, with its text as its place lists it now: a write just made, before its answer is
   * in this render's state, counts. */
  const edit = (next: Editing<F>, written: Written<L, R> = {}): void => {
    const { file, target } = next;
    const files =
      target.scope === "repository"
        ? ((written.repositories ?? repositories)?.repositories.find(
            (block) => block.repository === target.repository,
          )?.files ?? [])
        : ((written.listing ?? listing)?.files ?? []);
    const fresh =
      files.find((f) => f.id === file.id && f.scope === file.scope && f.workspace === file.workspace) ?? file;
    setEditing({ ...next, file: fresh });
    setDraft(fresh.text);
  };

  /** Leave the file being edited: back to the one it was opened from, or to the list. */
  const leave = (written?: Written<L, R>): void => {
    const previous = trail.at(-1);
    if (previous === undefined) {
      setEditing(null);
      return;
    }
    setTrail(trail.slice(0, -1));
    edit(previous, written);
  };

  const save = useCallback(async (): Promise<boolean> => {
    if (!editing) return false;
    const written = await write();
    if (written === false) return false;
    say(`Saved ${editing.file.id}${extension}`);
    leave(written);
    return true;
  }, [editing, draft, trail, listing, repositories]);

  /** Unsaved edits are saved first, when the user says so; resolves to whether to go on. */
  const settled = async (going: string): Promise<boolean> => {
    if (editing === null || draft === editing.file.text) return true;
    if (!window.confirm(`Save the changes to ${editing.file.id}${extension} and ${going}?`)) return false;
    const written = await write();
    if (written === false) return false;
    say(`Saved ${editing.file.id}${extension}`);
    return true;
  };

  const open = (file: F): void => {
    if (editing === null || (file.scope !== "global" && file.scope !== "workspace")) return;
    const target: WriteTarget =
      file.scope === "workspace" && file.workspace !== undefined
        ? { scope: "workspace", workspace: file.workspace }
        : { scope: "global" };
    const from = editing;
    void settled(`open ${file.id}${extension}`).then((go) => {
      if (!go) return;
      setTrail([...trail, from]);
      edit({ file, target });
    });
  };

  const back = (): void => {
    const previous = trail.at(-1);
    if (previous === undefined) return;
    void settled(`go back to ${previous.file.id}${extension}`).then((go) => {
      if (go) leave();
    });
  };

  // The leave guard: unsaved edits are the draft that differs from the file, and the one save
  // that ends it is this page's own — the same write its Save button makes. The view is a value:
  // its URL is what changes it.
  const viewPath = pathOf(view);
  useEffect(() => {
    onGuard({
      view,
      dirty: editing !== null && draft !== editing.file.text,
      subject:
        editing === null ? `Unsaved ${subjectNoun}` : `Unsaved changes to ${editing.file.id}${extension}`,
      save,
    });
    return () => onGuard(null);
  }, [editing, draft, save, onGuard, viewPath]);

  const remove = (file: F, target: WriteTarget): void => {
    if (!window.confirm(`Delete ${file.id}${extension}? This cannot be undone.`)) return;
    const gone = (): void => {
      setEditing(null);
      setTrail([]);
      say(`Deleted ${file.id}${extension}`);
    };
    if (target.scope === "repository") {
      api
        .deleteRepositoryFile(ChangeId.make(target.changeId), {
          repository: target.repository,
          id: file.id,
        })
        .then((fresh) => {
          setRepositories(fresh);
          gone();
        })
        .catch((e: Error) => complain(e.message));
      return;
    }
    api
      .deleteFile({ ...target, id: file.id })
      .then((fresh) => {
        setListing(fresh);
        gone();
      })
      .catch((e: Error) => complain(e.message));
  };

  /** Create is one write of the chosen text — a blank file or a template's copy — followed by
   * the editor's frame on it. Not a blind upsert: an id that already exists in the scope would
   * overwrite that file's content. */
  const create = (target: WriteTarget, id: string, text: string): void => {
    const listed =
      target.scope === "repository"
        ? ((repositories?.repositories ?? []).find((block) => block.repository === target.repository)
            ?.files ?? [])
        : (listing?.files ?? []).filter((f) => f.scope === target.scope && f.workspace === target.workspace);
    if (listed.some((f) => f.id === id)) {
      complain(`${id}${extension} already exists — edit it instead`);
      return;
    }
    setPicking(null);
    const made = (file: F | undefined): void => {
      if (file) {
        setEditing({ file, target });
        setDraft(file.text);
      }
      say(`Created ${id}${extension}`);
    };
    if (target.scope === "repository") {
      api
        .writeRepositoryFile(ChangeId.make(target.changeId), {
          repository: target.repository,
          id,
          text,
        })
        .then((fresh) => {
          setRepositories(fresh);
          made(
            fresh.repositories
              .find((block) => block.repository === target.repository)
              ?.files.find((f) => f.id === id),
          );
        })
        .catch((e: Error) => complain(e.message));
      return;
    }
    api
      .writeFile({ ...target, id, text })
      .then((fresh) => {
        setListing(fresh);
        made(
          fresh.files.find(
            (f) =>
              f.id === id &&
              (target.scope === "workspace"
                ? f.scope === "workspace" && f.workspace === target.workspace
                : f.scope === "global"),
          ),
        );
      })
      .catch((e: Error) => complain(e.message));
  };

  /** Turn a file on or off: its `enabled` field rewritten in place (removed when on, the
   * default), saved through the same write as the editor's. The rest of the file is untouched. */
  const toggle = (file: F, target: WriteTarget, on: boolean): void => {
    const text = writeField(file.text, "enabled", on ? undefined : false);
    if (text === undefined) {
      complain(`${file.id}${extension}: the frontmatter is not valid YAML — fix it in the editor first`);
      return;
    }
    const done = (): void => say(`${on ? "Turned on" : "Turned off"} ${file.id}${extension}`);
    if (target.scope === "repository") {
      api
        .writeRepositoryFile(ChangeId.make(target.changeId), {
          repository: target.repository,
          id: file.id,
          text,
        })
        .then((fresh) => {
          setRepositories(fresh);
          done();
        })
        .catch((e: Error) => complain(e.message));
      return;
    }
    api
      .writeFile({ ...target, id: file.id, text })
      .then((fresh) => {
        setListing(fresh);
        done();
      })
      .catch((e: Error) => complain(e.message));
  };

  const filesOf = (scope: F["scope"], workspace?: string): F[] =>
    (listing?.files ?? []).filter((f) => f.scope === scope && f.workspace === workspace);

  /** A shipped file copied to global again: a deleted copy back, or an edited one reset. */
  const copyToGlobal = (file: F): void => {
    const existing = filesOf("global").some((f) => f.id === file.id);
    if (existing && !window.confirm(`Replace your global ${file.id}${extension} with the built-in one?`))
      return;
    api
      .writeFile({ scope: "global", id: file.id, text: file.text })
      .then((fresh) => {
        setListing(fresh);
        say(`Copied ${file.id}${extension} to global`);
      })
      .catch((e: Error) => complain(e.message));
  };

  const builtinRow = (file: F): JSX.Element => (
    <p key={file.path} className="file-row">
      <strong>{file.label ?? file.id}</strong>{" "}
      <code>
        {file.id}
        {extension}
      </code>
      {filesOf("global").some((f) => f.id === file.id) && <span className="summary">in global</span>}
      <span className="spacer" />
      <button onClick={() => copyToGlobal(file)}>Copy to global</button>
    </p>
  );

  const row = (file: F, target: WriteTarget): JSX.Element => (
    <p key={file.path} className={file.enabled === false ? "file-row off" : "file-row"}>
      {toggles && (
        <label className="switch" title={file.enabled === false ? "turned off: not offered" : "on: offered"}>
          <input
            type="checkbox"
            role="switch"
            aria-label={`${file.label ?? file.id} on`}
            checked={file.enabled !== false}
            disabled={file.problems !== undefined && file.label === undefined}
            onChange={(e) => toggle(file, target, e.target.checked)}
          />
        </label>
      )}
      <strong>{file.label ?? file.id}</strong>{" "}
      <code>
        {file.id}
        {extension}
      </code>
      {file.enabled === false && <span className="summary">off</span>}
      {file.problems && <span className="summary">{file.problems.join("; ")}</span>}
      {file.warnings && <span className="summary">warnings: {file.warnings.join("; ")}</span>}
      <span className="spacer" />
      <button
        onClick={() => {
          setEditing({ file, target });
          setDraft(file.text);
        }}
      >
        Edit
      </button>
      <button onClick={() => remove(file, target)}>Delete</button>
    </p>
  );

  const section = (
    title: string,
    files: F[],
    target: Extract<WriteTarget, { scope: "global" | "workspace" }>,
  ): JSX.Element => (
    <section className="widget" key={title}>
      <h3>
        {title}
        <span className="spacer" />
        <button className="create" onClick={() => setPicking(target)}>
          New
        </button>
      </h3>
      {files.length === 0 && <p className="hint">{empty}</p>}
      {files.map((file) => row(file, target))}
    </section>
  );

  // Editing is the editor's frame, not a card on the list: the same page, one view at a time.
  if (editing) {
    return (
      <div className={`page ${pageClass} editing`}>
        <Editor
          file={editing.file}
          draft={draft}
          notice={notice}
          onDraft={(text) => {
            setDraft(text);
            // What a refused save said was about the draft before this edit.
            setNotice(null);
          }}
          onSave={save}
          onCancel={() => leave()}
          onDelete={() => remove(editing.file, editing.target)}
          onOpen={open}
          back={(() => {
            const previous = trail.at(-1);
            return previous === undefined
              ? undefined
              : { label: previous.file.label ?? previous.file.id, onBack: back };
          })()}
        />
      </div>
    );
  }

  return (
    <div className={`page ${pageClass}`}>
      <PageChrome title={title} tabs={tabs}>
        <span className="spacer" />
        {notice && <span className="summary">{notice}</span>}
        {builtins && (
          <label className="check">
            <input
              type="checkbox"
              checked={showBuiltins}
              onChange={(e) => setShowBuiltins(e.target.checked)}
            />
            Show built-ins
          </label>
        )}
      </PageChrome>
      <p className="hint">{hint}</p>
      {builtins && showBuiltins && (
        <section className="widget builtins">
          <h3>Built-in</h3>
          <p className="hint">
            What Corvi ships. Each was copied to Global once, where it is yours to change; these are only read
            to copy one again — a deleted copy back, or an edited one reset.
          </p>
          {filesOf("builtin").map(builtinRow)}
        </section>
      )}
      {section("Global", filesOf("global"), { scope: "global" })}
      {(listing?.workspaces ?? []).map((workspace) =>
        section(workspace.name, filesOf("workspace", workspace.id), {
          scope: "workspace",
          workspace: workspace.id,
        }),
      )}
      <section className="widget">
        <h3>
          Repositories
          <span className="spacer" />
          <select aria-label="change" value={selected ?? ""} onChange={(e) => pick(e.target.value)}>
            <option value="" disabled>
              select a change
            </option>
            {changes.map((change) => (
              <option key={change.id} value={change.id}>
                {change.title || change.id}
              </option>
            ))}
          </select>
        </h3>
        <p className="hint">{repositoryHint}</p>
        {selected !== null &&
          (repositories?.repositories ?? []).map((block) => (
            <div key={block.repository}>
              <h4>
                {block.repository}
                <span className="spacer" />
                <button
                  className="create"
                  onClick={() =>
                    setPicking({ scope: "repository", changeId: selected, repository: block.repository })
                  }
                >
                  New
                </button>
              </h4>
              {block.files.length === 0 && <p className="hint">{empty}</p>}
              {block.files.map((file) =>
                row(file, { scope: "repository", changeId: selected, repository: block.repository }),
              )}
            </div>
          ))}
      </section>
      {picking !== null && (
        <TemplatePicker
          what={what}
          templates={filesOf("builtin")}
          blank={templateFor}
          onCreate={(id, text) => create(picking, id, text)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
