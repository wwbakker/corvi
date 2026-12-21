import { expect, test } from "bun:test";
import type { Extension } from "@codemirror/state";
import type { DeletionAssessment, LostPath } from "@corvi/contracts/files";

import { fencedCodeLanguages, languageForFile, markdownSource } from "../src/editor/client/languages.ts";
import { holdsChange, letterOf } from "../src/integrations/review/ChangeFiles.tsx";
import { deletionSummary, severalSummary } from "../src/integrations/review/DeleteDialog.tsx";
import { documentKey, forgetChange, openFoldersOf, seeOpenFolders } from "../src/app-root/remember.ts";
import { Effect, Result } from "effect";
import { errorMessage, FileExistsError } from "@corvi/ui-file-browser/provider";
import { memoryProvider } from "@corvi/ui-file-browser/memory-provider";
import { changeTreeProvider, placeOf, treePathOf } from "../src/integrations/review/changeTree.ts";
import { filesTabOf, seeFilesTab } from "../src/integrations/review/filesTabMemory.ts";
import { clampListWidth } from "../src/integrations/review/LocalPane.tsx";
import { goneWith, movedPath, rootOf } from "../src/integrations/review/treePaths.ts";
import { nameSelection } from "../src/integrations/review/NameField.tsx";
import { fuzzyMatch, rankPaths } from "../src/integrations/review/quickOpen.ts";
import { inBatches } from "../src/integrations/review/FocusPane.tsx";
import { bytesOf } from "../src/integrations/review/FileViewer.tsx";

/**
 * The Files tab's file browser, without a renderer: which grammar a file opens with, which
 * folders show that something below them changed, the letter a changed file carries, and the
 * root a file of the tab is in.
 */

const support = (name: string): Extension => {
  const found = fencedCodeLanguages.find((language) => language.name === name)?.support;
  if (found === undefined) throw new Error(`${name} is not bundled`);
  return found;
};

test("a file opens with the bundled grammar its extension names, and plain otherwise", () => {
  expect(languageForFile("src/main.ts")).toBe(support("typescript"));
  expect(languageForFile("App.TSX")).toBe(support("typescript"));
  expect(languageForFile("build.gradle.kts")).toBe(support("kotlin"));
  expect(languageForFile("deploy.sh")).toBe(support("bash"));
  expect(languageForFile("config.yml")).toBe(support("yaml"));
  expect(languageForFile("PLAN.md")).toBe(markdownSource);
  // Nothing bundled for it, or no extension at all: plain text rather than a new grammar.
  expect(languageForFile("main.rs")).toEqual([]);
  expect(languageForFile("Makefile")).toEqual([]);
  expect(languageForFile(".gitignore")).toEqual([]);
  expect(languageForFile("src/.ts")).toEqual([]);
  expect(languageForFile("docs.v2/notes")).toEqual([]);
});

test("a folder shows a change only when a changed file is somewhere below it", () => {
  const changed = new Map([
    ["src/deep/a.ts", "M"],
    ["README.md", "?"],
  ]);
  expect(holdsChange("src", changed)).toBe(true);
  expect(holdsChange("src/deep", changed)).toBe(true);
  expect(holdsChange("sr", changed)).toBe(false);
  expect(holdsChange("docs", changed)).toBe(false);
});

test("a changed file carries the working tree's letter, else the index's", () => {
  const file = { path: "a", staged: false, unstaged: false, untracked: false };
  expect(letterOf({ ...file, index: "?", worktree: "?", untracked: true })).toBe("?");
  expect(letterOf({ ...file, index: "M", worktree: "." })).toBe("M");
  expect(letterOf({ ...file, index: "A", worktree: "D" })).toBe("D");
});

test("sizes read the way people say them", () => {
  expect(bytesOf(5)).toBe("5 B");
  expect(bytesOf(2048)).toBe("2.0 KB");
  expect(bytesOf(3 * 1024 * 1024)).toBe("3.0 MB");
});

test("a tree's open folders are remembered with the change and forgotten with it", () => {
  // Keyed the way the page keys a change, `changeKey(source, id)`: what `forgetChange` is given.
  const change = "\nPROJ-TREE";
  const tree = documentKey("tree:/repos/corvi", change);
  seeOpenFolders(tree, new Set(["src"]));
  expect([...openFoldersOf(tree)]).toEqual(["src"]);
  forgetChange(change);
  expect(openFoldersOf(tree).size).toBe(0);
});

test("a repository's diffs are asked for a few at a time, and come back in order", async () => {
  let running = 0;
  let most = 0;
  const answers = await inBatches([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 10 - n));
    running -= 1;
    return n * 10;
  });
  expect(answers).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90]);
  expect(most).toBe(4);
});

