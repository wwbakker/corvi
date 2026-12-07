import { testTempDir } from "@corvi/test-support/temp";
import { expect, test } from "bun:test";
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, type Result } from "effect";
import {
  claudeGlobalConfigFile,
  claudeProjectsUnder,
  claudeTrustDirectories,
  withClaudeTrust,
} from "../src/claudeTrust.ts";
import { trustClaudeDirectory } from "../src/node/claudeTrust.ts";

test("Claude's configuration file is .claude.json in CLAUDE_CONFIG_DIR, else in the home directory", () => {
  expect(claudeGlobalConfigFile({}, "/home/u")).toBe("/home/u/.claude.json");
  expect(claudeGlobalConfigFile({ CLAUDE_CONFIG_DIR: "" }, "/home/u")).toBe("/home/u/.claude.json");
  expect(claudeGlobalConfigFile({ CLAUDE_CONFIG_DIR: "/cfg/" }, "/home/u")).toBe("/cfg/.claude.json");
});

test("a launch under the changes root trusts the root, and the repository it is in", () => {
  const changesRoot = "/c/changes";
  expect(claudeTrustDirectories({ changesRoot, directory: "/c/changes/a" })).toEqual([changesRoot]);
  expect(claudeTrustDirectories({ changesRoot, directory: "/c/changes/a/subagents/s" })).toEqual([
    changesRoot,
  ]);
  expect(claudeTrustDirectories({ changesRoot, directory: changesRoot })).toEqual([changesRoot]);
  expect(
    claudeTrustDirectories({
      changesRoot,
      directory: "/c/changes/a/repo/src",
      repositoryRoot: "/c/changes/a/repo",
    }),
  ).toEqual([changesRoot, "/c/changes/a/repo"]);
  // A repository that holds the changes root is not one to trust: only the root is.
  expect(claudeTrustDirectories({ changesRoot, directory: "/c/changes/a", repositoryRoot: "/c" })).toEqual([
    changesRoot,
  ]);
});

test("a launch outside the changes root trusts nothing", () => {
  expect(claudeTrustDirectories({ changesRoot: "/c/changes", directory: "/elsewhere" })).toEqual([]);
  expect(claudeTrustDirectories({ changesRoot: "/c/changes", directory: "/c/changes-x/a" })).toEqual([]);
  expect(claudeTrustDirectories({ changesRoot: "/c/changes", directory: "/c" })).toEqual([]);
});

test("the projects that may be forgotten are strictly under the changes root", () => {
  const config = {
    projects: {
      "/c/changes": {},
      "/c/changes/a": {},
      "/c/changes/a/repo": {},
      "/c/changes-x": {},
      "/home": {},
    },
  };
  expect(claudeProjectsUnder(config, "/c/changes/")).toEqual(["/c/changes/a", "/c/changes/a/repo"]);
  expect(claudeProjectsUnder({}, "/c/changes")).toEqual([]);
  expect(claudeProjectsUnder("text", "/c/changes")).toEqual([]);
});

test("trusting keeps every other field, flips a refusal, and forgets what it is told to", () => {
  const config = {
    numStartups: 3,
    projects: {
      "/c/changes": { hasTrustDialogAccepted: false, allowedTools: ["x"] },
      "/c/changes/gone": { hasTrustDialogAccepted: true },
      "/home/u/p": { hasTrustDialogAccepted: true, lastCost: 1 },
    },
  };
  const updated = withClaudeTrust(config, {
    trust: ["/c/changes", "/c/changes/a/repo"],
    forget: ["/c/changes/gone", "/c/changes/never-there"],
  });
  expect(updated).toEqual({
    changed: true,
    config: {
      numStartups: 3,
      projects: {
        "/home/u/p": { hasTrustDialogAccepted: true, lastCost: 1 },
        "/c/changes": { hasTrustDialogAccepted: true, allowedTools: ["x"] },
        "/c/changes/a/repo": { hasTrustDialogAccepted: true },
      },
    },
  });
  // The input is not changed.
  expect(config.projects["/c/changes"].hasTrustDialogAccepted).toBe(false);
});

test("trusting what is trusted, with nothing to forget, changes nothing", () => {
  const config = { projects: { "/c/changes": { hasTrustDialogAccepted: true } } };
  expect(withClaudeTrust(config, { trust: ["/c/changes"], forget: ["/c/changes/x"] })).toEqual({
    config,
    changed: false,
  });
  // A directory both trusted and to forget stays trusted.
  expect(withClaudeTrust(config, { trust: ["/c/changes"], forget: ["/c/changes"] })?.changed).toBe(false);
  expect(withClaudeTrust({}, { trust: ["/c"], forget: [] })).toEqual({
    config: { projects: { "/c": { hasTrustDialogAccepted: true } } },
    changed: true,
  });
});

