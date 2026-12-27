/**
 * One file of a change or of a project, beside the file browser: an image is shown, a
 * text file opens in the source editor and saves like the plan does, and anything else says what
 * it is. A typed configuration file in a checkout's `.corvi/` opens in its type's editor instead
 * (`config-files/editors.tsx`), and renaming it asks first about what names it. Its heading renames
 * and deletes it.
 */
import { type JSX, useEffect, useMemo, useState } from "react";
import { ClientError } from "@corvi/client";
import type { FileContent, FilePlaced, FileRootRef } from "@corvi/contracts/files";
import { projectWindowsKey } from "@corvi/contracts/projects";
import { changeKey, useChangeClient, useSource, useSourceAvailability } from "../app-root/sources/sources.ts";
import { documentKey } from "../app-root/remember.ts";
import { CodeEditor } from "../editor/client/CodeEditor.tsx";
import { isMarkdownDocument, languageForFile } from "../editor/client/languages.ts";
import { MarkdownDocument, MarkdownModeSwitch, useMarkdownMode } from "../editor/client/MarkdownDocument.tsx";
import { useSavedText } from "../editor/client/useSavedText.ts";
import { DeleteDialog } from "./DeleteDialog.tsx";
import { NameField } from "./NameField.tsx";
import type { FileApi } from "@corvi/client";
import { Effect } from "effect";
import { errorMessage, FileOperationError } from "@corvi/ui-file-browser/provider";
import {
  checkoutAreaOf,
  checkoutPlace,
  editorFileOf,
  isCheckoutConfigFile,
  type ConfigPlace,
} from "../config-files/configFiles.ts";
import { moveInCheckout } from "../config-files/compositeProvider.ts";
import { editorFor } from "../config-files/editors.tsx";
import { useRewriteQuestion } from "../config-files/MoveReferencesDialog.tsx";

/** A size the way people say it. */
export const bytesOf = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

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

/** Whose file it is, as the page's memory keys a change or a project. */
const ownerOf = (root: FileRootRef): string =>
  root._tag === "change" || root._tag === "checkout"
    ? root.change
    : root._tag === "project"
      ? projectWindowsKey(root.workspace, root.project)
      : root._tag;

/** The repository a checkout's file is in; undefined for a file of any other root. */
const repoOf = (root: FileRootRef): string | undefined => (root._tag === "checkout" ? root.repo : undefined);

