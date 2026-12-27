/**
 * The Files tab's file browser: the change's own folder, with each repository's checkout a directory
 * in it (`changeTree.ts`). A checkout's files carry git's letter for what is uncommitted in them, and
 * a folder that holds such a file a dot. Opening a file shows it in the pane; a file the pane shows
 * from elsewhere (a status row, quick open) is revealed in the tree.
 *
 * Deleting asks the tab's own question first (`DeleteDialog`): what would be lost, as the server
 * sees it, and the delete names that answer's revision.
 */
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { Effect } from "effect";
import type { DeletionAssessment, FilePlaced } from "@corvi/contracts/files";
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
import { askBeforeLeaving, moveInCheckout, type AskRewrite } from "../../config-files/compositeProvider.ts";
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
import { putInRoot, serverProvider, type DeletionRevisions } from "../../file-browser/serverProvider.ts";
import {
  changeTreeProvider,
  directoryOf,
  placeOf,
  treePathOf,
  type PutAcross,
  type TreePlace,
} from "./changeTree.ts";
import { DeleteDialog, type DeletionTarget } from "../../file-browser/DeleteDialog.tsx";
import { isChangeRecord, isChangeShelf } from "@corvi/contracts/files";
import { rootOf } from "../../file-browser/treePaths.ts";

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

/** A checkout's provider whose moves go through `moveInCheckout`: in a configuration area, what
 * names the files moved is asked about first. */
