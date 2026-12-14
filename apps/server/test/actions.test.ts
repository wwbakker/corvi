import { expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { ConfigIndex } from "@corvi/contracts/config-files";
import { configIndexOf } from "../src/config-files/server/configIndex.ts";
import { globalConfigRoot, workspaceConfigSources } from "../src/capabilities/configFiles.ts";
import { listActionsFor, runActionFor } from "../src/actions/server/run.ts";
import { copyBuiltins } from "../src/settings/server/builtinCopies.ts";
import { writeSettings } from "../src/settings/server/settings.ts";
import type { Change } from "@corvi/changes/record";
import { configPath, reloadConfig } from "../src/workspace/server/index.ts";
import { captureErrors, checkoutsOf, runEffect, testTempDir, gitRepo } from "./helpers.ts";

/** The change the listing is asked about: its phase is what the filter reads. */
const changeWith = (over: Partial<Change> = {}): Change => ({
  id: "PROJ-actions",
  branch: "PROJ-actions",
  checkouts: checkoutsOf([]),
  state: "Implementation",
  createdAt: new Date().toISOString(),
  ...over,
});

/** These tests write a config file and action files where `configPath()` points — which is the
 * ambient `CORVI_CONFIG`, and outside the wrapper (a focused `bun test`) that is the user's own
 * `~/.config/corvi/config.json`. So the env is pointed at this run's own directory first, before
 * anything reads it: config tests never touch the real config. */
const own = await testTempDir("actions");
process.env.CORVI_CONFIG = join(own, "config.json");
await mkdir(join(own, "actions"), { recursive: true });
await writeFile(configPath(), "{}");

/** The smallest file that parses: a label and what it delivers. */
const sayHello = "---\nlabel: Say hello\ntarget: active\n---\necho hello\n";

/** Write, or delete, a file of Global's folder by its path there. */
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(own, path)), { recursive: true });
  await writeFile(join(own, path), text);
};
const drop = (path: string): Promise<void> => rm(join(own, path), { force: true });

/** What Global's index says of its typed files. */
const globalIndex = (): Promise<ConfigIndex> =>
  runEffect(
    configIndexOf({
      root: globalConfigRoot(),
      sources: workspaceConfigSources({ id: "", name: "" }, [], { workspace: false }),
      reach: { kind: "global" },
      prefix: "",
    }),
  );

test("an action is a script or a prompt by its extension, in any folder", async () => {
  await put("actions/anywhere/deep/say-hello.prompt.md", sayHello);
  await put("actions/tools/setup.script.md", "---\nlabel: Set up\ntarget: new\n---\nbun run setup\n");
  const listed = await runEffect(listActionsFor(changeWith()));
  expect(listed.find((one) => one.label === "Say hello")).toMatchObject({
    key: "global:actions/anywhere/deep/say-hello",
    kind: "prompt",
  });
  expect(listed.find((one) => one.label === "Set up")).toMatchObject({
    key: "global:actions/tools/setup",
    kind: "command",
  });
  // The index says the same of them, by type.
  const index = await globalIndex();
  expect(index.files.find((one) => one.path === "actions/anywhere/deep/say-hello.prompt.md")).toMatchObject({
    type: "prompt",
    id: "actions/anywhere/deep/say-hello",
    label: "Say hello",
  });
  // A file that is not an action is listed with its reasons, and not offered.
  await put("actions/broken.script.md", "---\nkind: command\n---\nrm -rf\n");
  expect(
    (await globalIndex()).files.find((one) => one.path === "actions/broken.script.md")?.problems?.join("; "),
  ).toContain("label: required");
  // A plain `.md` is just a file.
  await put("actions/notes.md", sayHello);
  expect((await globalIndex()).files.some((one) => one.path === "actions/notes.md")).toBe(false);
  await Promise.all(
    ["actions/anywhere", "actions/tools", "actions/broken.script.md", "actions/notes.md"].map((path) =>
      rm(join(own, path), { recursive: true, force: true }),
    ),
  );
});

test("an action that names its phases is offered only in them", async () => {
  // The shipped brief runs from its global copy, as the server makes it on start.
  await runEffect(copyBuiltins);
  await put(
    "actions/only-ideation.prompt.md",
    "---\nlabel: Shape the plan\ntarget: agent\nphases: [Ideation]\n---\nhello\n",
  );
  await put("actions/any-phase.prompt.md", "---\nlabel: Anywhere\ntarget: active\n---\nhello\n");
  const labels = async (state: Change["state"]): Promise<string[]> =>
    (await runEffect(listActionsFor(changeWith({ state })))).map((a) => a.label);

  // In its phase it is offered, and so is the shipped brief (whose only phase this is).
  expect(await labels("Ideation")).toContain("Shape the plan");
  expect(await labels("Ideation")).toContain("Send PLAN.md instructions");
  // Outside it the phase filter hides both, while an action without phases is offered anywhere.
  expect(await labels("Implementation")).not.toContain("Shape the plan");
  expect(await labels("Implementation")).not.toContain("Send PLAN.md instructions");
  expect(await labels("Implementation")).toContain("Anywhere");

  await drop("actions/any-phase.prompt.md");
  await drop("actions/only-ideation.prompt.md");
});

test("an action turned off is listed as off, not offered, and refused when run", async () => {
  await put("actions/resting.prompt.md", "---\nlabel: Resting\nenabled: false\n---\nhello\n");
  const listing = await globalIndex();
  expect(listing.files.find((f) => f.id === "actions/resting")).toMatchObject({
    label: "Resting",
    enabled: false,
  });
  expect((await runEffect(listActionsFor(changeWith()))).map((a) => a.label)).not.toContain("Resting");
  await expect(runEffect(runActionFor(changeWith(), "global:actions/resting"))).rejects.toThrow(
    '"Resting" is turned off',
  );
  await drop("actions/resting.prompt.md");
});