export function FileViewer({
  root,
  workspace,
  file,
  readOnly,
  fixed = false,
  onRenamed,
  onDeleted,
  onOpen,
}: {
  /** Where the file is: a change's folder, its checkout of a repository, or a project's folder. */
  root: FileRootRef;
  /** The workspace the requests run as. */
  workspace?: string;
  /** The file, relative to its root. */
  file: string;
  /** A finished change's files are a record, and so are an archived project's. */
  readOnly: boolean;
  /** It is edited, and stays where it is: neither renamed nor deleted (a project's `PROJECT.md`). */
  fixed?: boolean;
  /** The file was renamed: the pane follows it. */
  onRenamed: (placed: FilePlaced) => void;
  /** The file was deleted: the pane has nothing of it to show any more. */
  onDeleted: () => void;
  /** Show another file of the same root (a template a block points to). */
  onOpen: (file: string) => void;
}): JSX.Element {
  const client = useChangeClient();
  const api = useMemo(() => client.files.within(workspace), [client, workspace]);
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the file is, as one string: a new one is read afresh.
  const identity = `${JSON.stringify(root)}\n${file}\n${workspace ?? ""}`;

  useEffect(() => {
    let alive = true;
    setContent(null);
    setError(null);
    api
      .read(root, file)
      .then((next) => alive && setContent(next))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [identity, api]);

  const area = checkoutAreaOf(file);
  const place = useMemo(
    () =>
      root._tag === "checkout"
        ? checkoutPlace(client, root.change, root.repo, workspace, area ?? ".corvi/")
        : undefined,
    [client, identity, area],
  );
  const { askRewrite, dialog } = useRewriteQuestion();
  // A `.corvi/` or `docs/` file is renamed through `moveInCheckout`, which asks about what names it.
  const rename = (to: string, git: boolean): Promise<void> =>
    place === undefined
      ? api.move(root, file, to, { git }).then(onRenamed)
      : Effect.runPromise(
          Effect.mapError(
            moveInCheckout(place, file, to, {
              askRewrite,
              git,
              move: Effect.tryPromise({
                try: () => api.move(root, file, to, { git }),
                catch: (cause) =>
                  new FileOperationError({ message: cause instanceof Error ? cause.message : String(cause) }),
              }),
            }),
            (error) => new Error(errorMessage(error)),
          ),
        ).then(onRenamed);
  const deletion = (close: () => void): JSX.Element => (
    <DeleteDialog
      api={api}
      targets={[{ root, file, name: file }]}
      onClose={close}
      onConfirm={async (assessments) => {
        for (const { file: path, revision } of assessments) await api.remove(root, path, revision);
        onDeleted();
      }}
    />
  );
  /** The heading, with Rename… and Delete… unless the file is read-only here; `blocked` disables
   * them for now. */
  const headingOf = (blocked?: string): JSX.Element => (
    <FileHeading
      file={file}
      bytes={content?.bytes}
      {...(readOnly || fixed ? {} : { edit: { blocked, git: root._tag === "checkout", rename, deletion } })}
    />
  );
  const heading = (
    <>
      {headingOf()}
      {dialog}
    </>
  );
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
          key={identity}
          api={api}
          root={root}
          first={content}
          file={file}
          readOnly={readOnly}
          onOpen={onOpen}
          heading={(blocked) => (
            <>
              {headingOf(blocked)}
              {dialog}
            </>
          )}
          {...(place !== undefined && isCheckoutConfigFile(file) ? { place } : {})}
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
  api,
  root,
  first,
  file,
  readOnly,
  heading,
  place,
  onOpen,
}: {
  api: FileApi;
  /** The checkout's `.corvi/` or `docs/` as a place, for a typed file there: it opens in its type's
   * editor. */
  place?: ConfigPlace;
  root: FileRootRef;
  /** What the viewer already read: the editor starts from it, and its revision, rather than
   * reading the file a second time before anything can be typed. */
  first: { readonly text: string; readonly revision: string };
  file: string;
  readOnly: boolean;
  /** The heading, given why it may not rename or delete just now, if it may not. */
  heading: (blocked?: string) => JSX.Element;
  /** Show another file of the same root. */
  onOpen: (file: string) => void;
}): JSX.Element {
  const language = useMemo(() => languageForFile(file), [file]);
  // Keyed like the plan: by the change's source — two servers can mint the same change id — and
  // the source's generation, so a same-id retarget never shows or saves the old target's text.
  // While the source is unreachable the text is held: shown, not written.
  const source = useSource();
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const key = changeKey(source, ownerOf(root));
  const repo = repoOf(root);
  const locked = readOnly || blocked;
  const { text, change, saved, flush, stale, reload, keepMine } = useSavedText({
    key: `${key}@${availability.generation}:file:${repo ?? ""}:${file}`,
    canSave: !readOnly && !blocked,
    // The first read is the one the viewer made, so there is a revision for a save to be based on
    // before anything can be typed; every later read asks the server.
    initial: first,
    load: () =>
      api.read(root, file).then((content) => {
        // A file that stopped being text is not loaded over the editor's buffer.
        if (content._tag !== "Text") throw new Error(`${file} is no longer a text file`);
        return { text: content.text, revision: content.revision };
      }),
    save: (value, baseRevision) =>
      api
        .save(root, file, value, baseRevision)
        .then(({ revision }) => ({ revision }))
        .catch((e: unknown) => {
          // The file changed on disk since it was read: nothing was written, and the banner asks.
          if (e instanceof ClientError && e.status === 409) return "conflict" as const;
          throw e;
        }),
  });
  const mode = useMarkdownMode(flush);
  const remember = documentKey(`file@${availability.generation}:${repo ?? ""}:${file}`, key);
  // A typed file's editor has its own views, unless the file is only a record here.
  const typed = place !== undefined && !locked ? place : undefined;
  const document = typed === undefined && isMarkdownDocument(file);
  return (
    <div className="viewer text">
      <div className="viewer-heading-row">
        {/* Not while an edit is on its way to the file, nor while the server is away. */}
        {heading(blocked ? "the server is unavailable" : saved ? undefined : "saving first…")}
        <span className="summary">
          {readOnly ? "read-only" : blocked ? "unavailable" : saved ? "" : "unsaved"}
        </span>
        {document && <MarkdownModeSwitch {...mode} />}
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
      {typed !== undefined ? (
        <TypedEditor
          place={typed}
          file={file}
          text={text}
          change={change}
          flush={flush}
          reload={reload}
          open={onOpen}
        />
      ) : document ? (
        <MarkdownDocument
          {...mode}
          value={text}
          readOnly={locked}
          remember={remember}
          files={{ from: file, onOpen }}
          onChange={change}
          onBlur={flush}
        />
      ) : (
        <CodeEditor
          fill
          language={language}
          value={text}
          readOnly={locked}
          remember={remember}
          onChange={change}
          onBlur={flush}
        />
      )}
    </div>
  );
}

/** A typed `.corvi/` or `docs/` file in its type's editor, over the same saves as any text file: Save writes
 * now, Cancel reads the file again. Its delete is the heading's. */
function TypedEditor({
  place,
  file,
  text,
  change,
  flush,
  reload,
  open,
}: {
  place: ConfigPlace;
  file: string;
  text: string;
  change: (text: string) => void;
  flush: () => void;
  reload: () => void;
  open: (file: string) => void;
}): JSX.Element {
  const Editor = editorFor(editorFileOf(place, file, "").type, file);
  const target = useMemo(() => editorFileOf(place, file, text), [place, file, text]);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="viewer-config-editor">
      <Editor
        file={target}
        draft={text}
        notice={notice}
        onDraft={change}
        onSave={flush}
        onCancel={reload}
        // A file of this checkout opens here, after what is typed is saved; a built-in or a
        // workspace's is the Configuration view's to open.
        onOpen={(next) => {
          if (next.place.id !== place.id) {
            setNotice(`${next.key} is not in this checkout: open it in Configuration`);
            return;
          }
          flush();
          open(next.path);
        }}
        onOpenPath={(path) => {
          flush();
          open(path);
        }}
        back={undefined}
        pathShown
      />
    </div>
  );
}
