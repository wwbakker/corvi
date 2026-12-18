/** Subagent profiles as files, against the same isolated config the scripts and prompts tests use: a profile is
 * any `.subagent.md`, in any folder; what the index says of it; what a change is offered; and the
 * shipped profile, read where it ships and turned off. */
import { expect, test } from "bun:test";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { Change } from "@corvi/changes/record";
import type { ConfigIndex } from "@corvi/contracts/config-files";
import { workspaceConfigRoot, workspaceConfigSources } from "../src/capabilities/configFiles.ts";
import { configIndexOf } from "../src/config-files/server/configIndex.ts";
import { configPath, DEFAULT_WORKSPACE, reloadConfigSync } from "../src/workspace/server/index.ts";
import { profileNamed, profilesFor } from "../src/subagents/server/run.ts";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { checkoutsOf, runEffect, testTempDir, gitRepo } from "./helpers.ts";

const own = await testTempDir("subagents");
process.env.CORVI_CONFIG = join(own, "config.json");
await writeFile(configPath(), "{}");
/** The change's workspace (the default one) and its folder. */
const workspace = DEFAULT_WORKSPACE;
const folder = join(own, "workspaces", workspace.id);

const mine = "---\nlabel: My reviewer\nharness: pi\neffort: high\n---\nReview {prompt}\n";

const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), text);
};
const drop = (path: string): Promise<void> => rm(join(folder, path), { recursive: true, force: true });

