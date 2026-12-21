/** The Configuration view's open file: where it is, what it holds on disk and the draft, and the
 * files opened before it from its editor (a block's template). Opening another, following a
 * reference with edits not saved yet, comparing it with the built-in it hides, saving against the revision read, reading it again, deleting
 * it, and the leave guard that keeps unsaved edits from being lost. */
import { useCallback, useEffect, useRef, useState } from "react";

import { ClientError } from "@corvi/client";
import { nameOf } from "@corvi/markdown/scoped";
import type { LeaveGuard } from "../app-root/navigation.ts";
import { editorFileOf, type ConfigEditorFile, type ConfigPlace } from "./configFiles.ts";
import type { ConfigIndexes } from "./configTree.tsx";

/** A file open in the editor: where it is, what it holds on disk, and the draft. */
export type OpenConfigFile = {
  readonly file: ConfigEditorFile;
  readonly revision: string;
  readonly draft: string;
};

/** A file among every place's: what a save on its way is kept under. */
const fileKey = (place: ConfigPlace, path: string): string => `${place.id}/${path}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type OpenConfigFileState = {
  readonly open: OpenConfigFile | null;
  /** The files it was opened from, the last one first to go back to. */
  readonly trail: readonly ConfigEditorFile[];
  readonly dirty: boolean;
  /** Whether a save of the open file is on its way. */
  readonly saving: boolean;
  /** Is the open file the tree's `path` (`<place id>/<path>`)? */
  readonly isOpen: (path: string) => boolean;
  /** Read a file, as it would open (null, said, when it is not text). */
  readonly load: (place: ConfigPlace, rest: string) => Promise<OpenConfigFile | null>;
  /** Open a file in place of the open one (asked first when that has edits), with no trail. */
  readonly show: (place: ConfigPlace, rest: string, said?: string) => void;
  /** Open a file with the way back to another (`from`): a built-in from the copy that hides it. */
  readonly showFrom: (
    place: ConfigPlace,
    rest: string,
    from: { readonly place: ConfigPlace; readonly rest: string },
  ) => void;
  /** The built-in's text the open file is compared with, while it is. */
  readonly comparing: string | undefined;
  /** Compare a workspace's file with the built-in it hides (`builtin`, at the same path): the open
   * file as it is, edits and all, or another, opened for it. */
  readonly compare: (place: ConfigPlace, rest: string, builtin: ConfigPlace) => void;
  /** Back from the comparison to the file's editor, the draft as it is. */
  readonly stopComparing: () => void;
  /** Open a file as loaded, with no trail, then say `said`. */
  readonly replace: (next: OpenConfigFile, said?: string) => void;
  /** To a file the editor names (or back along the trail), saving the edits on the way if agreed. */
  readonly follow: (
    next: ConfigEditorFile,
    verb: string,
    trail: readonly ConfigEditorFile[],
  ) => Promise<void>;
  /** Write the draft; false when it was refused. One save of a file at a time: a second waits for
   * the first, and writes only what was typed since. */
  readonly save: () => Promise<boolean>;
  /** Read the open file again, dropping the draft. */
  readonly cancel: () => void;
  /** Delete the open file, asked first. */
  readonly remove: () => void;
  readonly setDraft: (draft: string) => void;
  /** The draft made over from what it is now, when the change does not wait for a render. */
  readonly updateDraft: (change: (draft: string) => string) => void;
  /** Nothing open any more. */
  readonly close: () => void;
  /** The open file has moved: kept open at its new place, its edits with it; `said` is the notice. */
  readonly moved: (place: ConfigPlace, rest: string, said?: string) => void;
};

export const useOpenConfigFile = ({
  indexes,
  say,
  refresh,
  onGuard,
}: {
  readonly indexes: ConfigIndexes;
  /** The page's notice: what happened, or null to clear it. */
  readonly say: (text: string | null) => void;
  /** The tree and the indexes read again. */
  readonly refresh: () => void;
  readonly onGuard: (guard: LeaveGuard | null) => void;
}): OpenConfigFileState => {
  const [open, showOpen] = useState<OpenConfigFile | null>(null);
  const [trail, setTrail] = useState<readonly ConfigEditorFile[]>([]);
  const dirty = open !== null && open.draft !== open.file.text;
  // The open file as it is now, for a step that waited and must not close over an old render's.
  // Every change of it goes through `setOpen`, so it is never behind what was last set.
  const latest = useRef(open);
  const setOpen = useCallback(
    (next: OpenConfigFile | null | ((current: OpenConfigFile | null) => OpenConfigFile | null)): void => {
      latest.current = typeof next === "function" ? next(latest.current) : next;
      showOpen(latest.current);
    },
    [],
  );
  // The saves on their way, by file. A read of such a file waits for its save: read before the
  // write and answered after it, the older text would show as an unsaved edit.
  const saves = useRef(new Map<string, Promise<boolean>>());
  const [savingFiles, setSavingFiles] = useState<ReadonlySet<string>>(new Set());
  const saving = open !== null && savingFiles.has(fileKey(open.file.place, open.file.path));

  // A comparison is of one file: another one opened ends it, and coming back does not start it again.
  const [compared, setCompared] = useState<{ readonly file: string; readonly text: string } | null>(null);
  const openKey = open === null ? null : fileKey(open.file.place, open.file.path);
  useEffect(() => {
    setCompared((current) => (current?.file === openKey ? current : null));
  }, [openKey]);

  const load = async (place: ConfigPlace, rest: string): Promise<OpenConfigFile | null> => {
    await saves.current.get(fileKey(place, rest));
    const content = await place.client.files.within(place.workspace).read(place.root, rest);
    if (content._tag !== "Text") {
      say(`${rest} is not a text file`);
      return null;
    }
    const entry = indexes.get(place.id)?.files.find((file) => file.path === rest);
    return {
      file: editorFileOf(place, rest, content.text, entry),
      revision: content.revision,
      draft: content.text,
    };
  };

  const replace = (next: OpenConfigFile, said?: string): void => {
    setOpen(next);
    setTrail([]);
    say(said ?? null);
  };

  const show = (place: ConfigPlace, rest: string, said?: string): void => {
    if (dirty && !window.confirm(`Leave ${open.file.path} without saving it?`)) return;
    load(place, rest)
      .then((next) => next !== null && replace(next, said))
      .catch((error: unknown) => say(messageOf(error)));
  };

  const showFrom = (
    place: ConfigPlace,
    rest: string,
    from: { readonly place: ConfigPlace; readonly rest: string },
  ): void => {
    if (dirty && !window.confirm(`Leave ${open.file.path} without saving it?`)) return;
    Promise.all([load(from.place, from.rest), load(place, rest)])
      .then(([back, next]) => {
        if (back === null || next === null) return;
        setOpen(next);
        setTrail([back.file]);
        say(null);
      })
      .catch((error: unknown) => say(messageOf(error)));
  };

  const compare = (place: ConfigPlace, rest: string, builtin: ConfigPlace): void => {
    const key = fileKey(place, rest);
    const isOpen = openKey === key;
    if (!isOpen && dirty && !window.confirm(`Leave ${open.file.path} without saving it?`)) return;
    Promise.all([isOpen ? undefined : load(place, rest), load(builtin, rest)])
      .then(([next, shipped]) => {
        if (next === null || shipped === null) return;
        if (next !== undefined) replace(next);
        // Another file opened while the built-in was read: it stays.
        else if (
          latest.current === null ||
          fileKey(latest.current.file.place, latest.current.file.path) !== key
        )
          return;
        setCompared({ file: key, text: shipped.draft });
      })
      .catch((error: unknown) => say(messageOf(error)));
  };

  const write = async ({ file, draft, revision }: OpenConfigFile): Promise<boolean> => {
    const { place, path } = file;
    try {
      const saved = await place.client.files.within(place.workspace).save(place.root, path, draft, revision);
      // Only what is on disk moves: what was typed since stays in the draft, unsaved, and another
      // file opened meanwhile stays open.
      setOpen((current) =>
        current !== null && current.file.place.id === place.id && current.file.path === path
          ? { ...current, file: { ...current.file, text: draft }, revision: saved.revision }
          : current,
      );
      say(`Saved ${path}`);
      refresh();
      return true;
    } catch (error) {
      say(
        error instanceof ClientError && error.status === 409
          ? `${path} changed on disk since it was opened: copy your edits, then Cancel to read it again`
          : messageOf(error),
      );
      return false;
    }
  };
  const latestWrite = useRef(write);
  latestWrite.current = write;

  const save = useCallback(async (): Promise<boolean> => {
    const now = latest.current;
    if (now === null) return true;
    const key = fileKey(now.file.place, now.file.path);
    const earlier = saves.current.get(key);
    if (earlier !== undefined) {
      if (!(await earlier)) return false;
      const since = latest.current;
      const typed =
        since !== null &&
        fileKey(since.file.place, since.file.path) === key &&
        since.draft !== since.file.text;
      return typed ? save() : true;
    }
    const written = latestWrite.current(now).finally(() => {
      saves.current.delete(key);
      setSavingFiles(new Set(saves.current.keys()));
    });
    saves.current.set(key, written);
    setSavingFiles(new Set(saves.current.keys()));
    return written;
  }, []);

  const follow = async (
    next: ConfigEditorFile,
    verb: string,
    nextTrail: readonly ConfigEditorFile[],
  ): Promise<void> => {
    if (open === null) return;
    if (dirty) {
      const asked = `Save the changes to ${nameOf(open.file.path)} and ${verb} ${nameOf(next.path)}?`;
      if (!window.confirm(asked) || !(await save())) return;
    }
    try {
      const loaded = await load(next.place, next.path);
      if (loaded === null) return;
      // Typed since, while it was saved or the next one was read: that text is nobody's to drop.
      if (latest.current !== null && latest.current.draft !== latest.current.file.text) {
        const name = latest.current.file.path.split("/").at(-1);
        say(`${name} stays open: it was edited meanwhile`);
        return;
      }
      setOpen(loaded);
      setTrail(nextTrail);
    } catch (error) {
      say(messageOf(error));
    }
  };

  useEffect(() => {
    onGuard({
      view: { name: "configuration" },
      dirty,
      subject: open === null ? "Unsaved configuration" : `Unsaved changes to ${open.file.path}`,
      save,
    });
    return () => onGuard(null);
  }, [dirty, open, save, onGuard]);

  const cancel = (): void => {
    if (open === null) return;
    load(open.file.place, open.file.path)
      .then((fresh) => fresh !== null && setOpen(fresh))
      .catch((error: unknown) => say(messageOf(error)));
  };

  const close = (): void => {
    setOpen(null);
    setTrail([]);
  };

  const remove = (): void => {
    if (open === null) return;
    const { place, path } = open.file;
    if (!window.confirm(`Delete ${path}? This cannot be undone.`)) return;
    const files = place.client.files.within(place.workspace);
    Promise.resolve(saves.current.get(fileKey(place, path)))
      .then(() => files.assess(place.root, path))
      .then(({ revision }) => files.remove(place.root, path, revision))
      .then(() => {
        close();
        say(`Deleted ${path}`);
        refresh();
      })
      .catch((error: unknown) => say(messageOf(error)));
  };

  const moved = (place: ConfigPlace, rest: string, said?: string): void => {
    // What was on disk moved as it was: edits not saved yet stay in the editor. Made over from the
    // state as it is, so a draft change in the same turn is kept.
    if (open !== null && dirty) {
      setOpen((current) =>
        current === null
          ? null
          : { ...current, file: editorFileOf(place, rest, current.file.text, undefined) },
      );
      setTrail([]);
      if (said !== undefined) say(said);
    } else show(place, rest, said);
  };

  return {
    open,
    trail,
    dirty,
    saving,
    isOpen: (path) => open !== null && `${open.file.place.id}/${open.file.path}` === path,
    load,
    show,
    showFrom,
    comparing: compared !== null && compared.file === openKey ? compared.text : undefined,
    compare,
    stopComparing: () => setCompared(null),
    replace,
    follow,
    save,
    cancel,
    remove,
    setDraft: (draft) => setOpen((current) => (current === null ? null : { ...current, draft })),
    updateDraft: (change) =>
      setOpen((current) => (current === null ? null : { ...current, draft: change(current.draft) })),
    close,
    moved,
  };
};
