/** The Configuration view: the configuration files as files. One tree, with the shipped files
 * (Built-in, read-only) and each workspace a folder at the top (a remote workspace's through its own
 * server); no folder name has meaning, and a file's type is its double extension. A typed file is
 * marked with what is wrong with it, drawn faint when it is turned off, and opens in its type's
 * editor (`editors.tsx`); any other file opens as text. A built-in opens read-only, with "Copy to"
 * a workspace, where the copy shadows it.
 *
 * A move within a place that other files, settings or changes name asks first whether to rewrite
 * those names. A checkout's own `.corvi/` is edited in its change's Files tab. */
import { type JSX, useCallback, useEffect, useMemo, useState } from "react";
import { Effect } from "effect";

import { ClientError } from "@corvi/client";
import {
  CONFIG_FILE_LABELS,
  configPathProblem,
  identityOf,
  nameOfIdentity,
  typeOf,
  type ConfigFileType,
  type ConfigIndex,
  type ConfigIndexEntry,
} from "@corvi/contracts/config-files";
import { writeField, writeYamlKey } from "@corvi/markdown/fields";
import { nameOf } from "@corvi/markdown/scoped";
import type { Decoration, FileEntry, FileTemplate, HostMenuItem } from "@corvi/ui-file-browser/browser";
import { errorMessage, type FileBrowserError } from "@corvi/ui-file-browser/provider";
import type { LeaveGuard } from "../app-root/navigation.ts";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import {
  BoltIcon,
  HarnessIcon,
  PlanIcon,
  SubagentsIcon,
  TerminalIcon,
  WorkflowIcon,
} from "../app-root/ui/icons.tsx";
import { useAvailability, useSourceOwner } from "../app-root/sources/sources.ts";
import { FileBrowserPane } from "../file-browser/FileBrowserPane.tsx";
import { useWorkspaces } from "../workspace/client/workspaces.ts";
import { compositeProvider } from "./compositeProvider.ts";
import {
  BUILTIN_LABEL,
  copyPathIn,
  editorFileOf,
  type ConfigEditorFile,
  type ConfigPlace,
} from "./configFiles.ts";
import { BuiltinView } from "./BuiltinView.tsx";
import { editorFor } from "./editors.tsx";
import { useRewriteQuestion } from "./MoveReferencesDialog.tsx";
import { starters } from "./starters.ts";

const BUILTIN = BUILTIN_LABEL;

/** The built-in harness profiles' names are theirs alone (a workspace file of one is refused): a
 * copy of one gets a name of its own. */
const copyNameOf = (rest: string): string =>
  typeOf(rest) === "harness" ? rest.replace(/\.harness\.md$/, "-custom.harness.md") : rest;

/** A built-in harness profile's copy is a profile of its own, based on the built-in: without
 * `basedOnHarnessProfile:` a profile is based on `pi`, which another harness's cannot be. */
const copyTextOf = (rest: string, text: string): string =>
  typeOf(rest) === "harness"
    ? (writeField(text, "basedOnHarnessProfile", nameOfIdentity(identityOf(rest) ?? rest)) ?? text)
    : text;

/** Each type's icon in the tree, as the rest of the app draws its kind. */
const TYPE_ICONS: Readonly<Record<ConfigFileType, (props: { title: string }) => JSX.Element>> = {
  script: TerminalIcon,
  prompt: BoltIcon,
  harness: HarnessIcon,
  subagent: SubagentsIcon,
  step: PlanIcon,
  workflow: WorkflowIcon,
};

const iconFor = (entry: FileEntry): JSX.Element | undefined => {
  const type = entry.kind === "file" ? typeOf(entry.path) : undefined;
  if (type === undefined) return undefined;
  const Icon = TYPE_ICONS[type];
  return (
    <span className="fb-icon config-type-icon" aria-hidden="true">
      <Icon title={CONFIG_FILE_LABELS[type]} />
    </span>
  );
};

/** A path of the tree: its place's folder and the path inside it. */
const splitPath = (path: string): { readonly place: string; readonly rest: string } => {
  const slash = path.indexOf("/");
  return slash < 0 ? { place: path, rest: "" } : { place: path.slice(0, slash), rest: path.slice(slash + 1) };
};