const changeIn = (state: Change["state"], over: Partial<Change> = {}): Change =>
  ({
    id: "PROJ-subagents",
    branch: "PROJ-subagents",
    checkouts: [],
    state,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as Change;

const workspaceIndex = (): Promise<ConfigIndex> =>
  runEffect(
    configIndexOf({
      parts: [{ root: workspaceConfigRoot(workspace), prefix: "" }],
      sources: workspaceConfigSources(workspace),
      reach: { kind: "workspace", workspace: workspace.id },
    }),
  );

const keys = async (change: Change): Promise<readonly string[]> =>
  (await runEffect(profilesFor(change))).profiles.map((profile) => profile.key);

test("a profile is any .subagent.md, in any folder; one that is not a profile is listed with its reasons", async () => {
  await put("subagents/review/mine.subagent.md", mine);
  // A harness is any program's name, so only a blank one is not one.
  await put("subagents/broken.subagent.md", '---\nlabel: X\nharness: ""\n---\nbody');
  const index = await workspaceIndex();
  expect(index.files.find((file) => file.id === "subagents/review/mine")).toMatchObject({
    type: "subagent",
    label: "My reviewer",
    key: "workspace:subagents/review/mine",
  });
  expect(index.files.find((file) => file.id === "subagents/broken")?.problems?.join("; ")).toMatch(/harness/);
  expect(await keys(changeIn("Implementation"))).toContain("workspace:subagents/review/mine");
  // By its bare name, its path or its key alike.
  for (const name of ["mine", "subagents/review/mine", "workspace:subagents/review/mine"]) {
    const named = await runEffect(profileNamed(changeIn("Implementation"), name));
    expect("profile" in named ? named.profile.key : named, name).toBe("workspace:subagents/review/mine");
  }
  await drop("subagents/review");
  await drop("subagents/broken.subagent.md");
});

test("the index says when a profile's harness is one Corvi does not have, or is turned off", async () => {
  await put("subagents/mistaken.subagent.md", "---\nlabel: Mistaken\nharness: review-env\n---\nbody");
  await put("subagents/claude.subagent.md", "---\nlabel: On Claude\nharness: claude\n---\nbody");
  // Based on Claude Code's built-in: its harness is the base's.
  await put(
    "subagents/based.subagent.md",
    "---\nlabel: Based\nbasedOnHarnessProfile: builtin:claude\n---\nbody",
  );
  // Its base is a file whose own base names nothing: the reference check sees only the first step.
  await put("harnesses/derived.harness.md", "---\nlabel: Derived\nbasedOnHarnessProfile: missing\n---\n");
  await put("subagents/deep.subagent.md", "---\nlabel: Deep\nbasedOnHarnessProfile: derived\n---\nbody");
  // A program the base does not run.
  await put(
    "subagents/switched.subagent.md",
    "---\nlabel: Switched\nbasedOnHarnessProfile: builtin:claude\nharness: pi\n---\nbody",
  );
  await writeFile(configPath(), JSON.stringify({ disabledHarnesses: ["claude"] }));
  reloadConfigSync();
  try {
    const index = await workspaceIndex();
    const problems = (id: string): string =>
      index.files.find((file) => file.id === id)?.problems?.join("; ") ?? "";
    // `harness:` names a program: the problem says so, before anything starts.
    expect(problems("subagents/mistaken")).toContain('"review-env"');
    expect(problems("subagents/mistaken")).toContain("basedOnHarnessProfile");
    expect(problems("subagents/claude")).toBe("Claude Code is turned off in Settings › Harnesses");
    expect(problems("subagents/based")).toBe("Claude Code is turned off in Settings › Harnesses");
    expect(problems("subagents/switched")).toContain("mixes harnesses");
    expect(problems("subagents/deep")).toContain(
      'unknown harness profile "missing" (chain: harnesses/derived → missing)',
    );
  } finally {
    await writeFile(configPath(), "{}");
    reloadConfigSync();
    await drop("subagents/mistaken.subagent.md");
    await drop("subagents/claude.subagent.md");
    await drop("subagents/based.subagent.md");
    await drop("subagents/switched.subagent.md");
    await drop("subagents/deep.subagent.md");
    await drop("harnesses/derived.harness.md");
  }
});

test("a profile that names its phases is offered only in them", async () => {
  await put(
    "subagents/phase-worker.subagent.md",
    "---\nlabel: Phase worker\nharness: pi\nphases: [Verification]\n---\nCheck it.\n",
  );
  expect(await keys(changeIn("Implementation"))).not.toContain("workspace:subagents/phase-worker");
  expect(await keys(changeIn("Verification"))).toContain("workspace:subagents/phase-worker");
  await drop("subagents/phase-worker.subagent.md");
});

test("a profile turned off is listed as off and not offered", async () => {
  await put(
    "subagents/resting.subagent.md",
    "---\nlabel: Resting\nharness: pi\nenabled: false\n---\nCheck it.\n",
  );
  expect((await workspaceIndex()).files.find((file) => file.id === "subagents/resting")).toMatchObject({
    label: "Resting",
    enabled: false,
  });
  expect(await keys(changeIn("Implementation"))).not.toContain("workspace:subagents/resting");
  await drop("subagents/resting.subagent.md");
});

test("a shipped profile is read where it ships, turned off: a workspace copy turns it on", async () => {
  const change = changeIn("Implementation");
  const keyNamed = async (name: string): Promise<string | undefined> => {
    const named = await runEffect(profileNamed(change, name));
    return "profile" in named ? named.profile.key : undefined;
  };
  // Named, not offered: it is off.
  expect(await keys(change)).not.toContain("builtin:reviewer");
  expect(await keyNamed("builtin:reviewer")).toBe("builtin:reviewer");
  expect(await keyNamed("reviewer")).toBe("builtin:reviewer");

  // Copied to the workspace and switched on, the copy shadows it and is offered.
  const shipped = await readFile(join(builtinSubagentProfilesDir(), "reviewer.subagent.md"), "utf8");
  await put("reviewer.subagent.md", shipped.replace("enabled: false\n", ""));
  expect(await keys(change)).toContain("workspace:reviewer");
  expect(await keyNamed("reviewer")).toBe("workspace:reviewer");
  // A prefix still reaches the shipped one.
  expect(await keyNamed("builtin:reviewer")).toBe("builtin:reviewer");
  await drop("reviewer.subagent.md");
  expect(await keys(change)).not.toContain("workspace:reviewer");
});

test("no shipped step or template names the reviewer profile, which is off until you switch it on", async () => {
  for (const dir of [builtinWorkflowStepsDir(), builtinWorkflowTemplatesDir()]) {
    for (const name of await readdir(dir)) {
      expect(await readFile(join(dir, name), "utf8"), name).not.toContain("builtin:reviewer");
    }
  }
});

test("a repository profile is offered from its checkout's .corvi/, and shadows a less specific one", async () => {
  const repo = await gitRepo(own, "repo-sub", { branch: "PROJ-repo-sub" });
  const change = changeIn("Implementation", {
    id: "PROJ-repo-sub",
    branch: "PROJ-repo-sub",
    checkouts: checkoutsOf([repo]),
  });
  await put("subagents/mine.subagent.md", mine);
  await mkdir(join(repo, ".corvi", "agents"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "agents", "mine.subagent.md"),
    mine.replace("My reviewer", "Repo reviewer"),
  );
  const named = await runEffect(profileNamed(change, "mine"));
  expect("profile" in named ? named.profile.key : named).toBe(`repository:${basename(repo)}:agents/mine`);
  // A prefix still reaches the shadowed one.
  const pinned = await runEffect(profileNamed(change, "workspace:subagents/mine"));
  expect("profile" in pinned ? pinned.profile.key : pinned).toBe("workspace:subagents/mine");
  await drop("subagents/mine.subagent.md");
});