test("quick open matches a query's characters in order, case ignored", () => {
  expect(fuzzyMatch("rvfl", "apps/server/src/integrations/review/files.ts")).toBeDefined();
  expect(fuzzyMatch("MAIN", "src/main.ts")?.positions).toEqual([4, 5, 6, 7]);
  expect(fuzzyMatch("ts main", "src/main.ts")).toBeUndefined();
  expect(fuzzyMatch("xyz", "src/main.ts")).toBeUndefined();
  // An empty query picks everything.
  expect(fuzzyMatch("", "anything")).toBeDefined();
});

test("quick open ranks the file's own name, word starts and runs above stray letters", () => {
  const paths = [
    "docs/manual/integrations.md",
    "packages/ui-corvi/src/integrations/review/FileTree.tsx",
    "packages/ui-corvi/test/fileBrowser.test.ts",
    "src/fit.ts",
  ].map((path) => ({ path }));
  const best = (query: string): string | undefined => rankPaths(query, paths, 10)[0]?.path;
  expect(best("filetree")).toBe("packages/ui-corvi/src/integrations/review/FileTree.tsx");
  expect(best("ft")).toBe("packages/ui-corvi/src/integrations/review/FileTree.tsx");
  expect(best("fit")).toBe("src/fit.ts");
  expect(best("integ")).toBe("docs/manual/integrations.md");
  expect(rankPaths("", paths, 2).map((one) => one.path)).toEqual([
    "src/fit.ts",
    "docs/manual/integrations.md",
  ]);
  expect(rankPaths("zzz", paths, 10)).toEqual([]);
});

test("a file of the tab is in the change's folder, or in the checkout of its repository", () => {
  expect(rootOf("PROJ-1", undefined)).toEqual({ _tag: "change", change: "PROJ-1" });
  expect(rootOf("PROJ-1", "/repos/api")).toEqual({ _tag: "checkout", change: "PROJ-1", repo: "/repos/api" });
});

test("a renamed folder takes the paths inside it along, and nothing else", () => {
  expect(movedPath("src", "src", "lib")).toBe("lib");
  expect(movedPath("src/deep/a.ts", "src", "lib")).toBe("lib/deep/a.ts");
  expect(movedPath("srcx/a.ts", "src", "lib")).toBe("srcx/a.ts");
  expect(movedPath("other/src/a.ts", "src", "lib")).toBe("other/src/a.ts");
});

test("a rename starts with the last name selected, without its extension", () => {
  expect(nameSelection("src/util.ts")).toEqual({ start: 4, end: 8 });
  expect(nameSelection("src/deep")).toEqual({ start: 4, end: 8 });
  expect(nameSelection(".gitignore")).toEqual({ start: 0, end: 10 });
  expect(nameSelection("archive.tar.gz")).toEqual({ start: 0, end: 11 });
});

test("what is deleted takes what is inside it, not what only starts with its name", () => {
  expect(goneWith("src", "src")).toBe(true);
  expect(goneWith("src/deep/a.ts", "src")).toBe(true);
  expect(goneWith("src2/a.ts", "src")).toBe(false);
  expect(goneWith("", "src")).toBe(false);
});

test("a delete's question says whether it can be undone, and why not", () => {
  const folder = { file: "src", kind: "folder", files: 3, lost: [], lostCount: 0, revision: "r" } as const;
  const file = { ...folder, file: "a.ts", kind: "file", files: 1 } as const;
  expect(deletionSummary(folder, true)).toBe(
    "The folder and the 3 files in it are deleted. Git has it all, so it can be restored.",
  );
  expect(deletionSummary({ ...folder, files: 0 }, false)).toBe("The folder is empty.");
  expect(deletionSummary(file, true)).toBe("Git has it all, so it can be restored.");
  const lost = (reason: LostPath["reason"]): Pick<DeletionAssessment, "lost" | "lostCount"> => ({
    lost: [{ path: "a.ts", reason }],
    lostCount: 1,
  });
  expect(deletionSummary({ ...folder, ...lost("modified") }, true)).toMatch(/Git cannot bring these back:$/);
  expect(deletionSummary({ ...file, ...lost("modified") }, true)).toMatch(/unstaged edits/);
  expect(deletionSummary({ ...file, ...lost("untracked") }, true)).toMatch(
    /untracked: this cannot be undone/,
  );
  expect(deletionSummary({ ...file, ...lost("ignored") }, true)).toMatch(/ignored by git: this cannot/);
  expect(deletionSummary({ ...file, ...lost("not-in-git") }, false)).toMatch(/not in git: this cannot/);
});