/** A file open in the editor: where it is, what it holds on disk, and the draft. */
type Open = {
  readonly file: ConfigEditorFile;
  readonly revision: string;
  readonly draft: string;
};

export function ConfigurationPage({
  onGuard,
  activeChanges,
  onOpenFiles,
}: {
  onGuard: (guard: LeaveGuard | null) => void;
  /** The changes not finished yet: their Files tabs are where a repository's `.corvi/` is edited. */
  activeChanges: readonly { readonly source: string; readonly id: string; readonly title: string }[];
  onOpenFiles: (change: { readonly source: string; readonly id: string }) => void;
}): JSX.Element {
  const { workspaces } = useWorkspaces();
  const owner = useSourceOwner();
  const availability = useAvailability();
  const local = owner.clientFor("");
  const places: readonly ConfigPlace[] = useMemo(
    () => [
      { id: BUILTIN, label: BUILTIN, source: "builtin", client: local, root: { _tag: "builtin" } },
      ...workspaces.map((workspace): ConfigPlace => {
        // A remote workspace is its own server's: asked through the gateway, as its workspace there.
        const remote = workspace.remote?.workspace;
        const id = remote ?? workspace.id;
        return {
          id: workspace.id,
          label: workspace.name,
          source: "workspace",
          workspace: id,
          client: remote === undefined ? local : owner.clientFor(workspace.id),
          root: { _tag: "workspace", workspace: id },
        };
      }),
    ],
    // A remote's client is bound to the target it was made for: made again when that target, or
    // whether it can be reached, changes.
    [
      workspaces
        .map((one) => {
          const entry = availability.entries[one.id];
          return `${one.id}:${one.name}:${one.remote?.workspace ?? ""}:${entry?.generation ?? ""}:${entry?.status._tag ?? ""}`;
        })
        .join("\n"),
      local,
      owner,
    ],
  );

  const [notice, setNotice] = useState<string | null>(null);
  const { askRewrite, dialog } = useRewriteQuestion();
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);

  const provider = useMemo(
    () =>
      compositeProvider(places, {
        askRewrite,
        onRewritten: (count) => setNotice(`${count} reference${count === 1 ? "" : "s"} rewritten`),
      }),
    [places, askRewrite],
  );
  const roots = useMemo(() => [{ id: "configuration", label: "Configuration", provider }], [provider]);

  // What each place's index says of its files, read when its folder is open: a remote workspace's
  // is not asked for until then.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set([BUILTIN]));
  const [indexes, setIndexes] = useState<ReadonlyMap<string, ConfigIndex>>(new Map());
  const openedKey = [...opened].sort().join("\n");
  useEffect(() => {
    let alive = true;
    for (const place of places) {
      if (!opened.has(place.id)) continue;
      place.client.config
        .within(place.workspace)
        .index(place.root)
        .then((index) => alive && setIndexes((all) => new Map(all).set(place.id, index)))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [places, openedKey, generation]);
  const entryOf = (path: string): ConfigIndexEntry | undefined => {
    const { place, rest } = splitPath(path);
    return indexes.get(place)?.files.find((file) => file.path === rest);
  };

  // The open file, and the files opened before it from its editor (a block's template).
  const [open, setOpen] = useState<Open | null>(null);
  const [trail, setTrail] = useState<readonly ConfigEditorFile[]>([]);
  const dirty = open !== null && open.draft !== open.file.text;
  const say = (text: string): void => setNotice(text);

  /** Copy a file to `to`; a built-in is read as it ships (the place a block's template was opened
   * from names the same files) and copied as `copyTextOf` says. */
  const copyOut = (from: ConfigEditorFile | string, to: string): Effect.Effect<void, FileBrowserError> => {
    const path = typeof from === "string" ? from : `${from.place.id}/${from.path}`;
    const { place, rest } = splitPath(path);
    const builtin = typeof from === "string" ? place === BUILTIN : from.place.source === "builtin";
    if (!builtin) return provider.copy(path, to);
    const source = typeof from === "string" ? rest : from.path;
    return Effect.flatMap(provider.read(`${BUILTIN}/${source}`), (text) =>
      provider.create(to, "file", copyTextOf(source, text)),
    );
  };

  const load = async (place: ConfigPlace, rest: string): Promise<Open | null> => {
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
  const show = (place: ConfigPlace, rest: string): void => {
    if (dirty && !window.confirm(`Leave ${open.file.path} without saving it?`)) return;
    load(place, rest)
      .then((next) => {
        if (next === null) return;
        setOpen(next);
        setTrail([]);
        setNotice(null);
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
  };

  const save = useCallback(async (): Promise<boolean> => {
    if (open === null) return true;
    const { place, path } = open.file;
    try {
      const saved = await place.client.files
        .within(place.workspace)
        .save(place.root, path, open.draft, open.revision);
      setOpen({ file: { ...open.file, text: open.draft }, revision: saved.revision, draft: open.draft });
      say(`Saved ${path}`);
      refresh();
      return true;
    } catch (error) {
      say(
        error instanceof ClientError && error.status === 409
          ? `${path} changed on disk since it was opened: copy your edits, then Cancel to read it again`
          : error instanceof Error
            ? error.message
            : String(error),
      );
      return false;
    }
  }, [open, refresh]);

  /** From the open file to one its editor names (a block's template, or the one it was opened
   * from): edits not yet saved are saved on the way, once the user agrees, as one step. */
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
      setOpen(loaded);
      setTrail(nextTrail);
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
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
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
  };
  const remove = (): void => {
    if (open === null) return;
    const { place, path } = open.file;
    if (!window.confirm(`Delete ${path}? This cannot be undone.`)) return;
    const files = place.client.files.within(place.workspace);
    files
      .assess(place.root, path)
      .then(({ revision }) => files.remove(place.root, path, revision))
      .then(() => {
        setOpen(null);
        setTrail([]);
        say(`Deleted ${path}`);
        refresh();
      })
      .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
  };

  /** Turn a typed file on or off: its `enabled` rewritten in place (removed when on). */
  const toggle = (entry: FileEntry, on: boolean): void => {
    const turned = (text: string): string | undefined =>
      typeOf(entry.path) === "workflow"
        ? writeYamlKey(text, "enabled", on ? undefined : false)
        : writeField(text, "enabled", on ? undefined : false);
    // The open file with edits not yet saved: turned in the editor, saved with the rest.
    if (open !== null && dirty && `${open.file.place.id}/${open.file.path}` === entry.path) {
      const next = turned(open.draft);
      if (next === undefined) say(`${entry.path} does not read: fix it first`);
      else {
        setOpen({ ...open, draft: next });
        say(`Turned ${on ? "on" : "off"} in the editor: save to keep it`);
      }
      return;
    }
    const run = Effect.gen(function* () {
      const text = yield* provider.read(entry.path);
      const next = turned(text);
      if (next === undefined) return `${entry.path} does not read: fix it first`;
      yield* provider.write(entry.path, next);
      return `${entry.path} turned ${on ? "on" : "off"}`;
    });
    Effect.runPromise(Effect.catch(run, (error) => Effect.succeed(errorMessage(error))))
      .then((said) => {
        say(said);
        refresh();
        if (open !== null && `${open.file.place.id}/${open.file.path}` === entry.path) cancel();
      })
      .catch(() => undefined);
  };

  const decorate = (entry: FileEntry): Decoration | undefined => {
    const { place, rest } = splitPath(entry.path);
    if (rest === "") {
      const at = places.find((one) => one.id === place);
      // The place itself stays. A workspace's files are made and changed as anywhere; the shipped
      // files are read-only, so nothing is made, renamed or deleted in Built-in.
      return at?.source === "builtin"
        ? {
            fixed: true,
            readOnly: true,
            title: "Built-in: the files Corvi ships, read-only — copy one to a workspace to change it",
          }
        : { fixed: true, title: `workspace ${at?.label ?? place}` };
    }
    if (entry.kind !== "file") return undefined;
    const found = entryOf(entry.path);
    if (found === undefined) return undefined;
    const problems = found.problems ?? [];
    const warnings = found.warnings ?? [];
    const what = `${found.label ?? found.id} — ${CONFIG_FILE_LABELS[found.type]} (${found.key})`;
    const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
    return {
      ...(found.enabled === false ? { dimmed: true } : {}),
      ...(problems.length > 0
        ? {
            mark: {
              text: String(problems.length),
              tone: "error" as const,
              label: `${counted(problems.length, "problem")}: ${problems.join("; ")}`,
            },
          }
        : warnings.length > 0
          ? {
              mark: {
                text: String(warnings.length),
                tone: "warn" as const,
                label: `${counted(warnings.length, "warning")}: ${warnings.join("; ")}`,
              },
            }
          : {}),
      title: [what, found.enabled === false ? "turned off" : "", ...problems, ...warnings]
        .filter(Boolean)
        .join("\n"),
    };
  };

  const menuItems = (entries: readonly FileEntry[]): readonly HostMenuItem[] => {
    if (entries.length !== 1) return [];
    const [entry] = entries;
    const found = entry === undefined ? undefined : entryOf(entry.path);
    if (entry === undefined || found === undefined) return [];
    const on = found.enabled === false;
    const { place, rest } = splitPath(entry.path);
    const copies = places
      .filter((other) => other.id !== place && other.source !== "builtin")
      .flatMap((other) => {
        const to = copyPathIn(place === BUILTIN ? copyNameOf(rest) : rest);
        return to === undefined ? [] : [{ other, to }];
      })
      .map(({ other, to }, index): HostMenuItem => ({
        label: `Copy to ${other.label}`,
        separatorBefore: index === 0,
        run: () =>
          void Effect.runPromise(
            Effect.match(copyOut(entry.path, `${other.id}/${to}`), {
              onFailure: (error) => say(errorMessage(error)),
              onSuccess: () => {
                say(`Copied to ${other.label} as ${to}`);
                refresh();
              },
            }),
          ),
      }));
    // A built-in is read-only: copying it is how it is changed, or turned on.
    if (place === BUILTIN) return copies;
    return [
      { label: on ? "Turn on" : "Turn off", run: () => toggle(entry, on), separatorBefore: true },
      ...copies,
    ];
  };

  /** Copy the open built-in to a workspace, and open the copy. */
  const copyOpen = (to: ConfigPlace): void => {
    if (open === null) return;
    const target = copyPathIn(copyNameOf(open.file.path));
    if (target === undefined) return;
    Effect.runPromise(
      Effect.match(copyOut(open.file, `${to.id}/${target}`), {
        onFailure: (error) => say(errorMessage(error)),
        onSuccess: () => {
          refresh();
          // The copy opens, and then says where it came from: opening clears the notice.
          void load(to, target)
            .then((next) => {
              if (next === null) return;
              setOpen(next);
              setTrail([]);
              say(`Copied to ${to.label} as ${target}`);
            })
            .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
        },
      }),
    ).catch(() => undefined);
  };

  // The places' tops hold files of the user's own; the shipped files take none.
  const templates = (dir: string): readonly FileTemplate[] =>
    dir === "" || splitPath(dir).place === BUILTIN
      ? []
      : starters.map((one) => ({ label: one.label, name: one.name, content: Effect.succeed(one.text) }));

  const Editor = editorFor(open?.file.type);
  // The open file as the index says now: its label, whether it is off, its problems — an index
  // that arrives (or changes) after the file was opened still reaches its editor.
  const openFile = open?.file;
  const openEntry =
    openFile && indexes.get(openFile.place.id)?.files.find((file) => file.path === openFile.path);
  const shown = useMemo(
    () => openFile && editorFileOf(openFile.place, openFile.path, openFile.text, openEntry),
    [openFile, openEntry],
  );
  const back = trail.at(-1);
  return (
    <section className="page configuration-page">
      <PageChrome title="Configuration">
        <span className="spacer" />
        {notice && <span className="summary">{notice}</span>}
      </PageChrome>
      <p className="hint">
        Your scripts, prompts, subagent and harness profiles, workflow steps and templates, as files: each
        workspace's own, and the ones Corvi ships (Built-in, read-only: copy one to a workspace to change it).
        A file's type is its extension (<code>.script.md</code>, <code>.prompt.md</code>,{" "}
        <code>.subagent.md</code>, <code>.harness.md</code>, <code>.step.md</code>,{" "}
        <code>.workflow.yaml</code>); folders are yours to arrange. A repository's own <code>.corvi/</code> is
        edited in a change's Files tab
        {activeChanges.length === 0 ? "." : ":"}
      </p>
      {activeChanges.length > 0 && (
        <ul
          className="configuration-changes"
          aria-label="changes whose Files tab edits their repositories' configuration"
        >
          {activeChanges.map((change) => (
            <li key={`${change.source}\n${change.id}`}>
              <button type="button" className="link" onClick={() => onOpenFiles(change)}>
                {change.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="configuration-panes">
        <div className="configuration-tree">
          <FileBrowserPane
            leaderGroup="configuration"
            label="Configuration files"
            roots={roots}
            generation={generation}
            selected={open === null ? null : `${open.file.place.id}/${open.file.path}`}
            onExpandedChange={(expanded) => {
              const tops = new Set([...expanded].map((path) => splitPath(path).place));
              tops.add(BUILTIN);
              if ([...tops].some((top) => !opened.has(top))) setOpened(new Set([...opened, ...tops]));
            }}
            onOpen={(entry) => {
              if (entry.kind !== "file") return;
              const { place, rest } = splitPath(entry.path);
              const at = places.find((one) => one.id === place);
              if (at !== undefined && rest !== "") show(at, rest);
            }}
            decorate={decorate}
            iconFor={iconFor}
            menuItems={menuItems}
            templates={templates}
            checkPath={(path) => {
              const { place, rest } = splitPath(path);
              if (rest === "") return "Built-in and the workspaces are not files: make it inside a workspace";
              if (place === BUILTIN) return "the shipped files are read-only: copy one to a workspace";
              return configPathProblem(rest);
            }}
            onChanged={(change) => {
              refresh();
              if (open === null) return;
              const shown = `${open.file.place.id}/${open.file.path}`;
              if (
                change.type === "deleted" &&
                (shown === change.path || shown.startsWith(`${change.path}/`))
              ) {
                setOpen(null);
                setTrail([]);
              }
              if (change.type === "moved" && (shown === change.from || shown.startsWith(`${change.from}/`))) {
                const { place, rest } = splitPath(`${change.to}${shown.slice(change.from.length)}`);
                const at = places.find((one) => one.id === place);
                // The open file follows its move, its edits with it: what was on disk moved as it was.
                if (at !== undefined && dirty) {
                  setOpen({ ...open, file: editorFileOf(at, rest, open.file.text, undefined) });
                  setTrail([]);
                } else if (at !== undefined) show(at, rest);
              }
            }}
          />
        </div>
        <div className="configuration-editor">
          {open === null ? (
            <p className="hint">Open a file to edit it.</p>
          ) : open.file.place.source === "builtin" ? (
            <BuiltinView
              key={`${open.file.place.id}/${open.file.path}`}
              file={shown ?? open.file}
              workspaces={places.filter((one) => one.source === "workspace")}
              onCopy={copyOpen}
              back={
                back === undefined
                  ? undefined
                  : {
                      label: back.label ?? back.id,
                      onBack: () => void follow(back, "go back to", trail.slice(0, -1)),
                    }
              }
            />
          ) : (
            <Editor
              key={`${open.file.place.id}/${open.file.path}`}
              file={shown ?? open.file}
              draft={open.draft}
              notice={null}
              onDraft={(draft) => setOpen({ ...open, draft })}
              onSave={() => void save()}
              onCancel={cancel}
              onDelete={remove}
              onOpen={(next) => void follow(next, "open", [...trail, open.file])}
              back={
                back === undefined
                  ? undefined
                  : {
                      label: back.label ?? back.id,
                      onBack: () => void follow(back, "go back to", trail.slice(0, -1)),
                    }
              }
            />
          )}
        </div>
      </div>
      {dialog}
    </section>
  );
}
