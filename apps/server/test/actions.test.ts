import { expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import {
  actionFiles,
  deleteActionFile,
  deleteRepositoryActionFile,
  repositoryActionFiles,
  writeActionFile,
  writeRepositoryActionFile,
} from "../src/actions/server/files.ts";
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
const sayHello = "---\nlabel: Say hello\nkind: prompt\ntarget: active\n---\necho hello\n";

test("the page lists the shipped actions and the workspaces that can hold files", async () => {
  const listing = await runEffect(actionFiles());
  const brief = listing.files.find((f) => f.id === "brief");
  expect(brief?.scope).toBe("builtin");
  expect(brief?.label).toBe("Send PLAN.md instructions");
  expect(brief?.problems).toBeUndefined();
  expect(listing.workspaces.length).toBeGreaterThan(0); // the default workspace stands in
});

test("a written file is listed with its label; one that is not an action is refused with reasons", async () => {
  const after = await runEffect(writeActionFile({ scope: "global", id: "say-hello", text: sayHello }));
  const found = after.files.find((f) => f.id === "say-hello");
  expect(found?.label).toBe("Say hello");
  expect(found?.scope).toBe("global");
  // The list is read from disk, not from memory.
  expect(await readFile(join(dirname(configPath()), "actions", "say-hello.md"), "utf8")).toBe(sayHello);

  await expect(
    runEffect(writeActionFile({ scope: "global", id: "broken", text: "---\nkind: command\n---\nrm -rf\n" })),
  ).rejects.toThrow("label: required");
  const listing = await runEffect(actionFiles());
  expect(listing.files.find((f) => f.id === "broken")).toBeUndefined();

  const gone = await runEffect(deleteActionFile({ scope: "global", id: "say-hello" }));
  expect(gone.files.find((f) => f.id === "say-hello")).toBeUndefined();
});

test("ids and scopes are policed", async () => {
  await expect(
    runEffect(writeActionFile({ scope: "global", id: "../evil", text: sayHello })),
  ).rejects.toThrow("not a file name Corvi can use");
  await expect(
    runEffect(writeActionFile({ scope: "workspace", workspace: "no-such", id: "x", text: sayHello })),
  ).rejects.toThrow("no such workspace");
});

test("an action that names its phases is offered only in them", async () => {
  // The shipped brief runs from its global copy, as the server makes it on start.
  await runEffect(copyBuiltins);
  await runEffect(
    writeActionFile({
      scope: "global",
      id: "only-ideation",
      text: "---\nlabel: Shape the plan\nkind: prompt\ntarget: agent\nphases: [Ideation]\n---\nhello\n",
    }),
  );
  await runEffect(
    writeActionFile({
      scope: "global",
      id: "any-phase",
      text: "---\nlabel: Anywhere\nkind: prompt\ntarget: active\n---\nhello\n",
    }),
  );
  const labels = async (state: Change["state"]): Promise<string[]> =>
    (await runEffect(listActionsFor(changeWith({ state })))).map((a) => a.label);

  // In its phase it is offered, and so is the shipped brief (whose only phase this is).
  expect(await labels("Ideation")).toContain("Shape the plan");
  expect(await labels("Ideation")).toContain("Send PLAN.md instructions");
  // Outside it the phase filter hides both, while an action without phases is offered anywhere.
  expect(await labels("Implementation")).not.toContain("Shape the plan");
  expect(await labels("Implementation")).not.toContain("Send PLAN.md instructions");
  expect(await labels("Implementation")).toContain("Anywhere");

  await runEffect(deleteActionFile({ scope: "global", id: "any-phase" }));
  await runEffect(deleteActionFile({ scope: "global", id: "only-ideation" }));
});

test("an action turned off is listed as off, not offered, and refused when run", async () => {
  const listing = await runEffect(
    writeActionFile({
      scope: "global",
      id: "resting",
      text: "---\nlabel: Resting\nkind: prompt\nenabled: false\n---\nhello\n",
    }),
  );
  expect(listing.files.find((f) => f.id === "resting")).toMatchObject({ label: "Resting", enabled: false });
  expect((await runEffect(listActionsFor(changeWith()))).map((a) => a.label)).not.toContain("Resting");
  await expect(runEffect(runActionFor(changeWith(), "global:resting"))).rejects.toThrow(
    '"Resting" is turned off',
  );
  await runEffect(deleteActionFile({ scope: "global", id: "resting" }));
});

test("the shipped actions are copied to global once, and the legacy ideationPrompt moves into brief.md", async () => {
  const globalBrief = join(dirname(configPath()), "actions", "brief.md");
  const workspaceBrief = join(dirname(configPath()), "workspaces", "ws", "actions", "brief.md");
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
  // The page lists the copy as the user's, and the shipped one apart from it.
  const listing = await runEffect(actionFiles());
  expect(listing.files.find((f) => f.id === "brief" && f.scope === "global")?.text).toBe(copied);
  expect(listing.files.find((f) => f.id === "brief" && f.scope === "builtin")?.text).not.toContain(
    "legacy briefing",
  );

  // Copied once: an edit is kept, and a deleted copy stays deleted.
  await runEffect(
    writeActionFile({
      scope: "global",
      id: "brief",
      text: "---\nlabel: Mine\nkind: prompt\ntarget: agent\n---\nmy briefing\n",
    }),
  );
  await runEffect(copyBuiltins);
  expect(await readFile(globalBrief, "utf8")).toContain("my briefing");
  await runEffect(deleteActionFile({ scope: "global", id: "brief" }));
  await runEffect(copyBuiltins);
  await expect(readFile(globalBrief, "utf8")).rejects.toThrow();

  await rm(join(dirname(configPath()), "workspaces"), { recursive: true, force: true });
  await writeFile(configPath(), "{}");
  await runEffect(reloadConfig);
});

test("the copy keeps what it recorded through a settings save, and never rewrites a config it cannot read", async () => {
  const dir = dirname(configPath());
  const step = join(dir, "workflow-steps", "plan.md");
  const brief = join(dir, "actions", "brief.md");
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
  expect(await readFile(join(dir, "workspaces", "w2", "actions", "brief.md"), "utf8")).toContain("w2 prompt");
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

test("a repository action is listed, written and deleted through its checkout", async () => {
  const repo = await gitRepo(own, "repo-actions", { branch: "PROJ-repo-actions" });
  const change = changeWith({ branch: "PROJ-repo-actions", checkouts: checkoutsOf([repo]) });
  // The checkout's own files are listed under the repository's name — problems and all.
  await mkdir(join(repo, ".corvi", "actions"), { recursive: true });
  await writeFile(join(repo, ".corvi", "actions", "broken.md"), "---\nkind: command\n---\nrm -rf\n");
  const before = await runEffect(repositoryActionFiles(change));
  expect(before.repositories.map((one) => one.repository)).toEqual([basename(repo)]);
  expect(before.repositories[0]?.files.find((f) => f.id === "broken")?.problems).toBeDefined();

  const written = await runEffect(
    writeRepositoryActionFile(change, { repository: basename(repo), id: "say-hello", text: sayHello }),
  );
  expect(written.repositories[0]?.files.find((f) => f.id === "say-hello")?.label).toBe("Say hello");

  const gone = await runEffect(
    deleteRepositoryActionFile(change, { repository: basename(repo), id: "say-hello" }),
  );
  expect(gone.repositories[0]?.files.find((f) => f.id === "say-hello")).toBeUndefined();
});

test("a repository the change does not carry is refused rather than invented", async () => {
  await expect(
    runEffect(writeRepositoryActionFile(changeWith(), { repository: "nope", id: "x", text: sayHello })),
  ).rejects.toThrow(/no such repository/);
});
