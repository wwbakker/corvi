import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { ConfigIndex } from "@corvi/contracts/config-files";
import { configIndexOf } from "../src/config-files/server/configIndex.ts";
import { workspaceConfigRoot, workspaceConfigSources } from "../src/capabilities/configFiles.ts";
import { listPromptsFor, listScriptsFor, runPromptFor } from "../src/scripts-and-prompts/server/run.ts";
import type { Change } from "@corvi/changes/record";
import { configPath, DEFAULT_WORKSPACE } from "../src/workspace/server/index.ts";
import { checkoutsOf, runEffect, testTempDir, gitRepo } from "./helpers.ts";

/** The change the listing is asked about: its phase is what the filter reads. */
const changeWith = (over: Partial<Change> = {}): Change => ({
  id: "PROJ-scripts",
  branch: "PROJ-scripts",
  checkouts: checkoutsOf([]),
  state: "Implementation",
  createdAt: new Date().toISOString(),
  ...over,
});

/** These tests write a config file and script and prompt files where `configPath()` points — which is the
 * ambient `CORVI_CONFIG`, and outside the wrapper (a focused `bun test`) that is the user's own
 * `~/.config/corvi/config.json`. So the env is pointed at this run's own directory first, before
 * anything reads it: config tests never touch the real config. */
const own = await testTempDir("scripts-prompts");
process.env.CORVI_CONFIG = join(own, "config.json");
await writeFile(configPath(), "{}");
/** The change's workspace (the default one) and its folder. */
const workspace = DEFAULT_WORKSPACE;
const folder = join(own, "workspaces", workspace.id);

/** The smallest file that parses: a label and what it delivers. */
const sayHello = "---\nlabel: Say hello\ntarget: active\n---\necho hello\n";

/** Write, or delete, a file of the workspace's folder by its path there. */
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), text);
};
const drop = (path: string): Promise<void> => rm(join(folder, path), { force: true });

/** What the workspace's index says of its typed files. */
const workspaceIndex = (): Promise<ConfigIndex> =>
  runEffect(
    configIndexOf({
      parts: [{ root: workspaceConfigRoot(workspace), prefix: "" }],
      sources: workspaceConfigSources(workspace),
      reach: { kind: "workspace", workspace: workspace.id },
    }),
  );

test("a script and a prompt are told by their extension, in any folder", async () => {
  await put("anywhere/deep/say-hello.prompt.md", sayHello);
  await put("tools/setup.script.md", "---\nlabel: Set up\ntarget: new\n---\nbun run setup\n");
  // A script and a prompt of one name are two files, each listed among its own type.
  await put("tools/setup.prompt.md", "---\nlabel: Explain the setup\n---\nWhat does setup do?\n");
  const scripts = await runEffect(listScriptsFor(changeWith()));
  const prompts = await runEffect(listPromptsFor(changeWith()));
  expect(prompts.find((one) => one.label === "Say hello")).toMatchObject({
    key: "workspace:anywhere/deep/say-hello",
    target: "active",
  });
  expect(scripts.find((one) => one.label === "Set up")).toMatchObject({
    key: "workspace:tools/setup",
    target: "new",
  });
  expect(prompts.find((one) => one.label === "Explain the setup")?.key).toBe("workspace:tools/setup");
  expect(scripts.some((one) => one.label === "Say hello")).toBe(false);
  // The index says the same of them, by type, each with its own label and no problem.
  const index = await workspaceIndex();
  expect(index.files.find((one) => one.path === "anywhere/deep/say-hello.prompt.md")).toMatchObject({
    type: "prompt",
    id: "anywhere/deep/say-hello",
    label: "Say hello",
  });
  expect(index.files.find((one) => one.path === "tools/setup.script.md")).toMatchObject({ label: "Set up" });
  expect(index.files.find((one) => one.path === "tools/setup.prompt.md")).toMatchObject({
    label: "Explain the setup",
  });
  expect(index.files.find((one) => one.path === "tools/setup.prompt.md")?.problems).toBeUndefined();
  // A file that does not read is listed with its reasons, and not offered.
  await put("broken.script.md", "---\ntarget: new\n---\nrm -rf\n");
  expect(
    (await workspaceIndex()).files.find((one) => one.path === "broken.script.md")?.problems?.join("; "),
  ).toContain("label: required");
  // A plain `.md` is just a file.
  await put("notes.md", sayHello);
  expect((await workspaceIndex()).files.some((one) => one.path === "notes.md")).toBe(false);
  await Promise.all(
    ["anywhere", "tools", "broken.script.md", "notes.md"].map((path) =>
      rm(join(folder, path), { recursive: true, force: true }),
    ),
  );
});

test("a prompt that names its phases is offered only in them", async () => {
  // The shipped brief is read where it ships.
  await put(
    "prompts/only-ideation.prompt.md",
    "---\nlabel: Shape the plan\ntarget: agent\nphases: [Ideation]\n---\nhello\n",
  );
  await put("prompts/any-phase.prompt.md", "---\nlabel: Anywhere\ntarget: active\n---\nhello\n");
  const labels = async (state: Change["state"]): Promise<string[]> =>
    (await runEffect(listPromptsFor(changeWith({ state })))).map((a) => a.label);

  // In its phase it is offered, and so is the shipped brief (whose only phase this is).
  expect(await labels("Ideation")).toContain("Shape the plan");
  expect(await labels("Ideation")).toContain("Send PLAN.md instructions");
  // Outside it the phase filter hides both, while a prompt without phases is offered anywhere.
  expect(await labels("Implementation")).not.toContain("Shape the plan");
  expect(await labels("Implementation")).not.toContain("Send PLAN.md instructions");
  expect(await labels("Implementation")).toContain("Anywhere");

  await drop("prompts/any-phase.prompt.md");
  await drop("prompts/only-ideation.prompt.md");
});

test("a prompt turned off is listed as off, not offered, and refused when run", async () => {
  await put("prompts/resting.prompt.md", "---\nlabel: Resting\nenabled: false\n---\nhello\n");
  const listing = await workspaceIndex();
  expect(listing.files.find((f) => f.id === "prompts/resting")).toMatchObject({
    label: "Resting",
    enabled: false,
  });
  expect((await runEffect(listPromptsFor(changeWith()))).map((a) => a.label)).not.toContain("Resting");
  await expect(runEffect(runPromptFor(changeWith(), "workspace:prompts/resting"))).rejects.toThrow(
    '"Resting" is turned off',
  );
  await drop("prompts/resting.prompt.md");
});

/** A real checkout, as the repository scope needs one: `checkoutFor` resolves the worktree on
 * the change's own branch, and a committed `git init -b <branch>` repo is its own worktree. */

test("a repository prompt is offered from its checkout's .corvi/, by its path there", async () => {
  const repo = await gitRepo(own, "repo-prompts", { branch: "PROJ-repo-prompts" });
  const change = changeWith({ branch: "PROJ-repo-prompts", checkouts: checkoutsOf([repo]) });
  await mkdir(join(repo, ".corvi", "any", "folder"), { recursive: true });
  await writeFile(join(repo, ".corvi", "any", "folder", "say-hello.prompt.md"), sayHello);
  const listed = await runEffect(listPromptsFor(change));
  expect(listed.find((one) => one.label === "Say hello")?.key).toBe(
    `repository:${basename(repo)}:any/folder/say-hello`,
  );
});
