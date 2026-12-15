/** Subagent profiles as files, against the same isolated config the actions tests use: a profile is
 * any `.subagent.md`, in any folder; what the index says of it; what a change is offered; and the
 * copy of the shipped profile the server makes, turned off. */
import { expect, test } from "bun:test";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { Change } from "@corvi/changes/record";
import type { ConfigIndex } from "@corvi/contracts/config-files";
import { globalConfigRoot, workspaceConfigSources } from "../src/capabilities/configFiles.ts";
import { configIndexOf } from "../src/config-files/server/configIndex.ts";
import { configPath } from "../src/workspace/server/index.ts";
import { profileNamed, profilesFor } from "../src/subagents/server/run.ts";
import { copyBuiltins } from "../src/settings/server/builtinCopies.ts";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { checkoutsOf, runEffect, testTempDir, gitRepo } from "./helpers.ts";

const own = await testTempDir("subagents");
process.env.CORVI_CONFIG = join(own, "config.json");
await mkdir(join(own, "subagents"), { recursive: true });
await writeFile(configPath(), "{}");

const mine = "---\nlabel: My reviewer\nharness: pi\neffort: high\n---\nReview {prompt}\n";

const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(own, path)), { recursive: true });
  await writeFile(join(own, path), text);
};
const drop = (path: string): Promise<void> => rm(join(own, path), { recursive: true, force: true });

const changeIn = (state: Change["state"], over: Partial<Change> = {}): Change =>
  ({
    id: "PROJ-subagents",
    branch: "PROJ-subagents",
    checkouts: [],
    state,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as Change;

const globalIndex = (): Promise<ConfigIndex> =>
  runEffect(
    configIndexOf({
      root: globalConfigRoot(),
      sources: workspaceConfigSources({ id: "", name: "" }, [], { workspace: false }),
      reach: { kind: "global" },
      prefix: "",
    }),
  );

const keys = async (change: Change): Promise<readonly string[]> =>
  (await runEffect(profilesFor(change))).profiles.map((profile) => profile.key);

test("a profile is any .subagent.md, in any folder; one that is not a profile is listed with its reasons", async () => {
  await put("subagents/review/mine.subagent.md", mine);
  await put("subagents/broken.subagent.md", "---\nlabel: X\nharness: cursor\n---\nbody");
  const index = await globalIndex();
  expect(index.files.find((file) => file.id === "subagents/review/mine")).toMatchObject({
    type: "subagent",
    label: "My reviewer",
    key: "global:subagents/review/mine",
  });
  expect(index.files.find((file) => file.id === "subagents/broken")?.problems?.join("; ")).toMatch(/harness/);
  expect(await keys(changeIn("Implementation"))).toContain("global:subagents/review/mine");
  // By its bare name, its path or its key alike.
  for (const name of ["mine", "subagents/review/mine", "global:subagents/review/mine"]) {
    const named = await runEffect(profileNamed(changeIn("Implementation"), name));
    expect("profile" in named ? named.profile.key : named, name).toBe("global:subagents/review/mine");
  }
  await drop("subagents/review");
  await drop("subagents/broken.subagent.md");
});

test("a profile that names its phases is offered only in them", async () => {
  await put(
    "subagents/phase-worker.subagent.md",
    "---\nlabel: Phase worker\nharness: pi\nphases: [Verification]\n---\nCheck it.\n",
  );
  expect(await keys(changeIn("Implementation"))).not.toContain("global:subagents/phase-worker");
  expect(await keys(changeIn("Verification"))).toContain("global:subagents/phase-worker");
  await drop("subagents/phase-worker.subagent.md");
});

test("a profile turned off is listed as off and not offered", async () => {
  await put(
    "subagents/resting.subagent.md",
    "---\nlabel: Resting\nharness: pi\nenabled: false\n---\nCheck it.\n",
  );
  expect((await globalIndex()).files.find((file) => file.id === "subagents/resting")).toMatchObject({
    label: "Resting",
    enabled: false,
  });
  expect(await keys(changeIn("Implementation"))).not.toContain("global:subagents/resting");
  await drop("subagents/resting.subagent.md");
});

test("a shipped profile is never offered from where it ships", async () => {
  const change = changeIn("Implementation");
  const keyNamed = async (name: string): Promise<string | undefined> => {
    const named = await runEffect(profileNamed(change, name));
    return "profile" in named ? named.profile.key : undefined;
  };
  expect(await keys(change)).not.toContain("builtin:reviewer");
  expect(await keyNamed("builtin:reviewer")).toBeUndefined();

  // The copy the server makes is turned off: listed, not offered.
  await runEffect(copyBuiltins);
  const copy = join(own, "subagents", "reviewer.subagent.md");
  expect(await readFile(copy, "utf8")).toBe(
    await readFile(join(builtinSubagentProfilesDir(), "reviewer.subagent.md"), "utf8"),
  );
  const config = JSON.parse(await readFile(configPath(), "utf8")) as Record<string, Record<string, unknown>>;
  expect(config["builtinsCopied"]?.["subagents"]).toEqual(["reviewer"]);
  expect(await keys(change)).not.toContain("global:subagents/reviewer");
  // The old key names the copy, so a create that still says `builtin:reviewer` is told it is off.
  expect(await keyNamed("builtin:reviewer")).toBe("global:subagents/reviewer");
  expect(await keyNamed("reviewer")).toBe("global:subagents/reviewer");

  // Switched on, the copy is offered; deleted, it stays deleted and nothing takes its place.
  await writeFile(copy, (await readFile(copy, "utf8")).replace("enabled: false\n", ""));
  expect(await keys(change)).toContain("global:subagents/reviewer");
  await rm(copy);
  await runEffect(copyBuiltins);
  expect(await keys(change)).not.toContain("global:subagents/reviewer");
  expect(await keyNamed("builtin:reviewer")).toBeUndefined();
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
  const global = await runEffect(profileNamed(change, "global:subagents/mine"));
  expect("profile" in global ? global.profile.key : global).toBe("global:subagents/mine");
  await drop("subagents/mine.subagent.md");
});
