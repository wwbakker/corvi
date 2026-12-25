/**
 * The one-time split of each workspace's old `actions/` folder into `scripts/` and `prompts/`, and
 * the `kind:` line taken out of every script and prompt: in process, over a config directory of its
 * own.
 */
import { expect, test } from "bun:test";
import { lstat, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ConfigFile } from "@corvi/configuration/config";
import { builtinScriptsAndPromptsDir } from "@corvi/scripts-and-prompts/node";
import { findIn, mergePromptFiles } from "@corvi/scripts-and-prompts/discovery";
import { scriptsAndPrompts } from "../src/migrations/2026-12-18-scripts-and-prompts.ts";
import { captureErrors, testTempDir } from "./helpers.ts";

/** Run the migration over the config directory `configDir`. */
const split = (config: ConfigFile, configDir: string): ConfigFile =>
  scriptsAndPrompts.run(
    config,
    {
      configDir,
      changeRoots: [],
      workspacesDataDir: join(configDir, "none"),
      stateDir: join(configDir, "none"),
    },
    () => undefined,
  );

/** Whether anything — a file, a folder, a link — is at `path`. */
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

test("each workspace's actions/ splits into scripts/ and prompts/ once, without its kind: lines", async () => {
  const dir = await testTempDir("split-actions");
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  const read = (path: string): Promise<string> => readFile(join(dir, path), "utf8");
  const home = "workspaces/home";
  await put(
    `${home}/actions/setup.script.md`,
    "---\n# how a worktree is made ready\nlabel: Set up\nkind: command\ntarget: new\nonCreate: true\n---\nbun run setup\n",
  );
  await put(
    `${home}/actions/review/ask.prompt.md`,
    "---\nlabel: Ask\nkind: prompt\n---\nkind: in the body stays\n",
  );
  await put(
    `${home}/actions/workflow.prompt.md`,
    "---\nlabel: My workflow\nkind: prompt\n---\nFollow it my way.\n",
  );
  // Its new place is taken: it stays, and so does the folder that holds it.
  await put(`${home}/actions/taken.prompt.md`, "---\nlabel: Old\nkind: prompt\n---\nold\n");
  await put(`${home}/prompts/taken.prompt.md`, "---\nlabel: New\nkind: prompt\n---\nnew\n");
  // Not a script or a prompt: just a file, left where it is.
  await put(`${home}/actions/notes.md`, "notes\n");
  // Outside actions/: stays where it is, and loses its kind: line all the same.
  await put(`${home}/mine/tools/lint.script.md`, "---\nlabel: Lint\nkind: command\n---\nbun run lint\n");
  // Another workspace, with nothing in actions/ to split, but one file to clean.
  await put("workspaces/away/deploy.script.md", "---\nkind: command\nlabel: Deploy\n---\n./deploy\n");
  // Global's leftovers beside the config file are not a workspace's: never touched.
  await put("global-retired/actions/old.prompt.md", "---\nlabel: Old\nkind: prompt\n---\nold\n");

  using errors = captureErrors();
  split({}, dir);

  // Moved, each at the same path below its kind's folder, with only the kind: line gone.
  expect(await read(`${home}/scripts/setup.script.md`)).toBe(
    "---\n# how a worktree is made ready\nlabel: Set up\ntarget: new\nonCreate: true\n---\nbun run setup\n",
  );
  expect(await read(`${home}/prompts/review/ask.prompt.md`)).toBe(
    "---\nlabel: Ask\n---\nkind: in the body stays\n",
  );
  expect(await read(`${home}/prompts/workflow.prompt.md`)).toBe(
    "---\nlabel: My workflow\n---\nFollow it my way.\n",
  );
  // The collision is left as it was, and said so; the plain file stays.
  expect(await read(`${home}/actions/taken.prompt.md`)).toContain("label: Old");
  expect(await read(`${home}/prompts/taken.prompt.md`)).toBe("---\nlabel: New\n---\nnew\n");
  expect(errors.lines.some((line) => line.includes("taken.prompt.md was left where it is"))).toBe(true);
  expect((await readdir(join(dir, home, "actions"))).sort()).toEqual(["notes.md", "taken.prompt.md"]);
  // The emptied subfolder is gone.
  expect(await exists(join(dir, home, "actions", "review"))).toBe(false);
  expect(await read(`${home}/mine/tools/lint.script.md`)).toBe("---\nlabel: Lint\n---\nbun run lint\n");
  expect(await read("workspaces/away/deploy.script.md")).toBe("---\nlabel: Deploy\n---\n./deploy\n");
  expect(await read("global-retired/actions/old.prompt.md")).toContain("kind: prompt");

  // The moved workflow prompt still shadows the shipped one by its bare name, as the change's agent
  // start and the workflow button look it up.
  const shipped = await readFile(join(builtinScriptsAndPromptsDir(), "workflow.prompt.md"), "utf8");
  const found = findIn(
    mergePromptFiles([
      { id: "workflow", source: "builtin", text: shipped },
      {
        id: "prompts/workflow",
        source: "workspace",
        origin: "home",
        text: await read(`${home}/prompts/workflow.prompt.md`),
      },
    ]),
    "workflow",
  );
  expect(found.kind === "one" && found.entry.key).toBe("workspace:prompts/workflow");
});

