/**
 * The one-time split of each workspace's old `actions/` folder: scripts and prompts are two kinds
 * now, so a `*.script.md` under `actions/` moves to `scripts/` and a `*.prompt.md` to `prompts/`,
 * each at the same path below it (`actions/review/test.script.md` → `scripts/review/test.script.md`).
 * The `kind:` line those files carried is taken out of every script and prompt of the workspace,
 * wherever it is: the extension says the kind. The line goes as text, so the rest of the
 * frontmatter (comments, order) stays as written.
 *
 * Done once, recorded as `scriptsAndPromptsSplit` in the config file. A file whose new place is
 * taken is left where it is (said on stderr); any other file in `actions/` stays; empty folders left
 * behind are removed. Nothing names a script or a prompt by path in the stored settings, and the
 * shipped ones and the bare names (`workflow`, `brief`) still resolve, so no reference is rewritten.
 * A checkout's `.corvi/` is split the same way (`splitActionsFolder`), when asked: its Files tab
 * offers it while the folder is there (`/api/config/actions-folder`).
 *
 * Runs at server start after Global's files are retired (`retireGlobal.ts`), so a Global file
 * copied into a workspace's `actions/` is split on the same start. A remote server does the same
 * over its own workspaces when it starts on this version.
 */
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Effect } from "effect";

import { typeOf } from "@corvi/contracts/config-files";
import type { ConfigFile } from "@corvi/configuration/config";
import { configFileIntact, configPath, updateConfigFile } from "../../workspace/server/index.ts";

/** The old folder, at a workspace's top. */
const OLD_FOLDER = "actions";

/** Where each kind goes, at a workspace's top. */
const NEW_FOLDERS = { script: "scripts", prompt: "prompts" } as const;

/** Whether `path` is a folder itself: a link to one is not, so the conversion never leaves the
 * workspace through it. */
const isDirectory = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** What is below `dir`: its files and its folders, as paths relative to it, deepest folders first.
 * Symbolic links are neither followed nor listed, so nothing outside is walked or rewritten. */
const entriesUnder = (
  dir: string,
): { readonly files: readonly string[]; readonly folders: readonly string[] } => {
  const files: string[] = [];
  const folders: string[] = [];
  const walk = (at: string): void => {
    let names: readonly string[];
    try {
      names = readdirSync(at);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(at, name);
      let stat;
      try {
        stat = lstatSync(path, { throwIfNoEntry: false });
      } catch {
        continue;
      }
      if (stat?.isDirectory()) {
        walk(path);
        folders.push(relative(dir, path));
      } else if (stat?.isFile()) files.push(relative(dir, path));
    }
  };
  walk(dir);
  return { files, folders };
};

/** Remove `dir` when it is empty; a folder that is not stays. */
const removeIfEmpty = (dir: string): void => {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Not there, or not removable: left as it is.
  }
};

/** A file's text without the top-level `kind:` lines of its frontmatter; the same text when it has
 * none, or no frontmatter. */
const withoutKindLine = (text: string): string => {
  const lines = text.split("\n");
  if (lines[0]?.trimEnd() !== "---") return text;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end === -1) return text;
  const kept = lines.filter((line, index) => index === 0 || index >= end || !/^kind\s*:/.test(line));
  return kept.length === lines.length ? text : kept.join("\n");
};

/** Whether anything — a file, a folder, a link, even a broken one — is at `path`. */
const taken = (path: string): boolean => {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
};

/** Whether a folder on the way from `root` to `dir` is a link: a file moved there would leave the
 * workspace. A folder not there yet is no link; it is made. */
const linkOnTheWay = (root: string, dir: string): boolean => {
  let at = root;
  for (const segment of relative(root, dir).split(sep)) {
    if (segment === "") continue;
    at = join(at, segment);
    try {
      const stat = lstatSync(at, { throwIfNoEntry: false });
      if (stat === undefined) return false;
      if (!stat.isDirectory()) return true;
    } catch {
      return true;
    }
  }
  return false;
};

/** What a split did: the files it moved, and the ones it left where they were, with why. Paths are
 * relative to the folder that was split. */
export type SplitReport = {
  readonly moved: readonly { readonly from: string; readonly to: string }[];
  readonly left: readonly { readonly path: string; readonly why: string }[];
};

