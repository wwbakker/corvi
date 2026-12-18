/**
 * The Files tab's file browser: one browser over the change's own folder and each of its
 * checkouts, a root per place, switched in the address bar. A checkout's files carry git's letter
 * for what is uncommitted in them, and a folder that holds such a file a dot. Opening a file shows
 * it in the pane; a file the pane shows from elsewhere (a status row, quick open) switches the
 * browser to its root and reveals it there.
 *
 * Deleting asks the tab's own question first (`DeleteDialog`): what would be lost, as the server
 * sees it, and the delete names that answer's revision.
 */
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { Effect } from "effect";
import type { DeletionAssessment, FilePlaced, FileRootRef } from "@corvi/contracts/files";
import type { LocalStatus } from "@corvi/contracts/integrations/review";
import type { Decoration, FileChange, FileEntry, FileRoot, MarkTone } from "@corvi/ui-file-browser/browser";
import { documentKey, openFoldersOf, seeOpenFolders } from "../../app-root/remember.ts";
import {
  changeKey,
  useChangeClient,
  useSource,
  useSourceAvailability,
} from "../../app-root/sources/sources.ts";
import { checkoutAreaOf, checkoutPlace, type ConfigPlace } from "../../config-files/configFiles.ts";
import { askBeforeLeaving, moveWithReferences } from "../../config-files/compositeProvider.ts";
import { useRewriteQuestion } from "../../config-files/MoveReferencesDialog.tsx";
import { ImportSkillsDialog, type SkillImportTarget } from "../../config-files/ImportSkillsDialog.tsx";
import {
  inSkill,
  renamedSkillText,
  SKILL_FILE,
  skillDecorationOf,
  skillIconOf,
  docsTemplates,
  skillTemplate,
} from "../../config-files/configTree.tsx";
import type { FileProvider } from "@corvi/ui-file-browser/provider";
import { FileBrowserPane } from "../../file-browser/FileBrowserPane.tsx";
import type { ConfigApi, FileApi } from "@corvi/client";
import type { ActionsSplit, ConfigSkillEntry } from "@corvi/contracts/config-files";
import { serverProvider, type DeletionRevisions } from "../../file-browser/serverProvider.ts";
import { DeleteDialog } from "./DeleteDialog.tsx";
import { isChangeRecord, isChangeShelf } from "@corvi/contracts/files";
import { rootOf } from "./treePaths.ts";

/** The letter a file's row and its place in the tree carry: what happened to it in the working
 * tree, else in the index. */
export const letterOf = (file: LocalStatus["files"][number]): string =>
  file.untracked ? "?" : file.worktree !== "." ? file.worktree : file.index;

/** The tone a changed file's letter is coloured with, as the changed-file rows colour it. */
const toneOf = (letter: string): MarkTone =>
  (({ A: "add", "?": "add", D: "del", R: "move", C: "move", U: "conflict" }) as Record<string, MarkTone>)[
    letter
  ] ?? "mod";

/** Whether a folder has a changed file somewhere below it. */
export const holdsChange = (folder: string, changed: ReadonlyMap<string, string>): boolean => {
  for (const path of changed.keys()) if (path.startsWith(`${folder}/`)) return true;
  return false;
};

/** The browser's id for a root: the change folder, or a repository as the change names it. */
const CHANGE_FOLDER = "change";
export const rootIdOf = (repo: string | undefined): string =>
  repo === undefined ? CHANGE_FOLDER : `repo:${repo}`;
const repoOf = (id: string): string | undefined =>
  id === CHANGE_FOLDER ? undefined : id.slice("repo:".length);

/** A checkout's provider whose move of anything in a configuration area (`.corvi/`, `docs/`) asks
 * what names the files it takes along first, and rewrites that on asking (`moveWithReferences`). A
 * move out of its area (or of the area's folder itself) leaves what names the files naming nothing:
 * it says so and moves only when told to (`askBeforeLeaving`). Anything else moves as before. */
