import { describe, expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { memoryProvider } from "../src/memoryProvider.ts";
import {
  copyName,
  createEntry,
  createFolderWith,
  freeName,
  inTurn,
  locate,
  moveInto,
  pasteOne as paste,
  renameEntry,
} from "../src/operations.ts";
import type { FileBrowserError, FileProvider } from "../src/provider.ts";

/** Every path a provider holds, directories with a trailing slash. */
const all = (provider: FileProvider, dir = ""): Effect.Effect<readonly string[], FileBrowserError> =>
  Effect.gen(function* () {
    const entries = yield* provider.list(dir);
    const below = yield* Effect.forEach(entries, (entry) =>
      entry.kind === "directory"
        ? Effect.map(all(provider, entry.path), (paths) => [`${entry.path}/`, ...paths])
        : Effect.succeed([entry.path]),
    );
    return below.flat().sort();
  });

const seeded = (): FileProvider =>
  memoryProvider({
    files: { "a/reviewer.subagent.md": "r", "a/b/c.txt": "c", "top.md": "t" },
    directories: ["empty"],
  });

const run = <A>(effect: Effect.Effect<A, FileBrowserError>): A => Effect.runSync(effect);
const failure = <A>(effect: Effect.Effect<A, FileBrowserError>): string => {
  const exit = Effect.runSyncExit(effect);
  if (Exit.isSuccess(exit)) throw new Error("expected a failure");
  return exit.cause.toString();
};

describe("names", () => {
  test("a copy keeps the whole type extension, and counts on", () => {
    expect(copyName("reviewer.subagent.md", 1)).toBe("reviewer copy.subagent.md");
    expect(copyName("reviewer.subagent.md", 2)).toBe("reviewer copy 2.subagent.md");
    expect(copyName(".gitignore", 1)).toBe(".gitignore copy");
    expect(copyName("Makefile", 0)).toBe("Makefile");
  });

  test("freeName skips what the folder holds", () => {
    const provider = seeded();
    run(provider.create("a/reviewer copy.subagent.md", "file"));
    expect(run(freeName(provider, "a", "reviewer.subagent.md"))).toBe("reviewer copy 2.subagent.md");
    expect(run(freeName(provider, "a", "new.md"))).toBe("new.md");
  });
});

describe("operations over the memory provider", () => {
  test("create makes a file with its content, or a folder; a taken name is refused", () => {
    const provider = seeded();
    expect(run(createEntry(provider, "a", "n.md", "file", Effect.succeed("hello")))).toBe("a/n.md");
    expect(run(provider.read("a/n.md"))).toBe("hello");
    expect(run(createEntry(provider, "", "dir", "directory"))).toBe("dir");
    expect(failure(createEntry(provider, "", "top.md", "file"))).toContain("FileExistsError");
    expect(failure(createEntry(provider, "", "x/y", "file"))).toContain("cannot contain /");
  });

  test("rename in place, or move with a path", () => {
    const provider = seeded();
    expect(run(renameEntry(provider, "top.md", "renamed.md"))).toBe("renamed.md");
    expect(run(renameEntry(provider, "a/b", "empty/b"))).toBe("empty/b");
    expect(run(all(provider))).toEqual([
      "a/",
      "a/reviewer.subagent.md",
      "empty/",
      "empty/b/",
      "empty/b/c.txt",
      "renamed.md",
    ]);
    expect(failure(renameEntry(provider, "renamed.md", "../out.md"))).toContain("not a path inside");
  });

  test("paste a copy beside the original takes a free name", () => {
    const provider = seeded();
    const to = run(paste(provider, { mode: "copy", path: "a/reviewer.subagent.md", kind: "file" }, "a"));
    expect(to).toBe("a/reviewer copy.subagent.md");
    expect(run(provider.read(to))).toBe("r");
  });

  test("paste a copied folder copies everything in it", () => {
    const provider = seeded();
    expect(run(paste(provider, { mode: "copy", path: "a/b", kind: "directory" }, "empty"))).toBe("empty/b");
    expect(run(provider.read("empty/b/c.txt"))).toBe("c");
    expect(run(provider.read("a/b/c.txt"))).toBe("c");
  });

  test("paste a cut moves, and where it already is changes nothing", () => {
    const provider = seeded();
    expect(run(paste(provider, { mode: "cut", path: "top.md", kind: "file" }, "a"))).toBe("a/top.md");
    expect(run(paste(provider, { mode: "cut", path: "a/top.md", kind: "file" }, "a"))).toBe("a/top.md");
    expect(failure(provider.read("top.md"))).toContain("FileNotFoundError");
  });

  test("a cut onto a taken name is refused", () => {
    const provider = seeded();
    run(provider.create("empty/top.md", "file"));
    expect(failure(paste(provider, { mode: "cut", path: "top.md", kind: "file" }, "empty"))).toContain(
      "FileExistsError",
    );
  });

  test("a folder is not moved or copied inside itself", () => {
    const provider = seeded();
    expect(failure(moveInto(provider, "a", "a/b"))).toContain("inside itself");
    expect(failure(paste(provider, { mode: "copy", path: "a", kind: "directory" }, "a"))).toContain(
      "inside itself",
    );
  });

  test("the provider's refusals carry the right tag", () => {
    const provider = seeded();
    expect(failure(provider.copy("top.md", "top.md"))).toContain("FileExistsError");
    expect(failure(provider.move("top.md", "top.md"))).toContain("FileExistsError");
    expect(failure(provider.write("a", "x"))).toContain("a is a directory.");
    expect(failure(provider.read(""))).toContain("The root is a directory.");
    expect(failure(provider.write("gone.md", "x"))).toContain("FileNotFoundError");
  });

  test("delete takes a folder and everything in it", () => {
    const provider = seeded();
    run(provider.delete("a"));
    expect(run(all(provider))).toEqual(["empty/", "top.md"]);
  });

  test("a read-only root refuses every change but still lists and reads", () => {
    const provider = memoryProvider({ files: { "x.md": "x" } }, { readOnly: true });
    expect(run(provider.read("x.md"))).toBe("x");
    for (const refused of [
      provider.create("y.md", "file"),
      provider.write("x.md", "y"),
      provider.move("x.md", "y.md"),
      provider.copy("x.md", "y.md"),
      provider.delete("x.md"),
    ])
      expect(failure(refused)).toContain("ReadOnlyError");
  });
});

describe("locate", () => {
  const files = memoryProvider({ files: { "src/app.ts": "", "src/lib/deep.ts": "" } });
  const kind = (path: string, options = { files: true }): string =>
    Effect.runSync(
      locate(files, path, options).pipe(Effect.catch((error) => Effect.succeed(`${error._tag}`))),
    );

  test("a folder is a directory, and a file its folder lists is a file", () => {
    expect(kind("src/lib")).toBe("directory");
    expect(kind("src/app.ts")).toBe("file");
  });

  test("a picker takes no file", () => {
    expect(kind("src/app.ts", { files: false })).not.toBe("file");
  });

  test("a path that is neither fails as the folder it was asked as, even with its parent missing", () => {
    expect(kind("src/nope")).toBe("FileNotFoundError");
    expect(kind("gone/nope")).toBe("FileNotFoundError");
  });
});

describe("inTurn", () => {
  test("runs each in order and stops at the first failure, keeping what was done", () => {
    const provider = seeded();
    const result = run(inTurn(["top.md", "nope.md", "a/b/c.txt"], (path) => provider.delete(path)));
    expect(result.done.map(({ item }) => item)).toEqual(["top.md"]);
    expect(result.failed?.item).toBe("nope.md");
    expect(run(all(provider))).toContain("a/b/c.txt");
    expect(run(all(provider))).not.toContain("top.md");
  });

  test("with no failure, everything is done", () => {
    const provider = seeded();
    const result = run(inTurn(["top.md", "a/b/c.txt"], (path) => provider.delete(path)));
    expect(result.failed).toBeUndefined();
    expect(result.done).toHaveLength(2);
  });

  test("pastes a clip of several, copying and cutting", () => {
    const provider = seeded();
    const copied = run(
      inTurn(
        [
          { path: "top.md", kind: "file" as const },
          { path: "a/b", kind: "directory" as const },
        ],
        (entry) => paste(provider, { mode: "copy", ...entry }, "empty"),
      ),
    );
    expect(copied.done.map(({ value }) => value)).toEqual(["empty/top.md", "empty/b"]);
    expect(run(all(provider))).toContain("empty/b/c.txt");
    const cut = run(
      inTurn(
        [
          { path: "top.md", kind: "file" as const },
          { path: "a/reviewer.subagent.md", kind: "file" as const },
        ],
        (entry) => paste(provider, { mode: "cut", ...entry }, "a/b"),
      ),
    );
    expect(cut.failed).toBeUndefined();
    expect(run(all(provider))).toEqual(expect.arrayContaining(["a/b/top.md", "a/b/reviewer.subagent.md"]));
    expect(run(all(provider))).not.toContain("top.md");
  });
});

describe("a folder made with a file in it", () => {
  const skill = {
    label: "skill",
    name: "new-skill",
    inFolder: "SKILL.md",
    content: (name: string) => Effect.succeed(`name: ${name}\n`),
  };

  test("the folder of the name typed holds the file, its content made from that name", () => {
    const provider = seeded();
    expect(run(createFolderWith(provider, "a", "triage", skill))).toEqual({
      folder: "a/triage",
      file: "a/triage/SKILL.md",
    });
    expect(run(provider.read("a/triage/SKILL.md"))).toBe("name: triage\n");
  });

  test("a taken name, or one a check refuses, makes nothing", () => {
    const provider = seeded();
    expect(failure(createFolderWith(provider, "", "a", skill))).toContain("a");
    const refused = failure(
      createFolderWith(provider, "", "kept", skill, (path) =>
        path.endsWith(".md") ? "not here" : undefined,
      ),
    );
    expect(refused).toContain("not here");
    expect(run(all(provider))).not.toContain("kept/");
  });
});