test("several entries deleted at once are asked about together, counted across them", () => {
  const folder = { file: "src", kind: "folder", files: 3, lost: [], lostCount: 0, revision: "r" } as const;
  const file = { ...folder, file: "a.ts", kind: "file", files: 1 } as const;
  expect(severalSummary([folder, file], true)).toBe(
    "2 entries and the 4 files in them are deleted. Git has it all, so it can be restored.",
  );
  const losing = { ...file, lost: [{ path: "a.ts", reason: "untracked" as const }], lostCount: 1 };
  expect(severalSummary([folder, losing], true)).toBe(
    "2 entries and the 4 files in them are deleted. Git cannot bring these back:",
  );
  expect(severalSummary([folder, losing], false)).toMatch(
    /The change folder is not in git: this cannot be undone\.$/,
  );
});

const REPOS = ["/repos/api", "/repos/web"];

test("a path of the change's tree is a root and a path in it, both ways", () => {
  expect(placeOf(REPOS, "PLAN.md")).toEqual({ repo: undefined, file: "PLAN.md" });
  expect(placeOf(REPOS, "api")).toEqual({ repo: "/repos/api", file: "" });
  expect(placeOf(REPOS, "web/src/a.ts")).toEqual({ repo: "/repos/web", file: "src/a.ts" });
  // Only a directory at the top is a repository's.
  expect(placeOf(REPOS, "apis/a.ts")).toEqual({ repo: undefined, file: "apis/a.ts" });
  expect(placeOf(REPOS, "notes/api/a.ts")).toEqual({ repo: undefined, file: "notes/api/a.ts" });
  for (const path of ["", "PLAN.md", "api", "web/src/a.ts"]) {
    const { repo, file } = placeOf(REPOS, path);
    expect(treePathOf(repo, file)).toBe(path);
  }
});

test("the change's tree works in each root through its own provider, and between two as it is told", () => {
  const folder = memoryProvider({ files: { "PLAN.md": "plan" } });
  const api = memoryProvider({ files: { "src/a.ts": "a" } });
  const web = memoryProvider({ files: { "index.html": "w" } });
  const put: unknown[] = [];
  const tree = changeTreeProvider(
    REPOS,
    (repo) => (repo === undefined ? folder : repo === "/repos/api" ? api : web),
    (verb, from, to) =>
      to.file === "taken"
        ? Effect.fail(new FileExistsError({ path: to.file }))
        : Effect.sync(() => void put.push([verb, from, to])),
  );
  const paths = (dir: string): readonly string[] =>
    Effect.runSync(tree.list(dir))
      .map((entry) => entry.path)
      .sort();
  const refusal = (work: ReturnType<typeof tree.move>): string | undefined => {
    const result = Effect.runSync(Effect.result(work));
    return Result.isFailure(result) ? errorMessage(result.failure) : undefined;
  };
  expect(paths("")).toEqual(["PLAN.md", "api", "web"]);
  expect(paths("api/src")).toEqual(["api/src/a.ts"]);
  expect(Effect.runSync(tree.read("api/src/a.ts"))).toBe("a");

  Effect.runSync(tree.move("api/src/a.ts", "api/src/b.ts"));
  expect(Effect.runSync(api.read("src/b.ts"))).toBe("a");
  // A refusal names the path as the tree has it.
  expect(refusal(tree.create("api/src/b.ts", "file"))).toBe("api/src/b.ts already exists.");

  Effect.runSync(tree.copy("PLAN.md", "api/docs/PLAN.md"));
  Effect.runSync(tree.move("api/src/b.ts", "web/b.ts"));
  expect(put).toEqual([
    ["copy", { repo: undefined, file: "PLAN.md" }, { repo: "/repos/api", file: "docs/PLAN.md" }],
    ["move", { repo: "/repos/api", file: "src/b.ts" }, { repo: "/repos/web", file: "b.ts" }],
  ]);
  expect(refusal(tree.copy("PLAN.md", "web/taken"))).toBe("web/taken already exists.");
  expect(refusal(tree.copy("api", "api copy"))).toBe(
    "api is a repository of this change: it cannot be copied.",
  );
  expect(refusal(tree.delete("api"))).toBe("api is read-only.");
  expect(paths("web")).toEqual(["web/index.html"]);
});

test("how a change's Files tab was left is forgotten with the change", () => {
  const change = "local\nPROJ-9";
  expect(filesTabOf(change)).toEqual({ focus: null, tab: "git" });
  const left = { focus: { kind: "file", repo: undefined, file: "PLAN.md" }, tab: "files" } as const;
  seeFilesTab(change, left);
  expect(filesTabOf(change)).toEqual(left);
  forgetChange(change);
  expect(filesTabOf(change)).toEqual({ focus: null, tab: "git" });
});

test("the list's width leaves the viewer its minimum, and keeps its own", () => {
  expect(clampListWidth(400, 1000)).toBe(400);
  expect(clampListWidth(900, 1000)).toBe(710);
  expect(clampListWidth(10, 1000)).toBe(220);
  expect(clampListWidth(400, 300)).toBe(220);
});