const withConfigMoves = (
  provider: FileProvider,
  place: ConfigPlace | undefined,
  askRewrite: Parameters<typeof moveWithReferences>[3]["askRewrite"],
  onPlaced: (placed: FilePlaced) => void,
): FileProvider =>
  place === undefined
    ? provider
    : {
        ...provider,
        move: (from, to) => {
          const area = checkoutAreaOf(from);
          if (area === undefined) return provider.move(from, to);
          return `${from}/` !== area && checkoutAreaOf(to) === area
            ? Effect.map(moveWithReferences(place, from, to, { askRewrite }), onPlaced)
            : Effect.andThen(
                askBeforeLeaving(place, from, `the checkout, outside ${area.slice(0, -1)}`, askRewrite),
                provider.move(from, to),
              );
        },
      };

/** What a move of a checkout's `.corvi/actions/` did, as one line. */
export const splitSummary = (split: ActionsSplit): string => {
  const moved =
    split.moved.length === 0
      ? "Nothing was moved."
      : `Moved ${split.moved.length === 1 ? "1 file" : `${split.moved.length} files`} into scripts/ and prompts/.`;
  const left = split.left.map(({ path, why }) => `${path} (${why})`).join(", ");
  return left === "" ? moved : `${moved} Left where they are: ${left}.`;
};

/** A checkout whose `.corvi/` still has the old `actions/` folder says so above its files, with
 * the move that puts its scripts in `scripts/` and its prompts in `prompts/` — the conversion a
 * workspace's folder had when its server started. The files work where they are meanwhile. */