const withConfigMoves = (
  provider: FileProvider,
  place: ConfigPlace | undefined,
  askRewrite: AskRewrite,
  onPlaced: (placed: FilePlaced) => void,
): FileProvider =>
  place === undefined
    ? provider
    : {
        ...provider,
        // Where it landed is noted as the plain provider notes its own (a second note is the same).
        move: (from, to) =>
          Effect.map(
            moveInCheckout(place, from, to, { askRewrite, move: provider.move(from, to) }),
            (placed) => {
              if (placed !== undefined) onPlaced(placed);
            },
          ),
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
          {directoryOf(repo)} still has <code>.corvi/actions/</code>: scripts and prompts have folders of
          their own now. Its files work where they are.{" "}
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
  readonly targets: readonly (DeletionTarget & { readonly revisions: DeletionRevisions })[];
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
  onOpen: (repo: string | undefined, file: string) => void;
  /** Something was made (a file or a folder) or copied, and where it landed. */
  onPlaced: (repo: string | undefined, placed: FilePlaced, kind: "file" | "folder" | "copied") => void;
  /** Something was renamed or moved: the pane follows a file it shows from inside it. */
  onMoved: (from: TreePlace, to: TreePlace, placed: FilePlaced) => void;
  onDeleted: (repo: string | undefined, path: string) => void;
}): JSX.Element {
  const [asking, setAsking] = useState<Asking | null>(null);
  // Bumped by a move of `.corvi/actions/`, which no placement of the browser's own reports.
  const [split, setSplit] = useState(0);
  const client = useChangeClient();
  const config = useMemo(() => client.config.within(workspace), [client, workspace]);
  const { askRewrite, dialog } = useRewriteQuestion();
  // Per root, the revisions the delete question answered with, which the provider's delete names; and
  // per path of the tree, where the server said the last create, move or copy landed (with git's
  // ignore note).
  const revisions = useRef(new Map<string | undefined, DeletionRevisions>());
  const landed = useRef(new Map<string, FilePlaced>());
  const revisionsOf = (repo: string | undefined): DeletionRevisions => {
    let held = revisions.current.get(repo);
    if (held === undefined) {
      held = new Map();
      revisions.current.set(repo, held);
    }
    return held;
  };

  const key = repos.join("\n");
  const roots: readonly FileRoot[] = useMemo(() => {
    const providerOf = (repo: string | undefined): FileProvider => {
      const onPlaced = (placed: FilePlaced): void =>
        void landed.current.set(treePathOf(repo, placed.file), placed);
      return withConfigMoves(
        serverProvider(api, rootOf(changeId, repo), { revisions: revisionsOf(repo), onPlaced }),
        repo === undefined ? undefined : checkoutPlace(client, changeId, repo, workspace),
        askRewrite,
        onPlaced,
      );
    };
    const across: PutAcross = (verb, from, to) =>
      Effect.gen(function* () {
        // What names a checkout's configuration cannot follow it out: said first, as for any move
        // out of `.corvi/` or `docs/`.
        if (verb === "move" && from.repo !== undefined && checkoutAreaOf(from.file) !== undefined)
          yield* askBeforeLeaving(
            checkoutPlace(client, changeId, from.repo, workspace),
            from.file,
            to.repo === undefined ? "the change folder" : directoryOf(to.repo),
            askRewrite,
          );
        const placed = yield* putInRoot(
          api,
          verb,
          { root: rootOf(changeId, from.repo), file: from.file },
          { root: rootOf(changeId, to.repo), file: to.file },
        );
        landed.current.set(treePathOf(to.repo, placed.file), placed);
      });
    return [
      {
        id: "change",
        label: "Change folder",
        readOnly: finished,
        provider: changeTreeProvider(repos, providerOf, across),
      },
    ];
  }, [api, client, workspace, changeId, key, finished, askRewrite]);

  // The open folders, remembered with the change: under its source as well as its id, the key
  // `forgetChange` drops.
  const memory = documentKey("tree", changeKey(useSource(), changeId));
  const [expanded, setExpanded] = useState(() => openFoldersOf(memory));
  const [top, setTop] = useState("");
  // The repositories looked into: only their configuration is asked of the server.
  const openRepos = repos.filter(
    (repo) => expanded.has(directoryOf(repo)) || placeOf(repos, top).repo === repo || shown?.repo === repo,
  );

  // Every uncommitted file of the change, by its path in the tree.
  const changed = useMemo(
    () =>
      new Map(
        repos.flatMap((repo) =>
          (statuses[repo]?.files ?? []).map((file) => [treePathOf(repo, file.path), letterOf(file)] as const),
        ),
      ),
    [key, statuses],
  );
  // What each open checkout's `.corvi/` holds that is a skill: its folders draw and open as skills.
  // Asked again for a repository only when its own files may have changed.
  const [skillsOf, setSkillsOf] = useState<ReadonlyMap<string, readonly ConfigSkillEntry[]>>(new Map());
  const asked = useRef({ config, generations: new Map<string, string>() });
  const indexGeneration = openRepos.map((repo) => `${repo}#${generationOf(repo)}#${split}`).join("\n");
  useEffect(() => {
    if (asked.current.config !== config) asked.current = { config, generations: new Map() };
    const { generations } = asked.current;
    for (const repo of [...generations.keys()]) if (!openRepos.includes(repo)) generations.delete(repo);
    for (const repo of openRepos) {
      const generation = `${generationOf(repo)}#${split}`;
      if (generations.get(repo) === generation) continue;
      generations.set(repo, generation);
      const answered = (skills: readonly ConfigSkillEntry[]): void => {
        // Only the latest question's answer counts.
        if (asked.current.generations !== generations || generations.get(repo) !== generation) return;
        setSkillsOf((all) => new Map(all).set(repo, skills));
      };
      config.index(rootOf(changeId, repo)).then(
        (index) => answered(index.skills ?? []),
        () => answered([]),
      );
    }
  }, [config, changeId, indexGeneration]);
  /** The skills, by their folders' paths in the tree. */
  const skills = useMemo(
    () =>
      repos.flatMap((repo) =>
        (skillsOf.get(repo) ?? []).map((skill) => ({ ...skill, path: treePathOf(repo, skill.path) })),
      ),
    [key, skillsOf],
  );
  const skillAt = (entry: FileEntry): ConfigSkillEntry | undefined =>
    entry.kind === "directory" ? skills.find((skill) => skill.path === entry.path) : undefined;
  const [importing, setImporting] = useState<{
    readonly repo: string;
    readonly target: SkillImportTarget;
  } | null>(null);
  // What the last rename of a skill's folder did to its name.
  const [skillNotice, setSkillNotice] = useState<string | null>(null);

  const decorate = (entry: FileEntry): Decoration | undefined => {
    const { repo, file } = placeOf(repos, entry.path);
    // The change folder's records and shelves open, but the browser offers nothing the server
    // refuses for them: their own pages (the record's fields, the Shelves list) change them.
    if (repo === undefined) {
      const record = entry.kind === "file" && isChangeRecord(entry.path);
      return record || isChangeShelf(entry.path) ? { readOnly: true } : undefined;
    }
    if (entry.kind === "directory") {
      const skill = skillAt(entry);
      const dirty = holdsChange(entry.path, changed);
      const asSkill =
        // A repository stays where it is; what is in it changes as anywhere else.
        file === "" ? { fixed: true } : skill === undefined ? undefined : skillDecorationOf(skill);
      // A skill's own mark (a problem) comes first; otherwise git's dot.
      return dirty && asSkill?.mark === undefined
        ? { ...asSkill, mark: { text: "•", tone: "mod", label: "holds uncommitted changes" } }
        : asSkill;
    }
    const letter = changed.get(entry.path);
    return letter === undefined ? undefined : { mark: { text: letter, tone: toneOf(letter) } };
  };
  /** The tab's own question, for the browser to wait on: yes puts each answer's revision where the
   * provider's delete takes it from. */
  const confirmDelete = (entries: readonly FileEntry[]): Effect.Effect<boolean> =>
    Effect.callback<boolean>((resume) => {
      // The dialog closes after a yes too: only the first answer is the one.
      let answered = false;
      setAsking({
        targets: entries.map((entry) => {
          const { repo, file } = placeOf(repos, entry.path);
          return { root: rootOf(changeId, repo), file, name: entry.path, revisions: revisionsOf(repo) };
        }),
        answer: (yes) => {
          if (answered) return;
          answered = true;
          resume(Effect.succeed(yes));
        },
      });
      return Effect.sync(() => setAsking(null));
    });

  /** Where the server said a path of the tree landed, in its root; just the path when it did not. */
  const placedAt = (path: string): FilePlaced => {
    const placed = landed.current.get(path) ?? { file: placeOf(repos, path).file };
    landed.current.delete(path);
    return placed;
  };
  /** A skill's folder renamed: its `name` rewritten to the new folder name, on disk, so the skill
   * still reads; then `done`, so a SKILL.md open in the viewer is read with the new name. A failure
   * is said, and the move stands. */
  const renameSkill = (from: string, to: string, done: () => void): void => {
    const provider = roots[0]?.provider;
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
        return onPlaced(
          placeOf(repos, change.path).repo,
          placedAt(change.path),
          change.kind === "directory" ? "folder" : "file",
        );
      case "copied":
        return onPlaced(placeOf(repos, change.to).repo, placedAt(change.to), "copied");
      case "moved":
        return renameSkill(change.from, change.to, () =>
          onMoved(placeOf(repos, change.from), placeOf(repos, change.to), placedAt(change.to)),
        );
      case "deleted": {
        const { repo, file } = placeOf(repos, change.path);
        return onDeleted(repo, file);
      }
    }
  };

  return (
    <>
      {!finished &&
        openRepos.map((repo) => (
          <ActionsFolderLine
            key={repo}
            config={config}
            changeId={changeId}
            repo={repo}
            generation={`${generationOf(repo)}#${split}`}
            onMoved={() => setSplit((count) => count + 1)}
          />
        ))}
      {skillNotice !== null && (
        <p className="hint" role="status">
          {skillNotice}
        </p>
      )}
      <FileBrowserPane
        leaderGroup="change-files"
        leaderKey="k"
        label="The change's files"
        roots={roots}
        selected={
          shown !== null && (shown.repo === undefined || repos.includes(shown.repo))
            ? treePathOf(shown.repo, shown.file)
            : null
        }
        // Each folder by its own root's: the change folder's polling reads no checkout again.
        generation={(dir) => `${generationOf(placeOf(repos, dir).repo)}#${split}`}
        expanded={expanded}
        onExpandedChange={(open) => {
          seeOpenFolders(memory, open);
          setExpanded(open);
        }}
        onCursorChange={(_, from) => setTop(from)}
        onOpen={(entry) => {
          const { repo, file } = placeOf(repos, entry.path);
          // A skill's folder opens as its `SKILL.md`.
          onOpen(repo, skillAt(entry) === undefined ? file : `${file}/${SKILL_FILE}`);
        }}
        decorate={decorate}
        iconFor={(entry) => (skillAt(entry) === undefined ? undefined : skillIconOf())}
        // In a checkout's `.corvi/`: a new skill, and skills copied in; in its `docs/`, a design
        // principle or decision.
        templates={(dir) => {
          const { repo, file } = placeOf(repos, dir);
          if (repo === undefined) return [];
          const area = checkoutAreaOf(file);
          if (area === "docs/") return docsTemplates;
          return area === ".corvi/" && !inSkill(skills, dir) ? [skillTemplate] : [];
        }}
        menuItems={(entries) => {
          const [entry] = entries;
          if (entries.length !== 1 || entry?.kind !== "directory" || finished) return [];
          const { repo, file } = placeOf(repos, entry.path);
          if (repo === undefined || checkoutAreaOf(file) !== ".corvi/" || inSkill(skills, entry.path))
            return [];
          const place = checkoutPlace(client, changeId, repo, workspace);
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
                setImporting({
                  repo,
                  target: { place, into: file, label: `${place.label}/${file}`, taken },
                }),
            },
          ];
        }}
        // The names taken in the change folder (a repository's, the records', the shelves'): refused
        // before the server would.
        checkPath={(path) => {
          const { repo, file } = placeOf(repos, path);
          if (repo !== undefined)
            return file === "" ? `${path} is where the change has that repository` : undefined;
          if (isChangeRecord(path)) return `${path} is a name the change's own records take`;
          if (isChangeShelf(path)) return `${path} is where the change keeps its shelves`;
          return undefined;
        }}
        confirmDelete={confirmDelete}
        onChanged={changedHere}
      />
      {dialog}
      {importing !== null && (
        <ImportSkillsDialog
          target={importing.target}
          onClose={() => setImporting(null)}
          onImported={(paths) => {
            setImporting(null);
            setSplit((count) => count + 1);
            const first = paths[0];
            if (first !== undefined) onOpen(importing.repo, `${first}/${SKILL_FILE}`);
          }}
        />
      )}
      {asking && (
        <DeleteDialog
          api={api}
          targets={asking.targets.map(({ root, file, name }) => ({ root, file, name }))}
          onClose={() => {
            asking.answer(false);
            setAsking(null);
          }}
          onConfirm={async (answers: readonly DeletionAssessment[]) => {
            asking.targets.forEach(({ revisions: held, file }, index) => {
              const answer = answers[index];
              if (answer !== undefined) held.set(file, answer.revision);
            });
            asking.answer(true);
          }}
        />
      )}
    </>
  );
}
