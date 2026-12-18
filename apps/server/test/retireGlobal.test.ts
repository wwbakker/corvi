/**
 * The one-time retirement of Global for configuration files, in process against a config of its
 * own: the user's Global files copied into every local workspace (one that has its own keeps it),
 * the untouched copies of shipped files dropped for the built-ins, every stored reference — a
 * setting at either layer, a change's choice, a subagent record — naming what it named before, the
 * folders gone with what is left of them kept aside, and a second start changing nothing.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { resolveReference } from "@corvi/markdown/scoped";
import { RETIRED_GLOBAL_DIR, retireGlobalFiles } from "../src/config-files/server/retireGlobal.ts";
import { archiveDir, changeDir } from "../src/change/server/index.ts";
import { discoverFor } from "../src/change-workflow/server/workflow.ts";
import { harnessProfileDiscoveryFor } from "../src/harnesses/server/selection.ts";
import { configPath, reloadConfigSync } from "../src/workspace/server/index.ts";
import { captureErrors, rememberEnv, runEffect, testTempDir } from "./helpers.ts";

const restoreEnv = rememberEnv("CORVI_CONFIG");
const own = await testTempDir("retire-global");
process.env.CORVI_CONFIG = join(own, "config.json");

afterAll(async () => {
  restoreEnv();
  reloadConfigSync();
  await rm(own, { recursive: true, force: true });
});

const at = (path: string): string => join(own, path);
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), text);
};
const read = (path: string): Promise<string> => readFile(at(path), "utf8");
const there = (path: string): Promise<boolean> =>
  readFile(at(path)).then(
    () => true,
    () => false,
  );

/** The brief as Corvi once shipped it: a text whose copy in Global was never edited. */
const OLDER_BRIEF = [
  "---",
  "label: Send PLAN.md instructions",
  "kind: prompt",
  "target: agent",
  "start: pi",
  "submit: false",
  "phases: [Ideation]",
  "---",
  'You are helping me refine an idea before any work starts. The idea is "{title}" ({id}); its plan is {plan}. Read the plan and the code, then help me sharpen the plan. While the change is in Ideation, {plan} is the only file you should write — do not modify any repository. Ask questions, propose options, and update the plan when we agree.',
  "",
].join("\n");

const shippedPlan = await readFile(join(builtinWorkflowStepsDir(), "plan.step.md"), "utf8");
const editedPlan = shippedPlan.replace("label: Plan", "label: Our plan");
const TEAM_ENV = "---\nlabel: Team environment\nbasedOnHarnessProfile: pi-bare\n---\n";
const CLIENT_ENV = "---\nlabel: Client environment\nbasedOnHarnessProfile: pi\n---\n";
const GLOBAL_ONLY =
  "label: Ours\nsteps:\n  - { id: a, step: plan }\n  - { id: b, step: implement }\nedges:\n  - { from: a, to: b }\n";

/** A change record on disk, as `listChanges` reads it. */
const change = (id: string, workspace: string, choices: Partial<Change>): Change =>
  ({
    id,
    branch: id,
    workspace,
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
    formatVersion: 2,
    ...choices,
  }) as Change;
/** Where a change is: a finished one in its workspace's archive. */
const dirOf = (record: Change): string =>
  record.state === "Completed" ? archiveDir(record) : changeDir(record);
const writeChange = async (record: Change): Promise<void> => {
  await mkdir(dirOf(record), { recursive: true });
  await writeFile(join(dirOf(record), "change.json"), JSON.stringify(record));
};
const recordOf = async (record: Change): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(join(dirOf(record), "change.json"), "utf8")) as Record<string, unknown>;
const sessionPath = (record: Change): string => join(dirOf(record), "subagents", "worker-1", "session.json");
const writeSession = async (
  record: Change,
  pins: { profile: string; harnessProfileKey: string },
): Promise<void> => {
  await mkdir(dirname(sessionPath(record)), { recursive: true });
  await writeFile(
    sessionPath(record),
    JSON.stringify({
      id: "worker-1",
      changeId: record.id,
      ...pins,
      label: "Reviewer",
      harnessProfileFrom: "profile",
      harness: "pi",
      createdBy: "orchestrator",
      createdAt: "2026-01-01T00:00:00.000Z",
      log: [],
    }),
  );
};
const sessionOf = async (record: Change): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(sessionPath(record), "utf8")) as Record<string, unknown>;

// Both of a change's choices rewritten: one write of its record, not two that conflict.
const ours = change("RETIRE-OURS", "default", {
  userHarnessProfile: "global:harnesses/team-env",
  subagentHarnessProfile: "global:harnesses/team-env",
});
// A name Global answered names its copy as well, so it stays as written.
const theirs = change("RETIRE-CLIENT", "client", { subagentHarnessProfile: "team-env" });
// A finished change, archived: reopened, it must still find what it named.
const done = change("RETIRE-DONE", "default", {
  state: "Completed",
  completedAt: "2026-01-02T00:00:00.000Z",
  userHarnessProfile: "global:harnesses/team-env",
});