function ActionsFolderLine({
  config,
  changeId,
  repo,
  generation,
  onMoved,
}: {
  config: ConfigApi;
  changeId: string;
  repo: string;
  /** Read again whenever the checkout's files may have changed. */
  generation: string;
  onMoved: () => void;
}): JSX.Element | null {
  const [present, setPresent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // An unreachable workspace is neither asked nor offered the move; asked again once it is back.
  const availability = useSourceAvailability(useSource());
  const reachable = availability.status._tag === "available";
  // Whether the line is still on screen when a move answers. Set on every mount: development mode
  // mounts an effect twice, and the cleanup between must not leave it false.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!reachable) return;
    const abort = new AbortController();
    config.actionsFolder(rootOf(changeId, repo), { signal: abort.signal }).then(
      (folder) => abort.signal.aborted || setPresent(folder.present),
      () => abort.signal.aborted || setPresent(false),
    );
    return () => abort.abort();
  }, [config, changeId, repo, generation, reachable, availability.generation]);
  if (!present && said === null) return null;
  const move = async (): Promise<void> => {
    setBusy(true);
    try {
      const split = await config.splitActionsFolder(rootOf(changeId, repo));
      if (!mounted.current) return;
      setSaid(splitSummary(split));
      onMoved();
    } catch (error) {
      if (!mounted.current) return;
      setSaid(`The move did not happen: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <p className="hint actions-folder">
      {present && (
        <>
          This checkout still has <code>.corvi/actions/</code>: scripts and prompts have folders of their own
          now. Its files work where they are.{" "}
          <button type="button" className="link" disabled={busy || !reachable} onClick={() => void move()}>
            Move them
          </button>
          {said !== null && " "}
        </>
      )}
      {said}
    </p>
  );
}

/** The delete question that is open: for which entries, and how the browser hears the answer. */
type Asking = {
  readonly root: FileRootRef;
  readonly revisions: DeletionRevisions;
  readonly files: readonly string[];
  readonly answer: (yes: boolean) => void;
};

export function ChangeFiles({
  api,
  workspace,
  changeId,
  repos,
  statuses,
  generationOf,
  finished,
  shown,
  shownBy,
  onOpen,
  onPlaced,
  onMoved,
  onDeleted,
}: {
  api: FileApi;
  /** The context the change's requests run as. */
  workspace?: string;
  changeId: string;
  /** The change's repositories, as it names them. */
  repos: readonly string[];
  statuses: Readonly<Record<string, LocalStatus>>;
  /** Per root, what moves when its files may have come or gone: the tab's polling for the change
   * folder, which no git status speaks for, and a checkout's status. */
  generationOf: (repo: string | undefined) => string;
  /** A finished change's files are a record: nothing is offered that would change them. */
  finished: boolean;
  /** The file the pane shows, if it is one of the change's files. */
  shown: { readonly repo: string | undefined; readonly file: string } | null;
  /** What asked for it to be shown: a new value each time something picks a file (a status row,
   * Go to file…, the browser itself), even the one shown already. */
  shownBy: unknown;
  onOpen: (repo: string | undefined, file: string) => void;
  /** Something was made (a file or a folder) or copied, and where it landed. */
  onPlaced: (repo: string | undefined, placed: FilePlaced, kind: "file" | "folder" | "copied") => void;
  /** Something was renamed or moved: the pane follows a file it shows from inside it. */
  onMoved: (repo: string | undefined, from: string, to: string, placed: FilePlaced) => void;
  onDeleted: (repo: string | undefined, path: string) => void;
}): JSX.Element {
  const [rootId, setRootId] = useState(rootIdOf(shown?.repo));
  // Each pick of a file in another root takes the browser there — a pick, not a render, so the
  // person can still switch away from the shown file's root, and the same pick again comes back.
  const [lastPick, setLastPick] = useState(shownBy);
  // The file that switched the root is held back for that one render: the new root's view then
  // hears of it as news and reveals it, even where the root before had a file of the same name.
  const [switching, setSwitching] = useState(false);
  if (shownBy !== lastPick) {
    setLastPick(shownBy);
    if (shown !== null && rootIdOf(shown.repo) !== rootId) {
      setRootId(rootIdOf(shown.repo));
      setSwitching(true);
    }
  }
  useEffect(() => {
    if (switching) setSwitching(false);
  }, [switching]);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Bumped by a move of `.corvi/actions/`, which no placement of the browser's own reports.
  const [split, setSplit] = useState(0);
  const client = useChangeClient();
  const config = useMemo(() => client.config.within(workspace), [client, workspace]);
  const { askRewrite, dialog } = useRewriteQuestion();
  // Per root: the revisions the delete question answered with, which the provider's delete names,
  // and where the server said the last create, move or copy landed (with git's ignore note).
  const revisions = useRef(new Map<string, DeletionRevisions>());
  const landed = useRef(new Map<string, FilePlaced>());
  const revisionsOf = (id: string): DeletionRevisions => {
    let held = revisions.current.get(id);
    if (held === undefined) {
      held = new Map();
      revisions.current.set(id, held);
    }
    return held;
  };

  const key = repos.join("\n");
  const roots: readonly FileRoot[] = useMemo(
    () =>
      [undefined, ...repos].map((repo) => ({
        id: rootIdOf(repo),
        label: repo === undefined ? "Change folder" : (repo.split("/").pop() ?? repo),
        readOnly: finished,
        provider: withConfigMoves(
          serverProvider(api, rootOf(changeId, repo), {
            revisions: revisionsOf(rootIdOf(repo)),
            onPlaced: (placed) => void landed.current.set(`${rootIdOf(repo)}\n${placed.file}`, placed),
          }),
          repo === undefined ? undefined : checkoutPlace(client, changeId, repo, workspace),
          askRewrite,
          (placed) => void landed.current.set(`${rootIdOf(repo)}\n${placed.file}`, placed),
        ),
      })),
    [api, client, workspace, changeId, key, finished, askRewrite],
  );
  // A repository taken out of the change leaves the browser on the change folder: what is decorated,
  // remembered and opened follows what it shows.
  const rootShown = roots.some((root) => root.id === rootId) ? rootId : rootIdOf(undefined);
  const repo = repoOf(rootShown);

  const changed = useMemo(
    () =>
      new Map((repo === undefined ? [] : (statuses[repo]?.files ?? [])).map((f) => [f.path, letterOf(f)])),
    [repo, statuses],
  );
  // What the checkout's `.corvi/` holds that is a skill: its folders draw and open as skills.
  const [skills, setSkills] = useState<readonly ConfigSkillEntry[]>([]);
  const indexGeneration = `${repo ?? ""}#${generationOf(repo)}#${split}`;
  useEffect(() => {
    let alive = true;
    if (repo === undefined) {
      setSkills([]);
      return;
    }
    config
      .index(rootOf(changeId, repo))
      .then((index) => alive && setSkills(index.skills ?? []))
      .catch(() => alive && setSkills([]));
    return () => {
      alive = false;
    };
  }, [config, changeId, indexGeneration]);
  const skillAt = (entry: FileEntry): ConfigSkillEntry | undefined =>
    entry.kind === "directory" ? skills.find((skill) => skill.path === entry.path) : undefined;
  const [importing, setImporting] = useState<SkillImportTarget | null>(null);
  // What the last rename of a skill's folder did to its name.
  const [skillNotice, setSkillNotice] = useState<string | null>(null);
  const place = repo === undefined ? undefined : checkoutPlace(client, changeId, repo, workspace);

  const decorate = (entry: FileEntry): Decoration | undefined => {
    // The change folder's records and shelves open, but the browser offers nothing the server
    // refuses for them: their own pages (the record's fields, the Shelves list) change them.
    if (repo === undefined) {
      const record = entry.kind === "file" && isChangeRecord(entry.path);
      return record || isChangeShelf(entry.path) ? { readOnly: true } : undefined;
    }
    if (entry.kind === "directory") {
      const skill = skillAt(entry);
      const dirty = holdsChange(entry.path, changed);
      const asSkill = skill === undefined ? undefined : skillDecorationOf(skill);
      // A skill's own mark (a problem) comes first; otherwise git's dot.
      return dirty && asSkill?.mark === undefined
        ? { ...asSkill, mark: { text: "•", tone: "mod", label: "holds uncommitted changes" } }
        : asSkill;
    }
    const letter = changed.get(entry.path);
    return letter === undefined ? undefined : { mark: { text: letter, tone: toneOf(letter) } };
  };
  // The open folders of each root, remembered with the change: under its source as well as its
  // id, the key `forgetChange` drops.
  const memory = documentKey(`tree:${repo ?? ""}`, changeKey(useSource(), changeId));

  /** The tab's own question, for the browser to wait on: yes puts each answer's revision where the
   * provider's delete takes it from. */
  const confirmDelete = (entries: readonly FileEntry[]): Effect.Effect<boolean> =>
    Effect.callback<boolean>((resume) => {
      // The dialog closes after a yes too: only the first answer is the one.
      let answered = false;
      setAsking({
        root: rootOf(changeId, repo),
        revisions: revisionsOf(rootShown),
        files: entries.map((entry) => entry.path),
        answer: (yes) => {
          if (answered) return;
          answered = true;
          resume(Effect.succeed(yes));
        },
      });
      return Effect.sync(() => setAsking(null));
    });

  /** Where the server said `path` landed; just the path when it did not say. */
  const placedAt = (path: string): FilePlaced => {
    const id = `${rootShown}\n${path}`;
    const placed = landed.current.get(id) ?? { file: path };
    landed.current.delete(id);
    return placed;
  };
  /** A skill's folder renamed: its `name` rewritten to the new folder name, on disk, so the skill
   * still reads; then `done`, so a SKILL.md open in the viewer is read with the new name. A failure
   * is said, and the move stands. */
  const renameSkill = (from: string, to: string, done: () => void): void => {
    const provider = roots.find((root) => root.id === rootShown)?.provider;
    if (!skills.some((skill) => skill.path === from) || provider === undefined) {
      done();
      return;
    }
    const skillFile = `${to}/${SKILL_FILE}`;
    const name = to.slice(to.lastIndexOf("/") + 1);
    void Effect.runPromise(
      Effect.gen(function* () {
        const next = renamedSkillText(yield* provider.read(skillFile), to);
        if (next === undefined) return null;
        yield* provider.write(skillFile, next);
        return `Renamed the skill to ${name}`;
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(
            `The folder moved, but its name was not rewritten: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      ),
    ).then((said) => {
      setSkillNotice(said);
      setSplit((count) => count + 1);
      done();
    });
  };

  const changedHere = (change: FileChange): void => {
    switch (change.type) {
      case "created":
        return onPlaced(repo, placedAt(change.path), change.kind === "directory" ? "folder" : "file");
      case "copied":
        return onPlaced(repo, placedAt(change.to), "copied");
      case "moved":
        return renameSkill(change.from, change.to, () =>
          onMoved(repo, change.from, change.to, placedAt(change.to)),
        );
      case "deleted":
        return onDeleted(repo, change.path);
    }
  };

  return (
    <>
      {repo !== undefined && !finished && (
        <ActionsFolderLine
          // One per checkout: what one said, or is moving, is not another's.
          key={repo}
          config={config}
          changeId={changeId}
          repo={repo}
          generation={`${generationOf(repo)}#${split}`}
          onMoved={() => setSplit((count) => count + 1)}
        />
      )}
      {skillNotice !== null && (
        <p className="hint" role="status">
          {skillNotice}
        </p>
      )}
      <FileBrowserPane
        leaderGroup="change-files"
        label="The change's files"
        roots={roots}
        root={rootShown}
        onRootChange={setRootId}
        selected={!switching && shown !== null && rootIdOf(shown.repo) === rootShown ? shown.file : null}
        generation={`${generationOf(repo)}#${split}`}
        expanded={openFoldersOf(memory)}
        onExpandedChange={(open) => seeOpenFolders(memory, open)}
        // A skill's folder opens as its `SKILL.md`.
        onOpen={(entry) =>
          onOpen(repo, skillAt(entry) === undefined ? entry.path : `${entry.path}/${SKILL_FILE}`)
        }
        decorate={decorate}
        iconFor={(entry) => (skillAt(entry) === undefined ? undefined : skillIconOf())}
        // In a checkout's `.corvi/`: a new skill, and skills copied in; in its `docs/`, a design
        // principle or decision.
        templates={(dir) =>
          repo === undefined
            ? []
            : checkoutAreaOf(dir) === "docs/"
              ? docsTemplates
              : checkoutAreaOf(dir) === ".corvi/" && !inSkill(skills, dir)
                ? [skillTemplate]
                : []
        }
        menuItems={(entries) => {
          const [entry] = entries;
          if (
            entries.length !== 1 ||
            entry?.kind !== "directory" ||
            place === undefined ||
            finished ||
            checkoutAreaOf(entry.path) !== ".corvi/" ||
            inSkill(skills, entry.path)
          )
            return [];
          const taken = new Set(
            skills
              .filter((skill) => skill.path.slice(0, Math.max(0, skill.path.lastIndexOf("/"))) === entry.path)
              .map((skill) => skill.name),
          );
          return [
            {
              label: "Import skill…",
              separatorBefore: true,
              run: () =>
                setImporting({ place, into: entry.path, label: `${place.label}/${entry.path}`, taken }),
            },
          ];
        }}
        // The store's names in the change folder (records, shelves): refused before the server would.
        checkPath={(path) =>
          repo === undefined && isChangeRecord(path)
            ? `${path} is a name the change's own records take`
            : repo === undefined && isChangeShelf(path)
              ? `${path} is where the change keeps its shelves`
              : undefined
        }
        confirmDelete={confirmDelete}
        onChanged={changedHere}
      />
      {dialog}
      {importing !== null && (
        <ImportSkillsDialog
          target={importing}
          onClose={() => setImporting(null)}
          onImported={(paths) => {
            setImporting(null);
            setSplit((count) => count + 1);
            const first = paths[0];
            if (first !== undefined) onOpen(repo, `${first}/${SKILL_FILE}`);
          }}
        />
      )}
      {asking && (
        <DeleteDialog
          api={api}
          root={asking.root}
          files={asking.files}
          onClose={() => {
            asking.answer(false);
            setAsking(null);
          }}
          onConfirm={async (answers: readonly DeletionAssessment[]) => {
            for (const { file, revision } of answers) asking.revisions.set(file, revision);
            asking.answer(true);
          }}
        />
      )}
    </>
  );
}