/** Split the `actions/` folder at the top of `root` — a workspace's folder, or a checkout's
 * `.corvi/` — and take the `kind:` lines out of the scripts and prompts below `root`. */
export const splitActionsFolder = (root: string): SplitReport => {
  const moved: { from: string; to: string }[] = [];
  const left: { path: string; why: string }[] = [];
  // A root that is a link (a checkout's `.corvi` pointing elsewhere) is not walked: what it holds is
  // not the checkout's.
  if (!isDirectory(root)) return { moved, left };
  const old = join(root, OLD_FOLDER);
  if (isDirectory(old)) {
    const { files, folders } = entriesUnder(old);
    for (const path of files) {
      const type = typeOf(path);
      if (type !== "script" && type !== "prompt") continue;
      const from = join(OLD_FOLDER, path);
      const to = join(NEW_FOLDERS[type], path);
      if (taken(join(root, to))) {
        left.push({ path: from, why: `${to} is already there` });
        continue;
      }
      if (linkOnTheWay(root, dirname(join(root, to)))) {
        left.push({ path: from, why: `a folder on the way to ${to} is a link` });
        continue;
      }
      try {
        mkdirSync(dirname(join(root, to)), { recursive: true });
        renameSync(join(root, from), join(root, to));
        moved.push({ from, to });
      } catch (error) {
        left.push({ path: from, why: `it could not be moved to ${to}: ${String(error)}` });
      }
    }
    // The folders it leaves empty go, deepest first, and so does `actions/` itself when nothing
    // stayed in it — also when it was empty already.
    for (const folder of folders) removeIfEmpty(join(old, folder));
    removeIfEmpty(old);
  }
  for (const path of entriesUnder(root).files) {
    const type = typeOf(path);
    if (type !== "script" && type !== "prompt") continue;
    const at = join(root, path);
    try {
      const text = readFileSync(at, "utf8");
      const kept = withoutKindLine(text);
      if (kept !== text) writeFileSync(at, kept);
    } catch (error) {
      console.error(`${at}: its kind: line could not be taken out: ${String(error)}`);
    }
  }
  return { moved, left };
};

/** Whether `root` still has an `actions/` folder the split would change: one that holds a script or
 * a prompt, or nothing at all (it is removed). One that holds only other files stays as it is, so
 * it is not offered again after a split that had nothing to move. */
export const hasActionsFolder = (root: string): boolean => {
  const old = join(root, OLD_FOLDER);
  if (!isDirectory(root) || !isDirectory(old)) return false;
  let names: readonly string[];
  try {
    names = readdirSync(old);
  } catch {
    return false;
  }
  // Truly empty, it is removed; a link in it is neither moved nor removed, so it is no reason.
  if (names.length === 0) return true;
  const { files } = entriesUnder(old);
  return files.some((path) => {
    const type = typeOf(path);
    return type === "script" || type === "prompt";
  });
};

/** Split one workspace's folder, saying on stderr what stayed and why. */
const splitWorkspace = (workspaceDir: string): void => {
  for (const { path, why } of splitActionsFolder(workspaceDir).left) {
    console.error(`${join(workspaceDir, path)} was left where it is: ${why}`);
  }
};

/** The workspaces' folders beside the config file. */
const workspaceDirsOf = (configDir: string): readonly string[] => {
  const root = join(configDir, "workspaces");
  let names: readonly string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names.map((name) => join(root, name)).filter(isDirectory);
};

/** The config file after the split: the same object when it was done before; otherwise every
 * workspace's files are split (a side effect) and the record says so. */
export const withScriptsAndPromptsSplit = (current: ConfigFile, configDir: string): ConfigFile => {
  if (current.scriptsAndPromptsSplit === true) return current;
  for (const dir of workspaceDirsOf(configDir)) splitWorkspace(dir);
  return { ...current, scriptsAndPromptsSplit: true };
};

/** At server start: split the workspaces' `actions/` folders, once. A config file that does not
 * read is left alone, and the split runs on the first start after it is fixed. */
export const splitScriptsAndPrompts: Effect.Effect<void> = Effect.gen(function* () {
  if (!(yield* configFileIntact())) return;
  const configDir = dirname(configPath());
  yield* updateConfigFile((current) => withScriptsAndPromptsSplit(current, configDir));
});
