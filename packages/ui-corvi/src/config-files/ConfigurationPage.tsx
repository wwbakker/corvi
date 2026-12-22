/** The Configuration view: the configuration files as files. One tree, with the shipped files
 * (Built-in, read-only) and each workspace a folder at the top (a remote workspace's through its own
 * server); no folder name has meaning, and a file's type is its double extension. A typed file is
 * marked with what is wrong with it, drawn faint when it is turned off, and opens in its type's
 * editor (`editors.tsx`); any other file opens as text. A built-in opens read-only, with "Copy to"
 * a workspace, where the copy shadows it; the copy and the built-in each say so, and the copy is
 * compared with it (`CompareView.tsx`).
 *
 * The tree's rows are drawn by `configTree.tsx`, the open file is `useOpenConfigFile.ts`'s, and
 * what the menus do is `configActions.ts`'s. A move within a place that other files, settings or
 * changes name asks first whether to rewrite those names. A checkout's own `.corvi/` is edited in
 * its change's Files tab. */
import { type CSSProperties, type JSX, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { FileEntry } from "@corvi/ui-file-browser/browser";
import type { ConfigFileTarget, LeaveGuard } from "../app-root/navigation.ts";
import { CollapseButton, CollapsedRail, useCollapsiblePane } from "../app-root/ui/CollapsiblePane.tsx";
import { ResizeHandle, useResizeEdge } from "../app-root/ui/ResizeEdge.tsx";
import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import { useAvailability, useSourceOwner } from "../app-root/sources/sources.ts";
import { FileBrowserPane } from "../file-browser/FileBrowserPane.tsx";
import { useWorkspaces } from "../workspace/client/workspaces.ts";
import { BuiltinView } from "./BuiltinView.tsx";
import { CompareView } from "./CompareView.tsx";
import { compositeProvider } from "./compositeProvider.ts";
import { configActions } from "./configActions.ts";
import { builtinOf, editorFileOf, type ConfigPlace } from "./configFiles.ts";
import {
  BUILTIN,
  decorationOf,
  hidersOf,
  hidesText,
  iconFor,
  pathProblemOf,
  SKILL_FILE,
  skillEntryOf,
  splitPath,
  templatesIn,
  type ConfigIndexes,
} from "./configTree.tsx";
import { editorFor } from "./editors.tsx";
import { useRewriteQuestion } from "./MoveReferencesDialog.tsx";
import { ImportSkillsDialog, type SkillImportTarget } from "./ImportSkillsDialog.tsx";
import { useOpenConfigFile } from "./useOpenConfigFile.ts";

/** Whether the file tree is put away, remembered between visits. */
const TREE_PANE_KEY = "corvi:configuration-tree";
const TREE_NAME = "the configuration files";

/** The tree's width, remembered too. The stylesheet's `.configuration-panes` holds a stored one to the
 * same: the editor keeps `EDITOR_MIN`, and the gap is between them. */
const TREE_WIDTH_KEY = "corvi:configuration-tree-width";
const TREE_DEFAULT = 280;
const TREE_MIN = 200;
const EDITOR_MIN = 400;
const PANES_GAP = 16;

export function ConfigurationPage({
  onGuard,
  target,
  activeChanges,
  onOpenFiles,
}: {
  onGuard: (guard: LeaveGuard | null) => void;
  /** The file to open on arrival; a new value opens another. */
  target: ConfigFileTarget | undefined;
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
        // Each workspace's own server's built-ins: where a block's built-in template opens from.
        reachable: places.map(builtinOf),
      }),
    [places, askRewrite],
  );
  const roots = useMemo(() => [{ id: "configuration", label: "Configuration", provider }], [provider]);

  // What each place's index says of its files: Built-in's and each local workspace's from the start
  // (a built-in hidden in a workspace says so while that folder is closed), a remote workspace's
  // when its folder is opened.
  const [opened, setOpened] = useState<ReadonlySet<string>>(
    () => new Set(target === undefined ? [BUILTIN] : [BUILTIN, target.workspace]),
  );
  const [indexes, setIndexes] = useState<ConfigIndexes>(new Map());
  const openedKey = [...opened].sort().join("\n");
  useEffect(() => {
    let alive = true;
    for (const place of places) {
      if (!opened.has(place.id) && place.client !== local) continue;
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

  const file = useOpenConfigFile({ indexes, say: setNotice, refresh, onGuard });
  const { open, trail } = file;
  // Opened once, when its workspace is among the places: they may still be on their way.
  const arrived = useRef<ConfigFileTarget | undefined>(undefined);
  useEffect(() => {
    const workspace = places.find((one) => one.id === target?.workspace);
    if (target === undefined || workspace === undefined || arrived.current === target) return;
    arrived.current = target;
    const shipped = workspace.client === local ? places.find((one) => one.id === BUILTIN) : undefined;
    file.show(target.builtin ? (shipped ?? builtinOf(workspace)) : workspace, target.path);
  }, [target, places]);
  const say = (text: string): void => setNotice(text);
  const [importing, setImporting] = useState<SkillImportTarget | null>(null);
  const { menuItems, copyOpen, compareOpen, afterMove } = configActions({
    places,
    indexes,
    provider,
    opened: file,
    say,
    refresh,
    importSkills: setImporting,
  });

  const Editor = editorFor(open?.file.type, open?.file.path);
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
  // A link in the open document: beside it, in its own place, with the way back to it.
  const openPath = (path: string): void => {
    if (open === null) return;
    void file.follow(editorFileOf(open.file.place, path, ""), "open", [...trail, open.file]);
  };
  const tree = useCollapsiblePane(TREE_PANE_KEY);
  const panes = useRef<HTMLDivElement>(null);
  const edge = useResizeEdge({
    pref: TREE_WIDTH_KEY,
    initial: TREE_DEFAULT,
    min: TREE_MIN,
    side: "left",
    room: () => {
      if (panes.current === null) return null;
      const { left, width } = panes.current.getBoundingClientRect();
      return {
        fixed: left,
        clamp: (wanted) => Math.max(TREE_MIN, Math.min(wanted, width - EDITOR_MIN - PANES_GAP)),
      };
    },
  });
  // The key the Files tab's list has too; the browser's own controls take the row before it.
  useLeaderGroup("configuration-tree", "l", () => [{ kind: "target", element: tree.button.current }]);
  return (
    <section className="page configuration-page">
      <PageChrome title="Configuration">
        <span className="spacer" />
        {notice && <span className="summary">{notice}</span>}
      </PageChrome>
      <p className="hint">
        Your scripts, prompts, subagent, harness and container profiles, workflow steps and templates, and
        design principles and decisions, as files: each workspace's own, and the ones Corvi ships (Built-in,
        read-only: copy one to a workspace to change it). A file's type is its extension (
        <code>.script.md</code>, <code>.prompt.md</code>, <code>.subagent.md</code>, <code>.harness.md</code>,{" "}
        <code>.container.md</code>, <code>.step.md</code>, <code>.workflow.yaml</code>,{" "}
        <code>.principle.md</code>, <code>.decision.md</code>); a folder with a <code>SKILL.md</code> is a
        skill, given to the agents of the workspace's changes. Folders are yours to arrange. A repository's
        own <code>.corvi/</code>, and the principles and decisions in its <code>docs/</code>, are edited in a
        change's Files tab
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
      <div
        className={tree.collapsed ? "configuration-panes collapsed" : "configuration-panes"}
        ref={panes}
        style={{ "--configuration-tree-width": `${edge.width}px` } as CSSProperties}
      >
        {tree.collapsed && <CollapsedRail pane={tree} name={TREE_NAME} />}
        {/* Hidden, not unmounted, so the tree comes back with its folders and filter as they were. */}
        <div className="configuration-tree" hidden={tree.collapsed}>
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
              // A skill's folder opens as its `SKILL.md`.
              const skill = entry.kind === "directory" && skillEntryOf(indexes, entry.path) !== undefined;
              if (entry.kind !== "file" && !skill) return;
              const { place, rest } = splitPath(skill ? `${entry.path}/${SKILL_FILE}` : entry.path);
              const at = places.find((one) => one.id === place);
              if (at !== undefined && rest !== "") file.show(at, rest);
            }}
            decorate={(entry: FileEntry) => decorationOf(entry, places, indexes)}
            iconFor={(entry) => iconFor(entry, indexes)}
            menuItems={menuItems}
            templates={(dir) => templatesIn(indexes, dir)}
            checkPath={pathProblemOf}
            onChanged={(change) => {
              refresh();
              const shown = open === null ? undefined : `${open.file.place.id}/${open.file.path}`;
              const within = (path: string): boolean =>
                shown !== undefined && (shown === path || shown.startsWith(`${path}/`));
              if (change.type === "deleted" && within(change.path)) file.close();
              if (change.type !== "moved") return;
              // The open file follows its move, once a renamed skill's name is rewritten to match.
              afterMove(change.from, change.to, (said) => {
                const at =
                  shown !== undefined && within(change.from)
                    ? splitPath(`${change.to}${shown.slice(change.from.length)}`)
                    : undefined;
                const place = at === undefined ? undefined : places.find((one) => one.id === at.place);
                if (at !== undefined && place !== undefined) file.moved(place, at.rest, said);
                else if (said !== undefined) say(said);
              });
            }}
          />
          {!tree.collapsed && <CollapseButton pane={tree} name={TREE_NAME} />}
        </div>
        {!tree.collapsed && <ResizeHandle edge={edge} label="Resize the configuration files" />}
        <div className="configuration-editor">
          {open === null ? (
            <p className="hint">Open a file to edit it.</p>
          ) : open.file.place.source === "builtin" ? (
            <BuiltinView
              key={`${open.file.place.id}/${open.file.path}`}
              file={shown ?? open.file}
              workspaces={places.filter((one) => one.source === "workspace")}
              onCopy={copyOpen}
              onOpenPath={openPath}
              hiddenBy={hidersOf(places, indexes, (shown ?? open.file).key).map((one) => ({
                label: `${one.place.label}: ${one.path}`,
                onOpen: () => file.show(one.place, one.path),
              }))}
              back={
                back === undefined
                  ? undefined
                  : {
                      label: back.label ?? back.id,
                      onBack: () => void file.follow(back, "go back to", trail.slice(0, -1)),
                    }
              }
            />
          ) : file.comparing !== undefined ? (
            <CompareView
              key={`${open.file.place.id}/${open.file.path}\n${file.comparing}`}
              file={shown ?? open.file}
              draft={open.draft}
              builtin={file.comparing}
              saving={file.saving}
              onDraft={file.setDraft}
              onSave={() => void file.save()}
              onCancel={file.cancel}
              onBack={file.stopComparing}
            />
          ) : (
            <>
              {openEntry?.shadows !== undefined && (
                <p className="hint">
                  This file {hidesText(openEntry.shadows)}.{" "}
                  <button type="button" className="link" onClick={compareOpen}>
                    Compare with the built-in
                  </button>
                </p>
              )}
              <Editor
                key={`${open.file.place.id}/${open.file.path}`}
                file={shown ?? open.file}
                draft={open.draft}
                notice={null}
                saving={file.saving}
                onDraft={file.setDraft}
                onSave={() => void file.save()}
                onCancel={file.cancel}
                onDelete={file.remove}
                onOpen={(next) => void file.follow(next, "open", [...trail, open.file])}
                onOpenPath={openPath}
                back={
                  back === undefined
                    ? undefined
                    : {
                        label: back.label ?? back.id,
                        onBack: () => void file.follow(back, "go back to", trail.slice(0, -1)),
                      }
                }
              />
            </>
          )}
        </div>
      </div>
      {dialog}
      {importing !== null && (
        <ImportSkillsDialog
          target={importing}
          onClose={() => setImporting(null)}
          onImported={(paths) => {
            setImporting(null);
            refresh();
            setNotice(`Imported ${paths.length === 1 ? (paths[0] ?? "") : `${paths.length} skills`}`);
            const first = paths[0];
            if (first !== undefined) file.show(importing.place, `${first}/${SKILL_FILE}`);
          }}
        />
      )}
    </section>
  );
}