test("a configuration that is not a JSON object is not Corvi's to replace", () => {
  expect(withClaudeTrust([], { trust: ["/c"], forget: [] })).toBeUndefined();
  expect(withClaudeTrust(null, { trust: ["/c"], forget: [] })).toBeUndefined();
  // Nor is one whose projects are something else.
  expect(withClaudeTrust({ projects: [] }, { trust: ["/c"], forget: [] })).toBeUndefined();
  expect(withClaudeTrust({ projects: null }, { trust: ["/c"], forget: [] })).toBeUndefined();
});

test("the file system root is no changes root: nothing trusted, nothing forgotten", () => {
  expect(claudeTrustDirectories({ changesRoot: "/", directory: "/a" })).toEqual([]);
  expect(claudeTrustDirectories({ changesRoot: "", directory: "/a" })).toEqual([]);
  expect(claudeProjectsUnder({ projects: { "/a": {}, "/b/c": {} } }, "/")).toEqual([]);
});

test("the changes root spelled with a trailing separator is never forgotten", () => {
  expect(claudeProjectsUnder({ projects: { "/c/changes/": {}, "/c/changes/a": {} } }, "/c/changes")).toEqual([
    "/c/changes/a",
  ]);
});

test("a project path that names a prototype property is just another path", () => {
  expect(withClaudeTrust({ projects: {} }, { trust: ["constructor"], forget: [] })?.config).toEqual({
    projects: { constructor: { hasTrustDialogAccepted: true } },
  });
});

const inTemp = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = await realpath(await testTempDir("claude-trust"));
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<Result.Result<A, E>> =>
  Effect.runPromise(Effect.result(effect));

test("trusting a launch writes the changes root and the worktree, and forgets gone directories", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    const configDir = join(root, "claude");
    const worktree = join(changesRoot, "a", "repo");
    await mkdir(join(worktree, "src"), { recursive: true });
    await mkdir(configDir);
    // A worktree's `.git` is a file.
    await writeFile(join(worktree, ".git"), "gitdir: /elsewhere\n");
    const file = join(configDir, ".claude.json");
    await writeFile(
      file,
      JSON.stringify({
        theme: "dark",
        projects: {
          [join(changesRoot, "archived")]: { hasTrustDialogAccepted: true },
          [join(changesRoot, "a")]: { hasTrustDialogAccepted: false },
          "/outside/gone": { hasTrustDialogAccepted: true },
        },
      }),
      { mode: 0o640 },
    );
    const result = await run(
      trustClaudeDirectory({
        changesRoot,
        directory: join(worktree, "src"),
        env: { CLAUDE_CONFIG_DIR: configDir },
        home: "/nonexistent-home",
      }),
    );
    expect(result._tag).toBe("Success");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      theme: "dark",
      projects: {
        // Present: kept as it was, though not trusted.
        [join(changesRoot, "a")]: { hasTrustDialogAccepted: false },
        // Outside the changes root: never Corvi's to forget.
        "/outside/gone": { hasTrustDialogAccepted: true },
        [changesRoot]: { hasTrustDialogAccepted: true },
        [worktree]: { hasTrustDialogAccepted: true },
      },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o640);
  }));

test("a missing configuration file is made; a launch outside the changes root does not touch it", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    const subagent = join(changesRoot, "a", "subagents", "s");
    await mkdir(subagent, { recursive: true });
    const outside = await run(trustClaudeDirectory({ changesRoot, directory: root, env: {}, home: root }));
    expect(outside._tag === "Success" && outside.success).toEqual([]);
    expect(await stat(join(root, ".claude.json")).catch(() => "missing")).toBe("missing");

    await run(trustClaudeDirectory({ changesRoot, directory: subagent, env: {}, home: root }));
    const file = join(root, ".claude.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      projects: { [changesRoot]: { hasTrustDialogAccepted: true } },
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  }));

