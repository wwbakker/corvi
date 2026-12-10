/**
 * One file of a change's checkout, in the local-changes pane's right half: an image is shown, a
 * text file opens in the source editor and saves like the plan does, and anything else says what
 * it is. Its heading renames and deletes it.
 */
import { type JSX, useEffect, useMemo, useState } from "react";
import { ClientError } from "@corvi/client";
import {
  FileContentSchema,
  FilePlacedSchema,
  FileSavedSchema,
  type FileContent,
  type FilePlaced,
} from "@corvi/contracts/integrations/review";
import {
  changeKey,
  useChangeWireClient,
  useSource,
  useSourceAvailability,
} from "../../app-root/sources/sources.ts";
import { documentKey } from "../../app-root/remember.ts";
import { CodeEditor } from "../../editor/client/CodeEditor.tsx";
import { languageForFile } from "../../editor/client/languages.ts";
import { useSavedText } from "../../editor/client/useSavedText.ts";
import { DeleteDialog } from "./DeleteDialog.tsx";
import { NameField } from "./NameField.tsx";
import { reviewUrl } from "./reviewUrl.ts";

/** A size the way people say it. */
export const bytesOf = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const withWorkspace = (path: string, workspace?: string): string =>
  workspace ? `${path}&workspace=${encodeURIComponent(workspace)}` : path;

/** A file's path above it, its size, and — where it may be changed — Rename…, which turns the path
 * into the browser's path field, and Delete…, which asks first. */
