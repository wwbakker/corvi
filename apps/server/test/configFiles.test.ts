import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ConfigIndex, ConfigMoved, ConfigReferences } from "@corvi/contracts/config-files";
import type { ConfigFile } from "@corvi/configuration/config";
import { withTypedFiles } from "../src/settings/server/typedFiles.ts";
import { Effect } from "effect";
import { globalConfigRoot } from "../src/capabilities/configFiles.ts";
import { planMove, referencesLeaving } from "../src/config-files/server/references.ts";
import { writeConfigFile } from "../src/config-files/server/write.ts";
import { isolatedEnv } from "@corvi/test-support/isolation";
import {
  captureErrors,
  runEffect,
  startTestServer,
  stopTestServer,
  testTempDir,
  withEnv,
} from "./helpers.ts";

/**
 * The configuration API over a running server: the index of Global's typed files, what names a
 * file a move would take along, and a move that rewrites those names — in other files, in the
 * settings and in a change's own choice — or leaves them, which the index then reports. Also the
 * file API's confinement of Global to its five folders, and a workflow template turned off. The
 * one-time conversion to typed names is tested in process, before.
 */

test("the old folders' files are given their type extensions once; an action by its kind", async () => {
  const dir = await testTempDir("typed-files");
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  await put("actions/run.md", "---\nlabel: Run\nkind: command\n---\nbun run\n");
  await put("actions/brief.md", "---\nlabel: Brief\nkind: prompt\n---\nPlan it.\n");
  await put("actions/unsure.md", "---\nlabel: Unsure\n---\nwhich?\n");
  await put("actions/taken.md", "---\nlabel: Old\nkind: prompt\n---\nold\n");
  await put("actions/taken.prompt.md", "---\nlabel: New\nkind: prompt\n---\nnew\n");
  await put("actions/deeper/left.md", "---\nlabel: Deeper\nkind: prompt\n---\n");
  await put("harnesses/env.md", "---\nlabel: Env\nbasedOnHarnessProfile: pi\n---\n");
  await put("subagents/reviewer.md", "---\nlabel: Reviewer\nharness: pi\n---\nReview.\n");
  await put("workflow-steps/plan.md", "---\nlabel: Plan\nkind: agent\n---\nPlan.\n");
  await put("workflow-templates/feature.yaml", "label: Feature\nsteps: []\n");
  await put("workspaces/client/harnesses/theirs.md", "---\nlabel: Theirs\nbasedOnHarnessProfile: pi\n---\n");

  using errors = captureErrors();
  const before: ConfigFile = {};
  const after = withTypedFiles(before, dir);
  expect(after.typedFilesConverted).toBe(true);
  const names = async (folder: string): Promise<string[]> => (await readdir(join(dir, folder))).sort();
  expect(await names("actions")).toEqual([
    "brief.prompt.md",
    "deeper",
    "run.script.md",
    "taken.md",
    "taken.prompt.md",
    "unsure.md",
  ]);
  // Only the files directly in the folder: a subfolder was never read as one.
  expect(await names("actions/deeper")).toEqual(["left.md"]);
  expect(await names("harnesses")).toEqual(["env.harness.md"]);
  expect(await names("subagents")).toEqual(["reviewer.subagent.md"]);
  expect(await names("workflow-steps")).toEqual(["plan.step.md"]);
  expect(await names("workflow-templates")).toEqual(["feature.workflow.yaml"]);
  expect(await names("workspaces/client/harnesses")).toEqual(["theirs.harness.md"]);
  // A name already taken, and an action of no readable kind, are left and said.
  expect(errors.lines.some((line) => line.includes("taken.md was not renamed"))).toBe(true);
  expect(errors.lines.some((line) => line.includes("unsure.md was not renamed"))).toBe(true);

  // Once: a plain file made afterwards is just a file.
  await put("actions/later.md", "---\nlabel: Later\nkind: prompt\n---\n");
  expect(withTypedFiles(after, dir)).toBe(after);
  expect(await names("actions")).toContain("later.md");
  await rm(dir, { recursive: true, force: true });
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const CHANGE = "PAGE-config-moves";

const at = (path: string): string => join(tmp, path);
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), text);
};
const read = (path: string): Promise<string> => readFile(at(path), "utf8");
const getJson = async <T>(path: string): Promise<T> => {
  const response = await fetch(`${url}${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const send = (method: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const index = (): Promise<ConfigIndex> => getJson<ConfigIndex>("/api/config/index?root=global");
const referencesOf = (from: string, to: string): Promise<ConfigReferences> =>
  getJson<ConfigReferences>(
    `/api/config/references?root=global&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
const move = async (from: string, to: string, rewrite: boolean): Promise<ConfigMoved> => {
  const response = await send("POST", "/api/config/move", { root: { _tag: "global" }, from, to, rewrite });
  expect(response.status).toBe(200);
  return (await response.json()) as ConfigMoved;
};
const settings = async (): Promise<ConfigFile> => JSON.parse(await read("config.json")) as ConfigFile;
const changeRecord = async (): Promise<Record<string, unknown>> => getJson(`/api/changes/${CHANGE}`);

beforeAll(async () => {
  tmp = await testTempDir("config-files-route");
  await put("workflow-steps/check.step.md", "---\nlabel: Check\nkind: agent\n---\nCheck it.\n");
  await put(
    "workflow-templates/flow.workflow.yaml",
    "label: Flow\nsteps:\n  - { id: a, step: check, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  await put(
    "workflow-templates/resting.workflow.yaml",
    "enabled: false\nlabel: Resting\nsteps:\n  - { id: a, label: A, instructions: Do it., position: { x: 0, y: 0 } }\nedges: []\n",
  );
  await put("harnesses/env.harness.md", "---\nlabel: Env\nbasedOnHarnessProfile: pi\n---\n");
  await put("harnesses/kept.harness.md", "---\nlabel: Kept\nbasedOnHarnessProfile: pi\n---\n");
  await put("harnesses/group/inner.harness.md", "---\nlabel: Inner\nbasedOnHarnessProfile: pi\n---\n");
  await put(
    "subagents/worker.subagent.md",
    "---\nlabel: Worker\nharness: pi\nbasedOnHarnessProfile: kept\n---\nWork.\n",
  );
  await put("harnesses/orch.harness.md", "---\nlabel: Orch\nbasedOnHarnessProfile: pi\n---\n");
  await put(
    "subagents/uses.subagent.md",
    "---\nlabel: Uses\nharness: pi\nbasedOnHarnessProfile: orch\n---\nUse it.\n",
  );
  await put(
    "workflow-templates/daily.workflow.yaml",
    "label: Daily\nsteps:\n  - { id: a, label: A, instructions: Do it., position: { x: 0, y: 0 } }\nedges: []\n",
  );
  await writeFile(
    at("config.json"),
    JSON.stringify({
      typedFilesConverted: true,
      harnessProfileDefaults: { user: "global:harnesses/env", subagents: "global:harnesses/group/inner" },
      orchestratorHarnessProfile: "global:harnesses/orch",
      defaultWorkflow: "global:workflow-templates/daily",
    }),
  );
  ({ server, url } = await startTestServer(tmp));
  const created = await send("POST", "/api/changes", {
    id: CHANGE,
    title: "Config moves",
    state: "Ideation",
    // None: the workflow is attached by a test, past the default.
    workflow: "",
  });
  expect(created.status).toBe(201);
  expect(
    (await send("PATCH", `/api/changes/${CHANGE}`, { userHarnessProfile: "global:harnesses/env" })).status,
  ).toBe(200);
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("the index lists Global's typed files by path and key, with what is wrong and what is off", async () => {
  const files = (await index()).files;
  expect(files.find((file) => file.path === "workflow-templates/flow.workflow.yaml")).toMatchObject({
    type: "workflow",
    id: "workflow-templates/flow",
    key: "global:workflow-templates/flow",
    label: "Flow",
  });
  expect(files.find((file) => file.path === "workflow-templates/resting.workflow.yaml")).toMatchObject({
    enabled: false,
    label: "Resting",
  });
  expect(files.find((file) => file.path === "harnesses/group/inner.harness.md")?.key).toBe(
    "global:harnesses/group/inner",
  );
  expect(files.find((file) => file.path === "subagents/worker.subagent.md")?.problems).toBeUndefined();
});

test("Global's files live in its five folders: anything else is refused", async () => {
  const outside = await send("POST", "/api/files/create", {
    root: { _tag: "global" },
    file: "elsewhere/x.prompt.md",
  });
  expect(outside.status).toBe(400);
  const loose = await send("POST", "/api/files/create", {
    root: { _tag: "global" },
    file: "loose.prompt.md",
  });
  expect(loose.status).toBe(400);
  const inside = await send("POST", "/api/files/create", {
    root: { _tag: "global" },
    file: "actions/any/where.prompt.md",
    content: "---\nlabel: Where\n---\nHi.\n",
  });
  expect(inside.status).toBe(200);
});

test("a move rewrites what names the file: another file's reference, a setting, a change's choice", async () => {
  const step = await referencesOf("workflow-steps/check.step.md", "workflow-steps/qa/verify.step.md");
  expect(step.references.map((one) => [one.holder, one.where, one.value])).toEqual([
    ["file", "workflow-templates/flow.workflow.yaml", "check"],
  ]);
  const rewrittenStep = step.references[0]!.rewritten;
  expect(await move("workflow-steps/check.step.md", "workflow-steps/qa/verify.step.md", true)).toMatchObject({
    file: "workflow-steps/qa/verify.step.md",
    rewritten: 1,
  });
  expect(await read("workflow-templates/flow.workflow.yaml")).toContain(`step: ${rewrittenStep}`);
  expect(
    (await index()).files.find((file) => file.id === "workflow-templates/flow")?.problems,
  ).toBeUndefined();

  const env = await referencesOf("harnesses/env.harness.md", "harnesses/renamed.harness.md");
  expect(env.references.map((one) => one.holder).sort()).toEqual(["change", "setting"]);
  expect((await move("harnesses/env.harness.md", "harnesses/renamed.harness.md", true)).rewritten).toBe(2);
  expect((await settings()).harnessProfileDefaults?.user).toBe("global:harnesses/renamed");
  // The running server reads the rewritten setting now, not after a restart.
  const running = await getJson<{ effective: ConfigFile }>("/api/settings");
  expect(running.effective.harnessProfileDefaults?.user).toBe("global:harnesses/renamed");
  expect((await changeRecord())["userHarnessProfile"]).toBe("global:harnesses/renamed");
});

test("a folder move takes every file in it along, and rewrites what names them", async () => {
  expect((await move("harnesses/group", "harnesses/team", true)).rewritten).toBe(1);
  expect(await read("harnesses/team/inner.harness.md")).toContain("label: Inner");
  expect((await settings()).harnessProfileDefaults?.subagents).toBe("global:harnesses/team/inner");
});

test("a move told to leave the references leaves them, and the index says they name nothing", async () => {
  expect((await move("harnesses/kept.harness.md", "harnesses/moved.harness.md", false)).rewritten).toBe(0);
  expect(await read("subagents/worker.subagent.md")).toContain("basedOnHarnessProfile: kept");
  const worker = (await index()).files.find((file) => file.path === "subagents/worker.subagent.md");
  expect(worker?.problems?.join("; ")).toContain("kept");
});

test("a workflow template turned off is not offered, and attaching it by name is refused", async () => {
  const library = await getJson<{ templates: { key: string }[] }>(`/api/changes/${CHANGE}/workflow/library`);
  expect(library.templates.map((one) => one.key)).toContain("global:workflow-templates/flow");
  expect(library.templates.map((one) => one.key)).not.toContain("global:workflow-templates/resting");
  const refused = await send("POST", `/api/changes/${CHANGE}/workflow/attach`, { template: "resting" });
  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain("turned off");
});

test("Global's five folders stay where they are, and a path with a colon is refused", async () => {
  const deletion = await fetch(`${url}/api/files/deletion?root=global&file=subagents`);
  expect(deletion.status).toBe(400);
  const moved = await send("POST", "/api/files/move", {
    root: { _tag: "global" },
    from: "workflow-steps",
    to: "workflow-steps-old",
  });
  expect(moved.status).toBe(400);
  const colon = await send("POST", "/api/files/create", {
    root: { _tag: "global" },
    file: "actions/team:brief.prompt.md",
    content: "---\nlabel: Brief\n---\nHi.\n",
  });
  expect(colon.status).toBe(400);
  expect(await colon.text()).toContain("cannot contain");
  // Inside them, a folder is the user's to move.
  await put("subagents/old/helper.subagent.md", "---\nlabel: Helper\nharness: pi\n---\nHelp.\n");
  const inner = await send("POST", "/api/files/move", {
    root: { _tag: "global" },
    from: "subagents/old",
    to: "subagents/new",
  });
  expect(inner.status).toBe(200);
});

test("a link that leads out of Global is not one of its files", async () => {
  const elsewhere = await testTempDir("config-files-elsewhere");
  await writeFile(join(elsewhere, "outside.prompt.md"), "---\nlabel: Outside\n---\nHi.\n");
  await symlink(join(elsewhere, "outside.prompt.md"), at("actions/outside.prompt.md"));
  await put("actions/real.prompt.md", "---\nlabel: Real\n---\nHi.\n");
  await symlink(at("actions/real.prompt.md"), at("actions/alias.prompt.md"));
  const paths = (await index()).files.map((file) => file.path);
  expect(paths).not.toContain("actions/outside.prompt.md");
  expect(paths).toContain("actions/alias.prompt.md");
  await rm(elsewhere, { recursive: true, force: true });
});

test("the index says each file's own: twins and files of other types sharing a name", async () => {
  await put("actions/twin.prompt.md", "---\nlabel: Twin prompt\n---\nHi.\n");
  await put("actions/twin.script.md", "---\nlabel: Twin script\n---\necho hi\n");
  const files = (await index()).files;
  const prompt = files.find((file) => file.path === "actions/twin.prompt.md");
  const script = files.find((file) => file.path === "actions/twin.script.md");
  expect(prompt).toMatchObject({ label: "Twin prompt" });
  expect(prompt?.problems).toBeUndefined();
  expect(script).toMatchObject({ label: "Twin script" });
  expect(script?.problems?.join("; ")).toContain("rename one");
});

test("a harness profile is found by the reference that names it, as a file's reference reads", async () => {
  const shown = async (reference: string): Promise<Response> =>
    fetch(`${url}/api/changes/${CHANGE}/harness-profiles?views=0&reference=${encodeURIComponent(reference)}`);
  for (const reference of ["inner", "harnesses/team/inner", "global:harnesses/team/inner", "global:inner"]) {
    const response = await shown(reference);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { harnessProfiles: { key: string }[] };
    expect(body.harnessProfiles.map((one) => one.key)).toEqual(["global:harnesses/team/inner"]);
  }
  // A workspace's file at the same path shadows Global's: a name reads it, Global's key the other.
  await put(
    "workspaces/default/harnesses/team/inner.harness.md",
    "---\nlabel: Own inner\nbasedOnHarnessProfile: pi\n---\n",
  );
  const keysOf = async (reference: string): Promise<string[]> =>
    ((await (await shown(reference)).json()) as { harnessProfiles: { key: string }[] }).harnessProfiles.map(
      (one) => one.key,
    );
  expect(await keysOf("inner")).toEqual(["workspace:harnesses/team/inner"]);
  expect(await keysOf("global:harnesses/team/inner")).toEqual(["global:harnesses/team/inner"]);
  await rm(at("workspaces/default/harnesses/team/inner.harness.md"));
  const none = await shown("nope");
  expect(none.status).toBe(400);
  expect(((await none.json()) as { error: string }).error).toBe('no harness profile "nope"');
});

test("a broken base is said once, and a file named like a built-in harness is no reference's", async () => {
  await put("harnesses/lost.harness.md", "---\nlabel: Lost\nbasedOnHarnessProfile: missing\n---\n");
  const lost = (await index()).files.find((file) => file.path === "harnesses/lost.harness.md");
  expect(lost?.problems).toHaveLength(1);
  expect(lost?.problems?.[0]).toContain("missing");
  // `basedOnHarnessProfile: pi` names the built-in, which discovery keeps over a file named pi.
  await put("harnesses/pi.harness.md", "---\nlabel: Mine\nbasedOnHarnessProfile: pi-bare\n---\n");
  const moving = await referencesOf("harnesses/pi.harness.md", "harnesses/mine.harness.md");
  expect(moving.references).toEqual([]);
  await rm(at("harnesses/pi.harness.md"));
});

test("a rename that changes a file's type offers no rewrite: what named it has nothing to name", async () => {
  await put("workflow-steps/swap.step.md", "---\nlabel: Swap\nkind: agent\n---\nSwap.\n");
  await put(
    "workflow-templates/swapper.workflow.yaml",
    "label: Swapper\nsteps:\n  - { id: a, step: swap, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const crossing = await referencesOf("workflow-steps/swap.step.md", "workflow-steps/swap.subagent.md");
  expect(crossing.references).toEqual([]);
});

test("a move rewrites a profile's base, the orchestrator's profile and the default workflow", async () => {
  expect((await move("harnesses/orch.harness.md", "harnesses/conductor.harness.md", true)).rewritten).toBe(2);
  expect(await read("subagents/uses.subagent.md")).toContain("basedOnHarnessProfile: conductor");
  expect((await settings()).orchestratorHarnessProfile).toBe("global:harnesses/conductor");
  expect(
    (
      await move(
        "workflow-templates/daily.workflow.yaml",
        "workflow-templates/team/daily.workflow.yaml",
        true,
      )
    ).rewritten,
  ).toBe(1);
  expect((await settings()).defaultWorkflow).toBe("global:workflow-templates/team/daily");
  const running = await getJson<{ effective: ConfigFile }>("/api/settings");
  expect(running.effective.defaultWorkflow).toBe("global:workflow-templates/team/daily");
});

test("an API path no route has is a 404 a client can read; the app's own paths are the page", async () => {
  for (const method of ["GET", "POST"]) {
    const response = await fetch(`${url}/api/no-such-route`, { method });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toBe("no such route: /api/no-such-route");
  }
  const page = await fetch(`${url}/configuration`);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
});

test("a template's step that names no file is said once, by the reference check", async () => {
  await put(
    "workflow-templates/orphan.workflow.yaml",
    "label: Orphan\nsteps:\n  - { id: a, step: nowhere, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const orphan = (await index()).files.find(
    (file) => file.path === "workflow-templates/orphan.workflow.yaml",
  );
  expect(orphan?.problems).toHaveLength(1);
  expect(orphan?.problems?.[0]).toContain("nowhere");
  await rm(at("workflow-templates/orphan.workflow.yaml"));
});

test("the second twin is said to be one when the first does not parse", async () => {
  await put("actions/deploy.prompt.md", "---\n---\n");
  await put("actions/deploy.script.md", "---\nlabel: Deploy\n---\necho deploy\n");
  const files = (await index()).files;
  const script = files.find((file) => file.path === "actions/deploy.script.md");
  expect(script?.problems?.join("; ")).toContain("rename one");
  await rm(at("actions/deploy.prompt.md"));
  await rm(at("actions/deploy.script.md"));
});

test("a step name two files have is said once on the template, with both paths", async () => {
  const label = (name: string): string => `---\nlabel: ${name}\n---\nDo it.\n`;
  await put("workflow-steps/one/dup.step.md", label("One"));
  await put("workflow-steps/two/dup.step.md", label("Two"));
  await put(
    "workflow-templates/twofold.workflow.yaml",
    "label: Twofold\nsteps:\n  - { id: a, step: dup, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const files = (await index()).files;
  const template = files.find((file) => file.path === "workflow-templates/twofold.workflow.yaml");
  expect(template?.problems).toHaveLength(1);
  expect(template?.problems?.[0]).toContain("workflow-steps/one/dup");
  expect(template?.problems?.[0]).toContain("workflow-steps/two/dup");
  for (const path of ["workflow-steps/one/dup.step.md", "workflow-steps/two/dup.step.md"]) {
    expect(files.find((file) => file.path === path)?.warnings?.join("; ")).toContain("twofold");
  }
  await rm(at("workflow-templates/twofold.workflow.yaml"));
  await rm(at("workflow-steps/one"), { recursive: true });
  await rm(at("workflow-steps/two"), { recursive: true });
});

test("a template that parses but cannot be used is still what a block names", async () => {
  await put(
    "workflow-templates/inner-broken.workflow.yaml",
    "label: Inner\nsteps:\n  - { id: a, step: missing-here, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  await put(
    "workflow-templates/outer-of-broken.workflow.yaml",
    "label: Outer\nsteps:\n  - { id: run, workflow: inner-broken, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const files = (await index()).files;
  const outer = files.find((file) => file.path === "workflow-templates/outer-of-broken.workflow.yaml");
  // Discovery's own reason (the named template cannot be used), not also "no workflow template".
  expect(outer?.problems).toHaveLength(1);
  expect(outer?.problems?.[0]).toContain("cannot be used");
  // A rename finds the block that names it.
  const found = await referencesOf(
    "workflow-templates/inner-broken.workflow.yaml",
    "workflow-templates/inner-fixed.workflow.yaml",
  );
  expect(found.references.map((one) => one.rewritten)).toEqual(["inner-fixed"]);
  await rm(at("workflow-templates/inner-broken.workflow.yaml"));
  await rm(at("workflow-templates/outer-of-broken.workflow.yaml"));
});

test("files leaving a root: every reference that names them, as it reads now", async () => {
  await put("workflow-steps/leaving.step.md", "---\nlabel: Leaving\n---\nGo.\n");
  await put(
    "workflow-templates/stays.workflow.yaml",
    "label: Stays\nsteps:\n  - { id: a, step: leaving, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const leaving = await getJson<ConfigReferences>(
    `/api/config/references?root=global&from=${encodeURIComponent("workflow-steps/leaving.step.md")}`,
  );
  expect(leaving.references.map((one) => [one.where, one.value, one.rewritten])).toEqual([
    ["workflow-templates/stays.workflow.yaml", "leaving", "leaving"],
  ]);
  // A move to the same place rewrites nothing, so it asks nothing.
  expect(
    (await referencesOf("workflow-steps/leaving.step.md", "workflow-steps/leaving.step.md")).references,
  ).toEqual([]);
  await rm(at("workflow-templates/stays.workflow.yaml"));
  await rm(at("workflow-steps/leaving.step.md"));
});

test("a step renamed to a name with a space is still what the rewritten template names", async () => {
  await put("workflow-steps/spaced.step.md", "---\nlabel: Spaced\n---\nDo it.\n");
  await put(
    "workflow-templates/names-spaced.workflow.yaml",
    "label: Names spaced\nsteps:\n  - { id: a, step: spaced, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  const moved = await move("workflow-steps/spaced.step.md", "workflow-steps/Code Review.step.md", true);
  expect(moved.rewritten).toBe(1);
  expect(await read("workflow-templates/names-spaced.workflow.yaml")).toContain("Code Review");
  const template = (await index()).files.find(
    (file) => file.path === "workflow-templates/names-spaced.workflow.yaml",
  );
  expect(template?.problems).toBeUndefined();
  await rm(at("workflow-templates/names-spaced.workflow.yaml"));
  await rm(at("workflow-steps/Code Review.step.md"));
});

test("the configuration root leaving (a checkout's .corvi moved away): every reference to its files", async () => {
  await put("workflow-steps/rooted.step.md", "---\nlabel: Rooted\n---\nGo.\n");
  await put(
    "workflow-templates/names-rooted.workflow.yaml",
    "label: Names rooted\nsteps:\n  - { id: a, step: rooted, position: { x: 0, y: 0 } }\nedges: []\n",
  );
  // In this process, as the test server reads it: its configuration is `tmp`.
  const references = await withEnv(isolatedEnv(tmp), () =>
    runEffect(
      Effect.flatMap(planMove(globalConfigRoot(), "", ""), (plan) =>
        referencesLeaving({ kind: "global" }, plan),
      ),
    ),
  );
  expect(references.map((one) => [one.where, one.value])).toContainEqual([
    "workflow-templates/names-rooted.workflow.yaml",
    "rooted",
  ]);
  await rm(at("workflow-templates/names-rooted.workflow.yaml"));
  await rm(at("workflow-steps/rooted.step.md"));
});

test("save-as does not follow a link out of the folder it writes in", async () => {
  const base = await testTempDir("save-as-link");
  const global = join(base, "global");
  const outside = join(base, "outside");
  await mkdir(join(global, "workflow-templates"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await symlink(outside, join(global, "workflow-templates", "linked"));
  const root = { source: "global" as const, directory: global, only: ["workflow-templates"] };
  const text = "label: Saved\nsteps: []\nedges: []\n";
  await expect(runEffect(writeConfigFile(root, "workflow", "linked/saved", text))).rejects.toThrow(
    /leads out of this folder/,
  );
  expect(await readdir(outside)).toEqual([]);
  // Inside, it writes as before.
  const placed = await runEffect(writeConfigFile(root, "workflow", "team/saved", text));
  expect(placed.relative).toBe("workflow-templates/team/saved.workflow.yaml");
  await rm(base, { recursive: true, force: true });
});

test("a move rewrites a subagent record's harness pin and profile, under the record's lock", async () => {
  await put("harnesses/pinned.harness.md", "---\nlabel: Pinned\nbasedOnHarnessProfile: pi\n---\n");
  await put("subagents/pinned-worker.subagent.md", "---\nlabel: Pinned worker\nharness: pi\n---\nWork.\n");
  const session = join(tmp, "changes", CHANGE, "subagents", "pinned-1", "session.json");
  await mkdir(dirname(session), { recursive: true });
  await writeFile(
    session,
    JSON.stringify({
      id: "pinned-1",
      changeId: CHANGE,
      profile: "global:subagents/pinned-worker",
      label: "Pinned worker",
      harnessProfileKey: "global:harnesses/pinned",
      harnessProfileFrom: "profile",
      harness: "pi",
      createdBy: "orchestrator",
      createdAt: "2026-12-15T00:00:00.000Z",
      log: [],
    }),
  );
  const asked = await referencesOf("harnesses/pinned.harness.md", "harnesses/pinned-moved.harness.md");
  expect(asked.references).toContainEqual(
    expect.objectContaining({ holder: "instance", value: "global:harnesses/pinned" }),
  );
  await move("harnesses/pinned.harness.md", "harnesses/pinned-moved.harness.md", true);
  await move("subagents/pinned-worker.subagent.md", "subagents/pinned-worker-moved.subagent.md", true);
  const record = JSON.parse(await readFile(session, "utf8")) as {
    profile: string;
    harnessProfileKey: string;
  };
  expect(record.harnessProfileKey).toBe("global:harnesses/pinned-moved");
  expect(record.profile).toBe("global:subagents/pinned-worker-moved");
  await rm(dirname(session), { recursive: true, force: true });
  await rm(at("harnesses/pinned-moved.harness.md"));
  await rm(at("subagents/pinned-worker-moved.subagent.md"));
});

test("save-as does not write through a link to nowhere either", async () => {
  const base = await testTempDir("save-as-dangling");
  const global = join(base, "global");
  await mkdir(join(global, "workflow-templates"), { recursive: true });
  await symlink(
    join(base, "outside", "made.workflow.yaml"),
    join(global, "workflow-templates", "dangling.workflow.yaml"),
  );
  await mkdir(join(base, "outside"), { recursive: true });
  await rm(join(base, "outside"), { recursive: true });
  const root = { source: "global" as const, directory: global, only: ["workflow-templates"] };
  await expect(
    runEffect(writeConfigFile(root, "workflow", "dangling", "label: X\nsteps: []\nedges: []\n")),
  ).rejects.toThrow(/leads out of this folder/);
  expect(await readdir(base)).toEqual(["global"]);
  await rm(base, { recursive: true, force: true });
});