/** Everything under a folder, by path, with its text: what a second start must leave alone. */
const snapshot = async (): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(join(dir, entry.name), path);
      else if (!path.endsWith(".bak")) out[path] = await readFile(join(dir, entry.name), "utf8");
    }
  };
  await walk(own, "");
  for (const record of [ours, theirs, done]) {
    out[record.id] = JSON.stringify(await recordOf(record));
  }
  out["session"] = await readFile(sessionPath(ours), "utf8");
  out["done session"] = await readFile(sessionPath(done), "utf8");
  return out;
};

test("Global's files move into each workspace, the shipped copies give way, and every reference reads as before", async () => {
  // Global: an edited step, an untouched one, the brief at a text it once shipped as, the shipped
  // template and reviewer untouched, a profile and a template of the user's, and a file of no type.
  await put("workflow-steps/plan.step.md", editedPlan);
  await put(
    "workflow-steps/implement.step.md",
    await readFile(join(builtinWorkflowStepsDir(), "implement.step.md"), "utf8"),
  );
  await put("actions/brief.prompt.md", OLDER_BRIEF);
  await put("actions/notes.txt", "kept aside\n");
  await put(
    "workflow-templates/feature.workflow.yaml",
    await readFile(join(builtinWorkflowTemplatesDir(), "feature.workflow.yaml"), "utf8"),
  );
  await put("workflow-templates/global-only.workflow.yaml", GLOBAL_ONLY);
  await put(
    "subagents/reviewer.subagent.md",
    // The reviewer as it was copied into Global: the shipped one has changed since, and Global's
    // list of untouched texts is frozen.
    await readFile(new URL("./fixtures/global-reviewer.subagent.md", import.meta.url), "utf8"),
  );
  await put("harnesses/team-env.harness.md", TEAM_ENV);
  // The client workspace has a profile of that path of its own: it shadowed Global's. And its own
  // turned-off feature at the shipped template's place, which hid the shipped one.
  await put("workspaces/client/harnesses/team-env.harness.md", CLIENT_ENV);
  await put("workspaces/client/workflow-templates/feature.workflow.yaml", `enabled: false\n${GLOBAL_ONLY}`);
  await writeFile(
    configPath(),
    JSON.stringify({
      typedFilesConverted: true,
      builtinsCopied: { actions: ["brief", "workflow"], subagents: ["reviewer"] },
      harnessProfileDefaults: { subagents: "global:harnesses/team-env" },
      orchestratorHarnessProfile: "builtin:pi",
      defaultWorkflow: "global:workflow-templates/global-only",
      workspaces: [
        {
          id: "default",
          name: "Default workspace",
          settings: { harnessProfileDefaults: { user: "global:harnesses/team-env" } },
        },
        {
          id: "client",
          name: "Client",
          settings: { defaultWorkflow: "builtin:feature", ideationPrompt: "client briefing {id}" },
        },
      ],
    }),
  );
  reloadConfigSync();
  for (const record of [ours, theirs, done]) await writeChange(record);
  const pins = { profile: "builtin:reviewer", harnessProfileKey: "global:harnesses/team-env" };
  await writeSession(ours, pins);
  await writeSession(done, pins);

  using errors = captureErrors();
  await runEffect(retireGlobalFiles);
  reloadConfigSync();

  // Global's folders are gone; what was the user's is kept aside, unread; the untouched copies
  // went with nothing to keep.
  const top = await readdir(own);
  for (const folder of ["actions", "harnesses", "subagents", "workflow-steps", "workflow-templates"])
    expect(top).not.toContain(folder);
  expect(await read(`${RETIRED_GLOBAL_DIR}/actions/notes.txt`)).toBe("kept aside\n");
  expect(await read(`${RETIRED_GLOBAL_DIR}/workflow-steps/plan.step.md`)).toBe(editedPlan);
  for (const dropped of [
    "workflow-steps/implement.step.md",
    "actions/brief.prompt.md",
    "workflow-templates/feature.workflow.yaml",
    "subagents/reviewer.subagent.md",
  ])
    expect(await there(`${RETIRED_GLOBAL_DIR}/${dropped}`)).toBe(false);

  // The user's files are in each workspace at the same path, an edited shipped one at the built-in's
  // name, which it shadows; the client's own profile is its own.
  for (const workspace of ["default", "client"]) {
    expect(await read(`workspaces/${workspace}/plan.step.md`)).toBe(editedPlan);
    expect(await there(`workspaces/${workspace}/workflow-steps/plan.step.md`)).toBe(false);
    expect(await read(`workspaces/${workspace}/workflow-templates/global-only.workflow.yaml`)).toBe(
      GLOBAL_ONLY,
    );
    expect(await there(`workspaces/${workspace}/workflow-steps/implement.step.md`)).toBe(false);
    expect(await there(`workspaces/${workspace}/subagents/reviewer.subagent.md`)).toBe(false);
  }
  expect(await read("workspaces/default/harnesses/team-env.harness.md")).toBe(TEAM_ENV);
  expect(await read("workspaces/client/harnesses/team-env.harness.md")).toBe(CLIENT_ENV);
  expect(errors.lines.some((line) => line.includes("workspace client has its own harnesses/team-env"))).toBe(
    true,
  );
  // The client's legacy prompt is its brief now; its own file at the shipped template's place went
  // to the built-in's name.
  expect(await read("workspaces/client/brief.prompt.md")).toContain("client briefing {id}");
  expect(await there("workspaces/default/brief.prompt.md")).toBe(false);
  expect(await there("workspaces/client/workflow-templates/feature.workflow.yaml")).toBe(false);
  expect(await read("workspaces/client/feature.workflow.yaml")).toStartWith("enabled: false");

  // The settings: Global's keys name the copies, a kept built-in key stays, and the record is set.
  const config = JSON.parse(await readFile(configPath(), "utf8")) as Record<string, unknown> & {
    workspaces: { id: string; settings?: Record<string, unknown> }[];
  };
  expect(config["globalFilesRetired"]).toBe(true);
  expect(config["builtinsCopied"]).toBeUndefined();
  expect(config["harnessProfileDefaults"]).toEqual({ subagents: "workspace:harnesses/team-env" });
  expect(config["defaultWorkflow"]).toBe("workspace:workflow-templates/global-only");
  expect(config["orchestratorHarnessProfile"]).toBe("builtin:pi");
  expect(config.workspaces[0]?.settings).toEqual({
    harnessProfileDefaults: { user: "workspace:harnesses/team-env" },
  });
  expect(config.workspaces[1]?.settings).toEqual({ defaultWorkflow: "builtin:feature" });

  // A change's choices and its subagent's record: a key rewritten, a name that still names the
  // same file left, a built-in key for an untouched copy left.
  expect(await recordOf(ours)).toMatchObject({
    userHarnessProfile: "workspace:harnesses/team-env",
    subagentHarnessProfile: "workspace:harnesses/team-env",
  });
  expect((await recordOf(theirs))["subagentHarnessProfile"]).toBe("team-env");
  expect((await recordOf(done))["userHarnessProfile"]).toBe("workspace:harnesses/team-env");
  for (const record of [ours, done]) {
    expect(await sessionOf(record)).toMatchObject({
      profile: "builtin:reviewer",
      harnessProfileKey: "workspace:harnesses/team-env",
    });
  }

  // And they read as before: each name finds the file it found in Global, or the built-in its
  // untouched copy was.
  const harnesses = await runEffect(harnessProfileDiscoveryFor(ours));
  const harnessOf = (reference: string): string | undefined => {
    const match = resolveReference(
      harnesses.all.map((profile) => ({ file: profile, key: profile.key })),
      reference,
    );
    return match.kind === "one" ? match.entry.key : undefined;
  };
  expect(harnessOf("team-env")).toBe("workspace:harnesses/team-env");
  const clientHarnesses = await runEffect(harnessProfileDiscoveryFor(theirs));
  expect(
    clientHarnesses.profiles.find((profile) => profile.key === "workspace:harnesses/team-env")?.harnessProfile
      .label,
  ).toBe("Client environment");
  const workflows = await runEffect(discoverFor(ours));
  const template = workflows.templates.find((one) => one.key === "workspace:workflow-templates/global-only");
  expect(template?.definition.steps.map((step) => step.label)).toEqual(["Our plan", "Implement"]);
  // One plan, the edited one: it shadows the built-in, as Global's copy did.
  expect(workflows.steps.filter((step) => step.id === "plan").map((step) => step.key)).toEqual([
    "workspace:plan",
  ]);
  // The client's turned-off feature still hides the shipped one.
  const clientFeature = (await runEffect(discoverFor(theirs))).templates.filter(
    (one) => one.id === "feature",
  );
  expect(clientFeature.map((one) => [one.key, one.enabled])).toEqual([["workspace:feature", false]]);

  // Once: a second start changes nothing, and a Global folder made afterwards is just a folder.
  const before = await snapshot();
  await runEffect(retireGlobalFiles);
  expect(await snapshot()).toEqual(before);
  await put("harnesses/later.harness.md", "---\nlabel: Later\n---\n");
  await runEffect(retireGlobalFiles);
  expect(await there("harnesses/later.harness.md")).toBe(true);
  expect(await there("workspaces/default/harnesses/later.harness.md")).toBe(false);
  const later = await runEffect(harnessProfileDiscoveryFor(ours));
  expect(later.all.filter((profile) => profile.key.includes("later"))).toEqual([]);
});

test("a config file that does not read is left as it is, and nothing moves", async () => {
  await rm(own, { recursive: true, force: true });
  await put("harnesses/kept.harness.md", TEAM_ENV);
  await writeFile(configPath(), '{ "workspaces": [ oops');
  using errors = captureErrors();
  await runEffect(Effect.asVoid(retireGlobalFiles));
  expect(await readFile(configPath(), "utf8")).toBe('{ "workspaces": [ oops');
  expect(await read("harnesses/kept.harness.md")).toBe(TEAM_ENV);
  expect(errors.lines.some((line) => line.includes("the configuration files were not converted"))).toBe(true);
});
