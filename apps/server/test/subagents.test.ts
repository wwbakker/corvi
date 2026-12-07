/** The Subagents page's file operations, against the same isolated config the actions tests
 * use: the shipped profile, a written one, a refused one, and deletion — and the copy of the shipped
 * profile the server makes, turned off. */
import { expect, test } from "bun:test";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import {
  deleteRepositorySubagentFile,
  deleteSubagentFile,
  repositorySubagentFiles,
  subagentFiles,
  writeRepositorySubagentFile,
  writeSubagentFile,
} from "../src/subagents/server/files.ts";
import type { Change } from "@corvi/changes/record";
import { configPath } from "../src/workspace/server/index.ts";
import { profileNamed, profilesFor } from "../src/subagents/server/run.ts";
import { copyBuiltins } from "../src/settings/server/builtinCopies.ts";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { checkoutsOf, runEffect, runSh, testTempDir } from "./helpers.ts";

const own = await testTempDir("subagents");
process.env.CORVI_CONFIG = join(own, "config.json");
await mkdir(join(own, "subagents"), { recursive: true });
await writeFile(configPath(), "{}");

const mine = "---\nlabel: My reviewer\nharness: pi\neffort: high\n---\nReview {prompt}\n";

test("the page lists the shipped profiles and the workspaces that can hold files", async () => {
  const listing = await runEffect(subagentFiles());
  const reviewer = listing.files.find((file) => file.id === "reviewer");
  expect(reviewer?.scope).toBe("builtin");
  expect(reviewer?.label).toBe("Reviewer");
  expect(reviewer?.problems).toBeUndefined();
  // Shipped turned off: its copy in Global is offered only once the user switches it on.
  expect(reviewer?.enabled).toBe(false);
  expect(listing.workspaces.length).toBeGreaterThan(0);
});

test("a written profile is listed with its label; one that is not a profile is refused with reasons", async () => {
  const after = await runEffect(writeSubagentFile({ scope: "global", id: "mine", text: mine }));
  const found = after.files.find((file) => file.id === "mine");
  expect(found?.label).toBe("My reviewer");
  expect(found?.scope).toBe("global");

  await expect(
    runEffect(
      writeSubagentFile({ scope: "global", id: "broken", text: "---\nlabel: X\nharness: cursor\n---\nbody" }),
    ),
  ).rejects.toThrow(/harness/);
});