function FileHeading({
  file,
  bytes,
  edit,
}: {
  file: string;
  bytes: number | undefined;
  /** How to rename and delete it, absent where it may not be; `blocked` says why not just now, and
   * `git` offers `git mv` (a checkout's file). `deletion` is the question, until `close`. */
  edit?: {
    readonly blocked: string | undefined;
    readonly git: boolean;
    readonly rename: (to: string, git: boolean) => Promise<void>;
    readonly deletion: (close: () => void) => JSX.Element;
  };
}): JSX.Element {
  const [naming, setNaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (naming && edit) {
    return (
      <div className="viewer-heading renaming">
        <NameField
          label="New path"
          initial={file}
          action="Rename"
          selectName
          offerGit={edit.git}
          // On success the pane moves to the new path, which replaces this heading.
          onSubmit={async (to, git) => {
            if (to === file) setNaming(false);
            else await edit.rename(to, git);
          }}
          onCancel={() => setNaming(false)}
        />
      </div>
    );
  }
  return (
    <div className="viewer-heading">
      <span className="viewer-path" title={file}>
        {file}
      </span>
      {bytes !== undefined && <span className="viewer-size">{bytesOf(bytes)}</span>}
      {edit && (
        <>
          <button
            type="button"
            className="viewer-action viewer-rename-button"
            disabled={edit.blocked !== undefined}
            title={edit.blocked ?? "rename or move this file"}
            onClick={() => setNaming(true)}
          >
            Rename…
          </button>
          <button
            type="button"
            className="viewer-action viewer-delete-button"
            disabled={edit.blocked !== undefined}
            title={edit.blocked ?? "delete this file"}
            onClick={() => setDeleting(true)}
          >
            Delete…
          </button>
          {deleting && edit.deletion(() => setDeleting(false))}
        </>
      )}
    </div>
  );
}

export function FileViewer({
  changeId,
  workspace,
  repo,
  file,
  readOnly,
  onRenamed,
  onDeleted,
}: {
  changeId: string;
  workspace?: string;
  /** The repository, as the change names it; undefined for the change's own folder. */
  repo: string | undefined;
  /** The file, relative to the change's checkout of the repository, or to the change folder. */
  file: string;
  /** A finished change's files are a record. */
  readOnly: boolean;
  /** The file was renamed: the pane follows it. */
  onRenamed: (placed: FilePlaced) => void;
  /** The file was deleted: the pane has nothing of it to show any more. */
  onDeleted: () => void;
}): JSX.Element {
  const wire = useChangeWireClient();
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = withWorkspace(
    `/ext/review/changes/${changeId}/file?file=${encodeURIComponent(file)}` +
      (repo === undefined ? "" : `&path=${encodeURIComponent(repo)}`),
    workspace,
  );

  useEffect(() => {
    let alive = true;
    setContent(null);
    setError(null);
    wire
      .request("GET", url, FileContentSchema)
      .then((next) => alive && setContent(next))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [url, wire]);

  const rename = (to: string, git: boolean): Promise<void> =>
    wire
      .request(
        "POST",
        reviewUrl(`/ext/review/changes/${changeId}/file/rename`, workspace),
        FilePlacedSchema,
        {
          body: { ...(repo === undefined ? {} : { path: repo }), from: file, to, ...(git ? { git } : {}) },
        },
      )
      .then(onRenamed);
  const deletion = (close: () => void): JSX.Element => (
    <DeleteDialog
      changeId={changeId}
      workspace={workspace}
      repo={repo}
      file={file}
      onClose={close}
      onDeleted={onDeleted}
    />
  );
  /** The heading, with Rename… and Delete… unless the file is read-only here; `blocked` disables
   * them for now. */
  const headingOf = (blocked?: string): JSX.Element => (
    <FileHeading
      file={file}
      bytes={content?.bytes}
      {...(readOnly ? {} : { edit: { blocked, git: repo !== undefined, rename, deletion } })}
    />
  );
  const heading = headingOf();
  if (error) return <div className="error-banner">{error}</div>;
  if (!content) return <p className="hint">loading…</p>;
  switch (content._tag) {
    case "Image":
      return (
        <div className="viewer">
          {heading}
          <ImageView mime={content.mime} base64={content.base64} name={file} />
        </div>
      );
    case "Binary":
      return (
        <div className="viewer">
          {heading}
          <p className="hint">a binary file — nothing here to read as text</p>
        </div>
      );
    case "TooLarge":
      return (
        <div className="viewer">
          {heading}
          <p className="hint">
            too large to open here ({bytesOf(content.bytes)}; the limit is {bytesOf(content.limit)})
          </p>
        </div>
      );
    case "Text":
      return (
        <TextFile
          key={url}
          url={url}
          first={content}
          changeId={changeId}
          workspace={workspace}
          repo={repo}
          file={file}
          readOnly={readOnly}
          heading={headingOf}
        />
      );
  }
}

/** An image, scaled down to fit the pane but never up, with the size it really is. */
function ImageView({ mime, base64, name }: { mime: string; base64: string; name: string }): JSX.Element {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  return (
    <figure className="image-view">
      <img
        src={`data:${mime};base64,${base64}`}
        alt={name}
        onLoad={(event) =>
          setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
        }
      />
      {size && (
        <figcaption>
          {size.width} × {size.height}
        </figcaption>
      )}
    </figure>
  );
}

/** A text file in the source editor, over the plan's save contract: debounced saves, each based on
 * the revision it read, and the banner when the file moved underneath while it was being edited. */
function TextFile({
  url,
  first,
  changeId,
  workspace,
  repo,
  file,
  readOnly,
  heading,
}: {
  url: string;
  /** What the viewer already read: the editor starts from it, and its revision, rather than
   * reading the file a second time before anything can be typed. */
  first: { readonly text: string; readonly revision: string };
  changeId: string;
  workspace?: string;
  repo: string | undefined;
  file: string;
  readOnly: boolean;
  /** The heading, given why it may not rename or delete just now, if it may not. */
  heading: (blocked?: string) => JSX.Element;
}): JSX.Element {
  const wire = useChangeWireClient();
  const language = useMemo(() => languageForFile(file), [file]);
  // Keyed like the plan: by the change's source — two servers can mint the same change id — and
  // the source's generation, so a same-id retarget never shows or saves the old target's text.
  // While the source is unreachable the text is held: shown, not written.
  const source = useSource();
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const key = changeKey(source, changeId);
  const locked = readOnly || blocked;
  const { text, change, saved, flush, stale, reload, keepMine } = useSavedText({
    key: `${key}@${availability.generation}:file:${repo ?? ""}:${file}`,
    canSave: !readOnly && !blocked,
    // The first read is the one the viewer made, so there is a revision for a save to be based on
    // before anything can be typed; every later read asks the server.
    initial: first,
    load: () =>
      wire.request("GET", url, FileContentSchema).then((content) => {
        // A file that stopped being text is not loaded over the editor's buffer.
        if (content._tag !== "Text") throw new Error(`${file} is no longer a text file`);
        return { text: content.text, revision: content.revision };
      }),
    save: (value, baseRevision) =>
      wire
        .request(
          "PUT",
          `/ext/review/changes/${changeId}/file${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
          FileSavedSchema,
          {
            body: {
              ...(repo === undefined ? {} : { path: repo }),
              file,
              text: value,
              ...(baseRevision !== undefined ? { baseRevision } : {}),
            },
          },
        )
        .then(({ revision }) => ({ revision }))
        .catch((e: unknown) => {
          // The file changed on disk since it was read: nothing was written, and the banner asks.
          if (e instanceof ClientError && e.status === 409) return "conflict" as const;
          throw e;
        }),
  });
  return (
    <div className="viewer text">
      <div className="viewer-heading-row">
        {/* Not while an edit is on its way to the file, nor while the server is away. */}
        {heading(blocked ? "the server is unavailable" : saved ? undefined : "saving first…")}
        <span className="summary">
          {readOnly ? "read-only" : blocked ? "unavailable" : saved ? "" : "unsaved"}
        </span>
      </div>
      {stale && (
        <div className="stale-banner">
          <span>{file} changed on disk.</span>
          <button type="button" title="drop these edits and load the file" onClick={reload}>
            Reload
          </button>
          <button type="button" title="overwrite the file with what is here" onClick={keepMine}>
            Keep mine
          </button>
        </div>
      )}
      <CodeEditor
        fill
        language={language}
        value={text}
        readOnly={locked}
        remember={documentKey(`file@${availability.generation}:${repo ?? ""}:${file}`, key)}
        onChange={change}
        onBlur={flush}
      />
    </div>
  );
}