test("the shipped actions are copied to global once, and the legacy ideationPrompt moves into brief.prompt.md", async () => {
  const globalBrief = join(dirname(configPath()), "actions", "brief.prompt.md");
  const workspaceBrief = join(dirname(configPath()), "workspaces", "ws", "actions", "brief.prompt.md");
  await rm(globalBrief, { force: true });
  await writeFile(
    configPath(),
    JSON.stringify({
      ideationPrompt: "legacy briefing {id}",
      workspaces: [{ id: "ws", name: "Ws", settings: { ideationPrompt: "ws briefing" } }],
    }),
  );
  await runEffect(copyBuiltins);
  await runEffect(reloadConfig);

  // The prompt became the copy's body, under the shipped frontmatter; the workspace's its own file.
  const copied = await readFile(globalBrief, "utf8");
  expect(copied).toContain("label: Send PLAN.md instructions");
  expect(copied).toContain("legacy briefing {id}");
  expect(await readFile(workspaceBrief, "utf8")).toContain("ws briefing");
  const config = JSON.parse(await readFile(configPath(), "utf8")) as Record<string, unknown>;
  expect(config["ideationPrompt"]).toBeUndefined();
  expect(JSON.stringify(config["workspaces"])).not.toContain("ideationPrompt");
  expect(config["builtinsCopied"]).toMatchObject({ actions: ["brief", "workflow"] });
  // Copied once: an edit is kept, and a deleted copy stays deleted.
  await writeFile(globalBrief, "---\nlabel: Mine\ntarget: agent\n---\nmy briefing\n");
  await runEffect(copyBuiltins);
  expect(await readFile(globalBrief, "utf8")).toContain("my briefing");
  await rm(globalBrief);
  await runEffect(copyBuiltins);
  await expect(readFile(globalBrief, "utf8")).rejects.toThrow();

  await rm(join(dirname(configPath()), "workspaces"), { recursive: true, force: true });
  await writeFile(configPath(), "{}");
  await runEffect(reloadConfig);
});

test("the copy keeps what it recorded through a settings save, and never rewrites a config it cannot read", async () => {
  const dir = dirname(configPath());
  const step = join(dir, "workflow-steps", "plan.step.md");
  const brief = join(dir, "actions", "brief.prompt.md");
  await writeFile(configPath(), "{}");
  await runEffect(copyBuiltins);
  expect(await readFile(step, "utf8")).toContain("phase: Ideation");

  // A settings save keeps the record, so a deleted workflow step stays deleted.
  await runEffect(writeSettings({ notificationSound: false }));
  const saved = JSON.parse(await readFile(configPath(), "utf8")) as Record<string, unknown>;
  // (Read, not matched: bun's toMatchObject writes its matcher into the object it was given.)
  expect((saved["builtinsCopied"] as Record<string, readonly string[]>)["workflow-steps"]).toContain("plan");
  await rm(step);
  await runEffect(copyBuiltins);
  await expect(readFile(step, "utf8")).rejects.toThrow();

  // A brief the user already edited is theirs: the legacy prompt does not replace it. A mangled
  // workspace entry is passed over, and settings that held only the prompt go with it.
  await writeFile(brief, "---\nlabel: Mine\nkind: prompt\ntarget: agent\n---\nmy own\n");
  const withPrompt = {
    ...saved,
    ideationPrompt: "legacy",
    workspaces: [
      null,
      { name: "No id", settings: { ideationPrompt: "x" } },
      { id: "w2", name: "W2", settings: { ideationPrompt: "w2 prompt" } },
    ],
  };
  await writeFile(configPath(), JSON.stringify(withPrompt));
  await runEffect(copyBuiltins);
  expect(await readFile(brief, "utf8")).toContain("my own");
  expect(await readFile(join(dir, "workspaces", "w2", "actions", "brief.prompt.md"), "utf8")).toContain(
    "w2 prompt",
  );
  const retired = JSON.parse(await readFile(configPath(), "utf8")) as { workspaces: unknown[] };
  expect(retired.workspaces).toEqual([null, { name: "No id" }, { id: "w2", name: "W2" }]);

  // A config file that does not read is left exactly as it is, whatever the copy would do.
  await writeFile(configPath(), '{ "workspaces": [ oops');
  using errors = captureErrors();
  await runEffect(copyBuiltins);
  expect(errors.lines).toEqual([
    `${configPath()} does not read: the shipped actions, workflow files and subagent profiles were not copied`,
  ]);
  expect(await readFile(configPath(), "utf8")).toBe('{ "workspaces": [ oops');

  await rm(join(dir, "workspaces"), { recursive: true, force: true });
  await writeFile(configPath(), "{}");
  await runEffect(reloadConfig);
});

/** A real checkout, as the repository scope needs one: `checkoutFor` resolves the worktree on
 * the change's own branch, and a committed `git init -b <branch>` repo is its own worktree. */

test("a repository action is offered from its checkout's .corvi/, by its path there", async () => {
  const repo = await gitRepo(own, "repo-actions", { branch: "PROJ-repo-actions" });
  const change = changeWith({ branch: "PROJ-repo-actions", checkouts: checkoutsOf([repo]) });
  await mkdir(join(repo, ".corvi", "any", "folder"), { recursive: true });
  await writeFile(join(repo, ".corvi", "any", "folder", "say-hello.prompt.md"), sayHello);
  const listed = await runEffect(listActionsFor(change));
  expect(listed.find((one) => one.label === "Say hello")?.key).toBe(
    `repository:${basename(repo)}:any/folder/say-hello`,
  );
});