test("a profile that names its phases is offered only in them", async () => {
  const change = {
    id: "PROJ-phases",
    branch: "PROJ-phases",
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  await runEffect(
    writeSubagentFile({
      scope: "global",
      id: "phase-worker",
      text: "---\nlabel: Phase worker\nharness: pi\nphases: [Verification]\n---\nCheck it.\n",
    }),
  );
  expect((await runEffect(profilesFor(change))).profiles.map((profile) => profile.key)).not.toContain(
    "global:phase-worker",
  );
  const verifying = { ...change, state: "Verification" } as Change;
  expect((await runEffect(profilesFor(verifying))).profiles.map((profile) => profile.key)).toContain(
    "global:phase-worker",
  );
});

test("a profile turned off is listed as off and not offered", async () => {
  const change = {
    id: "PROJ-off",
    branch: "PROJ-off",
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  const listing = await runEffect(
    writeSubagentFile({
      scope: "global",
      id: "resting",
      text: "---\nlabel: Resting\nharness: pi\nenabled: false\n---\nCheck it.\n",
    }),
  );
  expect(listing.files.find((file) => file.id === "resting")).toMatchObject({
    label: "Resting",
    enabled: false,
  });
  expect((await runEffect(profilesFor(change))).profiles.map((profile) => profile.key)).not.toContain(
    "global:resting",
  );
  await runEffect(deleteSubagentFile({ scope: "global", id: "resting" }));
});

test("an unknown workspace is refused rather than invented", async () => {
  await expect(
    runEffect(writeSubagentFile({ scope: "workspace", workspace: "nope", id: "mine", text: mine })),
  ).rejects.toThrow(/no such workspace/);
});

test("deleting a written profile leaves the shipped ones listed", async () => {
  const after = await runEffect(deleteSubagentFile({ scope: "global", id: "mine" }));
  expect(after.files.find((file) => file.id === "mine")).toBeUndefined();
  expect(after.files.find((file) => file.id === "reviewer" && file.scope === "builtin")).toBeDefined();
});

test("a shipped profile is never offered from where it ships", async () => {
  const change = {
    id: "PROJ-builtin",
    branch: "PROJ-builtin",
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  const keys = async (): Promise<readonly string[]> =>
    (await runEffect(profilesFor(change))).profiles.map((profile) => profile.key);
  /** The key of the profile a name stands for, or undefined when it stands for none. */
  const keyNamed = async (name: string): Promise<string | undefined> => {
    const named = await runEffect(profileNamed(change, name));
    return "profile" in named ? named.profile.key : undefined;
  };
  expect(await keys()).not.toContain("builtin:reviewer");
  expect(await keyNamed("builtin:reviewer")).toBeUndefined();

  // The copy the server makes is turned off: listed on the page, not offered.
  await runEffect(copyBuiltins);
  const copy = join(own, "subagents", "reviewer.md");
  expect(await readFile(copy, "utf8")).toBe(
    await readFile(join(builtinSubagentProfilesDir(), "reviewer.md"), "utf8"),
  );
  const config = JSON.parse(await readFile(configPath(), "utf8")) as Record<string, Record<string, unknown>>;
  expect(config["builtinsCopied"]?.["subagents"]).toEqual(["reviewer"]);
  expect(await keys()).not.toContain("global:reviewer");
  // The old key names the copy, so a create that still says `builtin:reviewer` is told it is off.
  expect(await keyNamed("builtin:reviewer")).toBe("global:reviewer");
  // So does its bare id: one profile has it.
  expect(await keyNamed("reviewer")).toBe("global:reviewer");

  // Switched on, the copy is offered; deleted, it stays deleted and nothing takes its place.
  const on = (await readFile(copy, "utf8")).replace("enabled: false\n", "");
  await runEffect(writeSubagentFile({ scope: "global", id: "reviewer", text: on }));
  expect(await keys()).toContain("global:reviewer");
  await runEffect(deleteSubagentFile({ scope: "global", id: "reviewer" }));
  await runEffect(copyBuiltins);
  expect(await keys()).not.toContain("global:reviewer");
  expect(await keyNamed("builtin:reviewer")).toBeUndefined();
});

test("an untouched copy of the old review instructions is updated; an edited one is kept", async () => {
  const stepsDir = join(own, "workflow-steps");
  const templatesDir = join(own, "workflow-templates");
  const workspaceSteps = join(own, "workspaces", "ws", "workflow-steps");
  const workspaceTemplates = join(own, "workspaces", "ws", "workflow-templates");
  for (const dir of [stepsDir, templatesDir, workspaceSteps, workspaceTemplates]) {
    await mkdir(dir, { recursive: true });
  }
  const shippedStep = await readFile(join(builtinWorkflowStepsDir(), "agent-review.md"), "utf8");
  const shippedTemplate = await readFile(join(builtinWorkflowTemplatesDir(), "feature.yaml"), "utf8");
  expect(shippedStep).not.toContain("builtin:reviewer");
  expect(shippedTemplate).not.toContain("builtin:reviewer");

  // The texts exactly as they shipped before, kept as fixtures.
  const before = join(import.meta.dir, "fixtures", "review-before");
  const oldStep = await readFile(join(before, "agent-review.md"), "utf8");
  const oldTemplate = await readFile(join(before, "feature.yaml"), "utf8");
  expect(oldStep).toContain("builtin:reviewer");
  expect(oldTemplate).toContain("builtin:reviewer");
  const edited = `${oldTemplate}# mine\n`;
  await writeFile(join(stepsDir, "agent-review.md"), oldStep);
  await writeFile(join(workspaceSteps, "agent-review.md"), oldStep);
  await writeFile(join(workspaceTemplates, "feature.yaml"), oldTemplate);
  await writeFile(join(templatesDir, "feature.yaml"), edited);

  await runEffect(copyBuiltins);
  expect(await readFile(join(stepsDir, "agent-review.md"), "utf8")).toBe(shippedStep);
  expect(await readFile(join(workspaceSteps, "agent-review.md"), "utf8")).toBe(shippedStep);
  expect(await readFile(join(workspaceTemplates, "feature.yaml"), "utf8")).toBe(shippedTemplate);
  expect(await readFile(join(templatesDir, "feature.yaml"), "utf8")).toBe(edited);

  await writeFile(join(templatesDir, "feature.yaml"), oldTemplate);
  await runEffect(copyBuiltins);
  expect(await readFile(join(templatesDir, "feature.yaml"), "utf8")).toBe(shippedTemplate);

  // The step as it shipped next, before it said where a long await belongs: updated as well.
  const foregroundAwait = await readFile(join(before, "agent-review-foreground-await.md"), "utf8");
  expect(foregroundAwait).not.toContain("background shell");
  expect(shippedStep).toContain("background shell");
  await writeFile(join(stepsDir, "agent-review.md"), foregroundAwait);
  await writeFile(join(workspaceSteps, "agent-review.md"), `${foregroundAwait}\nMine.\n`);
  await runEffect(copyBuiltins);
  expect(await readFile(join(stepsDir, "agent-review.md"), "utf8")).toBe(shippedStep);
  expect(await readFile(join(workspaceSteps, "agent-review.md"), "utf8")).toBe(`${foregroundAwait}\nMine.\n`);
  await rm(join(own, "workspaces"), { recursive: true, force: true });
});

test("an untouched copy of an earlier plan step is updated; an edited one is kept", async () => {
  const stepsDir = join(own, "workflow-steps");
  const workspaceSteps = join(own, "workspaces", "ws", "workflow-steps");
  for (const dir of [stepsDir, workspaceSteps]) await mkdir(dir, { recursive: true });
  const shipped = await readFile(join(builtinWorkflowStepsDir(), "plan.md"), "utf8");
  expect(shipped).toContain("installed source");

  // Each text exactly as it shipped before, kept as fixtures.
  const before = join(import.meta.dir, "fixtures", "plan-before");
  const first = await readFile(join(before, "plan-first.md"), "utf8");
  const inbox = await readFile(join(before, "plan-inbox.md"), "utf8");
  const edited = `${inbox}Mine.\n`;
  await writeFile(join(stepsDir, "plan.md"), first);
  await writeFile(join(workspaceSteps, "plan.md"), edited);

  await runEffect(copyBuiltins);
  expect(await readFile(join(stepsDir, "plan.md"), "utf8")).toBe(shipped);
  expect(await readFile(join(workspaceSteps, "plan.md"), "utf8")).toBe(edited);

  await writeFile(join(workspaceSteps, "plan.md"), inbox);
  await runEffect(copyBuiltins);
  expect(await readFile(join(workspaceSteps, "plan.md"), "utf8")).toBe(shipped);
  await rm(join(own, "workspaces"), { recursive: true, force: true });
});

test("an untouched copy of every earlier shipped step text is updated", async () => {
  // Each text exactly as it shipped before, kept as fixtures: `steps-before/<step id>/<name>.md`.
  const before = join(import.meta.dir, "fixtures", "steps-before");
  const stepsDir = join(own, "workflow-steps");
  await mkdir(stepsDir, { recursive: true });
  for (const id of await readdir(before)) {
    const shipped = await readFile(join(builtinWorkflowStepsDir(), `${id}.md`), "utf8");
    for (const name of await readdir(join(before, id))) {
      const earlier = await readFile(join(before, id, name), "utf8");
      expect(earlier).not.toBe(shipped);
      await writeFile(join(stepsDir, `${id}.md`), earlier);
      await runEffect(copyBuiltins);
      expect(await readFile(join(stepsDir, `${id}.md`), "utf8")).toBe(shipped);
    }
    // One the user edited is theirs, and stays.
    await writeFile(join(stepsDir, `${id}.md`), `${shipped}Mine.\n`);
    await runEffect(copyBuiltins);
    expect(await readFile(join(stepsDir, `${id}.md`), "utf8")).toBe(`${shipped}Mine.\n`);
    await writeFile(join(stepsDir, `${id}.md`), shipped);
  }
});

test("an id that is a path is refused rather than written outside the scope", async () => {
  await expect(
    runEffect(writeSubagentFile({ scope: "global", id: "../escape", text: mine })),
  ).rejects.toThrow(/file name/);
});

/** A real checkout, as the repository scope needs one: `checkoutFor` resolves the worktree on
 * the change's own branch, and a committed `git init -b <branch>` repo is its own worktree. */
const repoFixture = async (name: string, branch: string): Promise<string> => {
  const dir = join(own, name);
  await runSh(["git", "init", "-b", branch, dir]);
  await writeFile(join(dir, "README.md"), "hi\n");
  await runSh(["git", "add", "."], dir);
  await runSh(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"], dir);
  return dir;
};

test("a repository profile is listed, written and deleted through its checkout", async () => {
  const repo = await repoFixture("repo-sub", "PROJ-repo-sub");
  const change = {
    id: "PROJ-repo-sub",
    branch: "PROJ-repo-sub",
    checkouts: checkoutsOf([repo]),
    state: "Implementation",
    createdAt: new Date().toISOString(),
  } as Change;
  // The checkout's own files are listed under the repository's name — problems and all.
  await mkdir(join(repo, ".corvi", "subagents"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "subagents", "broken.md"),
    "---\nlabel: X\nharness: cursor\n---\nbody\n",
  );
  const before = await runEffect(repositorySubagentFiles(change));
  expect(before.repositories.map((one) => one.repository)).toEqual([basename(repo)]);
  expect(before.repositories[0]?.files.find((f) => f.id === "broken")?.problems).toBeDefined();

  const written = await runEffect(
    writeRepositorySubagentFile(change, { repository: basename(repo), id: "mine", text: mine }),
  );
  expect(written.repositories[0]?.files.find((f) => f.id === "mine")?.label).toBe("My reviewer");

  const gone = await runEffect(
    deleteRepositorySubagentFile(change, { repository: basename(repo), id: "mine" }),
  );
  expect(gone.repositories[0]?.files.find((f) => f.id === "mine")).toBeUndefined();
});

test("a repository the change does not carry is refused rather than invented", async () => {
  const change = {
    id: "PROJ-no-repo",
    branch: "PROJ-no-repo",
    checkouts: checkoutsOf([]),
    state: "Implementation",
    createdAt: new Date().toISOString(),
  } as Change;
  await expect(
    runEffect(writeRepositorySubagentFile(change, { repository: "nope", id: "x", text: mine })),
  ).rejects.toThrow(/no such repository/);
});