test("links are neither followed nor rewritten, and an actions/ folder already empty goes", async () => {
  const dir = await testTempDir("split-links");
  const outside = await testTempDir("split-links-outside");
  const outsideText = "---\nlabel: Outside\nkind: prompt\n---\nnot the workspace's\n";
  await mkdir(join(outside, "folder"), { recursive: true });
  await writeFile(join(outside, "folder", "deep.prompt.md"), outsideText);
  await writeFile(join(outside, "lone.script.md"), outsideText);

  const home = join(dir, "workspaces", "home");
  await mkdir(join(home, "actions"), { recursive: true });
  // A link to a folder outside, and to a file outside, in actions/ and at the workspace's top.
  await symlink(join(outside, "folder"), join(home, "actions", "linked"));
  await symlink(join(outside, "lone.script.md"), join(home, "actions", "lone.script.md"));
  await symlink(join(outside, "folder"), join(home, "elsewhere"));
  // A link back to the workspace itself: walking it would never end.
  await symlink(home, join(home, "loop"));
  // Another workspace's actions/ holds only empty folders.
  const away = join(dir, "workspaces", "away");
  await mkdir(join(away, "actions", "empty", "deeper"), { recursive: true });

  using _errors = captureErrors();
  split({}, dir);

  // What is outside is as it was, and still where it was.
  expect(await readFile(join(outside, "folder", "deep.prompt.md"), "utf8")).toBe(outsideText);
  expect(await readFile(join(outside, "lone.script.md"), "utf8")).toBe(outsideText);
  // The links stay where they are, and nothing was moved through them.
  expect((await lstat(join(home, "actions", "linked"))).isSymbolicLink()).toBe(true);
  expect((await lstat(join(home, "actions", "lone.script.md"))).isSymbolicLink()).toBe(true);
  expect(await exists(join(home, "scripts"))).toBe(false);
  expect(await exists(join(home, "prompts"))).toBe(false);
  // Nothing was left in the other workspace's actions/: it is gone.
  expect(await exists(join(away, "actions"))).toBe(false);
});

test("a move whose place is a link, or lies through one, is not made", async () => {
  const dir = await testTempDir("split-link-targets");
  const outside = await testTempDir("split-link-targets-outside");
  const home = join(dir, "workspaces", "home");
  await mkdir(join(home, "actions", "deep"), { recursive: true });
  await writeFile(join(home, "actions", "into.prompt.md"), "---\nlabel: Into\n---\n");
  await writeFile(join(home, "actions", "dangling.script.md"), "---\nlabel: Dangling\n---\n");
  await writeFile(join(home, "actions", "deep", "below.script.md"), "---\nlabel: Below\n---\n");
  // prompts/ leads out of the workspace; a broken link holds a script's place; scripts/deep leads out.
  await symlink(outside, join(home, "prompts"));
  await mkdir(join(home, "scripts"), { recursive: true });
  await symlink(join(outside, "nothing-here"), join(home, "scripts", "dangling.script.md"));
  await symlink(outside, join(home, "scripts", "deep"));

  using errors = captureErrors();
  split({}, dir);

  // Each stays where it was, and is said to.
  for (const path of ["into.prompt.md", "dangling.script.md", "deep/below.script.md"])
    expect(await exists(join(home, "actions", path))).toBe(true);
  expect(await readdir(outside)).toEqual([]);
  expect((await lstat(join(home, "scripts", "dangling.script.md"))).isSymbolicLink()).toBe(true);
  expect(errors.lines.filter((line) => line.includes("was left where it is"))).toHaveLength(3);
});

test("the kind: line goes as text, and only from the frontmatter", async () => {
  const dir = await testTempDir("split-kind-lines");
  const cases: readonly (readonly [string, string, string])[] = [
    [
      "plain",
      "---\nlabel: A\nkind: prompt\ntarget: agent\n---\nbody\n",
      "---\nlabel: A\ntarget: agent\n---\nbody\n",
    ],
    // No frontmatter, or none closed: left alone.
    ["none", "kind: prompt\n", "kind: prompt\n"],
    ["unclosed", "---\nkind: prompt\n", "---\nkind: prompt\n"],
    // A nested key named kind is not the file's; a body's line is the body's.
    [
      "nested",
      "---\nlabel: A\nmeta:\n  kind: x\n---\nkind: body\n",
      "---\nlabel: A\nmeta:\n  kind: x\n---\nkind: body\n",
    ],
  ];
  const home = join(dir, "workspaces", "home", "prompts");
  await mkdir(home, { recursive: true });
  for (const [name, text] of cases) await writeFile(join(home, `${name}.prompt.md`), text);
  split({}, dir);
  for (const [name, , expected] of cases)
    expect(await readFile(join(home, `${name}.prompt.md`), "utf8"), name).toBe(expected);
});

test("a config that records the split under its old name is not split again, and loses the old records", async () => {
  const dir = await testTempDir("split-recorded");
  const mine = join(dir, "workspaces", "home", "actions", "mine.script.md");
  await mkdir(dirname(mine), { recursive: true });
  await writeFile(mine, "---\nlabel: Mine\n---\ntrue\n");
  const before = {
    planTemplate: "# ",
    scriptsAndPromptsSplit: true,
    globalFilesRetired: true,
    typedFilesConverted: true,
  };
  expect(split(before, dir)).toEqual({ planTemplate: "# " });
  expect(await exists(mine)).toBe(true);
});