test("a directory that is its own root is trusted: the orchestrator's, which is under no changes root", () =>
  inTemp(async (root) => {
    const orchestrator = join(root, "workspaces", "w", "orchestrator");
    await mkdir(orchestrator, { recursive: true });
    const trusted = await run(
      trustClaudeDirectory({ changesRoot: orchestrator, directory: orchestrator, env: {}, home: root }),
    );
    expect(trusted._tag === "Success" && trusted.success).toEqual([await realpath(orchestrator)]);
    expect(JSON.parse(await readFile(join(root, ".claude.json"), "utf8"))).toEqual({
      projects: { [await realpath(orchestrator)]: { hasTrustDialogAccepted: true } },
    });
  }));

test("a configuration that is not valid JSON is left as it is", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    await mkdir(join(changesRoot, "a"), { recursive: true });
    const file = join(root, ".claude.json");
    await writeFile(file, "{ half");
    const result = await run(
      trustClaudeDirectory({ changesRoot, directory: join(changesRoot, "a"), env: {}, home: root }),
    );
    expect(result._tag === "Failure" && result.failure._tag).toBe("ClaudeTrustError");
    expect(await readFile(file, "utf8")).toBe("{ half");
  }));

test("a second launch with nothing new does not rewrite the file", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    const worktree = join(changesRoot, "a", "repo");
    await mkdir(worktree, { recursive: true });
    await mkdir(join(worktree, ".git"));
    const launch = { changesRoot, directory: worktree, env: {}, home: root };
    // At the worktree's root itself, the worktree is trusted too.
    const first = await run(trustClaudeDirectory(launch));
    expect(first._tag === "Success" && first.success).toEqual([changesRoot, worktree]);
    const file = join(root, ".claude.json");
    const before = await stat(file);
    await run(trustClaudeDirectory(launch));
    const after = await stat(file);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  }));

test("a configuration directory not made yet is made", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    await mkdir(join(changesRoot, "a"), { recursive: true });
    const configDir = join(root, "fresh", "claude");
    const result = await run(
      trustClaudeDirectory({
        changesRoot,
        directory: join(changesRoot, "a"),
        env: { CLAUDE_CONFIG_DIR: configDir },
        home: root,
      }),
    );
    expect(result._tag).toBe("Success");
    expect(JSON.parse(await readFile(join(configDir, ".claude.json"), "utf8"))).toEqual({
      projects: { [changesRoot]: { hasTrustDialogAccepted: true } },
    });
  }));

test("valid JSON that is not an object is left as it is", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    await mkdir(join(changesRoot, "a"), { recursive: true });
    const file = join(root, ".claude.json");
    for (const text of ["[]", "null", '{"projects":[]}']) {
      await writeFile(file, text);
      const result = await run(
        trustClaudeDirectory({ changesRoot, directory: join(changesRoot, "a"), env: {}, home: root }),
      );
      expect(result._tag === "Failure" && result.failure._tag).toBe("ClaudeTrustError");
      expect(await readFile(file, "utf8")).toBe(text);
    }
  }));

test("a changes root reached through a link is trusted as claude sees it, resolved", () =>
  inTemp(async (root) => {
    const real = join(root, "real-changes");
    await mkdir(join(real, "a"), { recursive: true });
    const linked = join(root, "changes");
    await symlink(real, linked);
    const result = await run(
      trustClaudeDirectory({ changesRoot: linked, directory: join(linked, "a"), env: {}, home: root }),
    );
    expect(result._tag === "Success" && result.success).toEqual([real]);
  }));

test("a path that steps out of the changes root with .. is outside it", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    await mkdir(changesRoot, { recursive: true });
    const result = await run(
      trustClaudeDirectory({
        changesRoot,
        directory: `${changesRoot}/missing/../../elsewhere`,
        env: {},
        home: root,
      }),
    );
    expect(result._tag === "Success" && result.success).toEqual([]);
    expect(await stat(join(root, ".claude.json")).catch(() => "missing")).toBe("missing");
  }));

test("launches at once in one process do not lose each other's entries", () =>
  inTemp(async (root) => {
    const changesRoot = join(root, "changes");
    const worktrees = ["a", "b", "c", "d"].map((name) => join(changesRoot, name, "repo"));
    for (const worktree of worktrees) await mkdir(join(worktree, ".git"), { recursive: true });
    await Effect.runPromise(
      Effect.all(
        worktrees.map((directory) => trustClaudeDirectory({ changesRoot, directory, env: {}, home: root })),
        { concurrency: "unbounded" },
      ),
    );
    const config = JSON.parse(await readFile(join(root, ".claude.json"), "utf8"));
    expect(Object.keys(config.projects).sort()).toEqual([changesRoot, ...worktrees].sort());
  }));
