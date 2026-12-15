/**
 * A change's workflow against a real isolated server: attached from a template, followed through
 * the CLI as an agent would, edited, and finished by the user where only the user may.
 *
 * The rules themselves (which edge, what a halt does) are `@corvi/change-workflow`'s unit tests;
 * these check that the surfaces agree with them — the CLI is the agent, the client with `by: user`
 * is the page — and that the file on disk is the one thing both read.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { ChangeId } from "@corvi/contracts/changes";
import {
  CONFIG_FILE_EXTENSIONS,
  type ConfigIndex,
  type ConfigIndexEntry,
} from "@corvi/contracts/config-files";
import { ClientError, makeCorviClient, type CorviClient } from "@corvi/client";

import { run, type Io } from "../../../apps/cli-and-mcp/src/main.ts";
import { rememberEnv, startTestServer, stopTestServer, testTempDir } from "../helpers.ts";

const CHANGE_ID = "WF-1";

let tmp = "";
let server: Awaited<ReturnType<typeof startTestServer>>["server"] | undefined;
let baseUrl = "";
let client: CorviClient;
const restoreStateHome = rememberEnv("XDG_STATE_HOME");

const cli = async (...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await run(["--server", baseUrl, "--change", CHANGE_ID, ...argv], io, { env: {} });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

const changeId = ChangeId.make(CHANGE_ID);

/** Where a file of the Configuration view lives: Global keeps each kind in its folder, a
 * workspace anywhere (here at its top). */
type Place = { readonly scope: "global" | "workspace"; readonly workspace?: string };
const FOLDERS = { workflow: "workflow-templates", step: "workflow-steps" } as const;
const pathOf = (type: "workflow" | "step", place: Place, id: string): string =>
  place.scope === "global"
    ? join(tmp, FOLDERS[type], `${id}${CONFIG_FILE_EXTENSIONS[type]}`)
    : join(tmp, "workspaces", place.workspace ?? "default", `${id}${CONFIG_FILE_EXTENSIONS[type]}`);

/** One listed file: where it is, its name, its text, and what the index says of it. */
type Listed = Place & ConfigIndexEntry & { readonly text: string };

/** A place's files of one type, as the Configuration view lists them: name, text and what the
 * index says is wrong. */
const configFiles = async (type: "workflow" | "step"): Promise<{ readonly files: readonly Listed[] }> => {
  const of = async (query: string, place: Place): Promise<Listed[]> => {
    const index = (await (await fetch(`${baseUrl}/api/config/index?${query}`)).json()) as ConfigIndex;
    const dir = place.scope === "global" ? tmp : join(tmp, "workspaces", place.workspace ?? "default");
    return Promise.all(
      index.files
        .filter((file) => file.type === type)
        .map(async (file) => ({
          ...place,
          ...file,
          id: file.id.split("/").at(-1) ?? file.id,
          text: await readFile(join(dir, file.path), "utf8"),
        })),
    );
  };
  return {
    files: [
      ...(await of("root=global", { scope: "global" })),
      ...(await of("root=workspace&workspace=default", { scope: "workspace", workspace: "default" })),
    ],
  };
};
/** Write a file as the Configuration view saves one, and answer the listing after it. */
const writeConfig = async (
  type: "workflow" | "step",
  file: Place & { readonly id: string; readonly text: string },
): Promise<{ readonly files: readonly Listed[] }> => {
  const path = pathOf(type, file, file.id);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, file.text, "utf8");
  return configFiles(type);
};
const removeConfig = (type: "workflow" | "step", file: Place & { readonly id: string }): Promise<void> =>
  rm(pathOf(type, file, file.id), { force: true });

/** The change's phase, as its record on disk says. */
const phase = async (id: string = CHANGE_ID): Promise<string> =>
  (JSON.parse(await readFile(join(tmp, "changes", id, "change.json"), "utf8")) as { state: string }).state;

beforeAll(async () => {
  tmp = await testTempDir("workflow-server");
  process.env.XDG_STATE_HOME = join(tmp, "state");
  const dir = join(tmp, "changes", CHANGE_ID);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "change.json"),
    JSON.stringify({
      id: CHANGE_ID,
      branch: CHANGE_ID,
      title: "Workflow test",
      state: "Implementation",
      createdAt: "2026-01-01T00:00:00.000Z",
      formatVersion: 2,
      checkouts: [],
    }),
    "utf8",
  );
  ({ server, url: baseUrl } = await startTestServer(tmp, { cwd: resolve(".") }));
  client = makeCorviClient({ baseUrl });
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  restoreStateHome();
  await rm(tmp, { recursive: true, force: true });
});

test("a change without a workflow says so, and the library offers the shipped files, copied to global", async () => {
  expect((await client.workflow.read(changeId)).workflow).toBeNull();
  const shown = await cli("workflow", "show");
  expect(shown.code).toBe(0);
  // An agent can be told to follow a workflow before the user has attached one: the answer
  // says what to do then, rather than only that there is none.
  expect(shown.out).toStartWith("This change has no workflow.");
  expect(shown.out).toContain("read it again in a moment");
  // The action that tells an agent to follow the workflow is refused until there is one.
  const follow = await cli("action", "run", "builtin:workflow");
  expect(follow.code).not.toBe(0);
  expect(follow.err).toContain("needs a workflow: attach one on the change's Workflow tab first");
  const library = await cli("workflow", "library");
  expect(library.out).toContain("global:workflow-templates/feature\tFeature");
  expect(library.out).toContain("global:workflow-steps/human-review\tHuman review (user)");
  expect(library.out).not.toContain("builtin:");
  expect((await cli("workflow", "done")).code).not.toBe(0);
});

test("an agent follows the attached workflow through the CLI; the user finishes the user step", async () => {
  const attached = await cli("workflow", "attach", "feature");
  expect(attached.code).toBe(0);
  expect(attached.out).toContain('Workflow "Feature" (from template workflow-templates/feature)');
  expect(attached.out).toContain("> plan:");
  // Arriving at a step that names a phase moves the change there: the plan is Ideation.
  expect(await phase()).toBe("Ideation");
  // The template points to its step files; the change's own file is the whole copy, with its origin.
  const copied = await readFile(join(tmp, "changes", CHANGE_ID, "workflow.yaml"), "utf8");
  expect(copied).toContain("  - id: review\n    step: agent-review\n    label: Agent review\n");
  expect(copied).toContain("fresh eyes");
  expect((await cli("workflow", "attach", "feature")).err).toContain("already has a workflow");
  // With a workflow attached the action gets past that refusal to delivery, which this change
  // refuses on its own: it has no window to paste the prompt into.
  const followed = await cli("action", "run", "builtin:workflow");
  expect(followed.err).not.toContain("needs a workflow");
  expect(followed.err).toContain("no window to run this in");
  // The CLI attaches as the agent; attaching again is a conflict, not a bad request.
  expect((await client.workflow.read(changeId)).workflow?.history[0]?.by).toBe("agent");
  const again = await client.workflow.attach(changeId, "feature", "user").catch((error: unknown) => error);
  expect((again as ClientError).status).toBe(409);

  // The user adds a human review before the end: an agent review's approval now leads there.
  const added = await cli("workflow", "add", "human-review");
  expect(added.code).toBe(0);
  expect(added.out).toContain('nothing leads to "human-review" from the start');
  expect((await cli("workflow", "disconnect", "review", "--outcome", "approved")).code).toBe(0);
  expect((await cli("workflow", "connect", "review", "human-review", "--outcome", "approved")).code).toBe(0);
  expect((await cli("workflow", "connect", "human-review", "--outcome", "approved")).code).toBe(0);
  expect(
    (await cli("workflow", "connect", "human-review", "implement", "--outcome", "changes-requested")).code,
  ).toBe(0);
  expect((await cli("workflow", "halt", "human-review", "on")).code).toBe(0);

  const step = await cli("workflow", "step");
  expect(step.out).toContain(`Read the change's plan (${join(tmp, "changes", CHANGE_ID, "PLAN.md")})`);
  const planned = await cli("workflow", "done");
  // It says first that it worked, then shows the step it is at now.
  expect(planned.out).toStartWith('Finished "Plan" (plan) → now at "Implement" (implement).');
  expect(planned.out).toContain('Current step: "Implement"');
  expect(await phase()).toBe("Implementation");
  // Another step's outcome is refused, and the refusal says where a note goes.
  const misplaced = await cli("workflow", "done", "approved");
  expect(misplaced.code).not.toBe(0);
  expect(misplaced.err).toContain('if "approved" was meant as a note, pass it as --note');
  // Any other text on a step without named outcomes is its note.
  const noted = await cli("workflow", "done", "did it");
  expect(noted.code).toBe(0);
  expect(noted.out).toContain("your text was taken as the note");
  expect(noted.out).toContain('Current step: "Agent review"');
  expect((await client.workflow.read(changeId)).workflow?.history.at(-1)?.note).toBe("did it");
  expect(await phase()).toBe("Verification");
  // A phase set by hand stays until the workflow next arrives somewhere.
  await client.changes.rename(changeId, { state: "Blocked" });
  expect((await cli("workflow", "halt", "review", "on")).code).toBe(0);
  expect((await cli("workflow", "halt", "review", "off")).code).toBe(0);
  expect(await phase()).toBe("Blocked");
  const vague = await cli("workflow", "done");
  expect(vague.code).not.toBe(0);
  expect(vague.err).toContain("needs an outcome: approved, changes-requested");
  // The refusal's body names its reason beside the words.
  const refusal = await client.workflow.operate(changeId, { op: "done" }, "agent").catch((error) => error);
  expect((refusal as ClientError).status).toBe(400);
  expect((refusal as ClientError).body).toEqual({
    error: '"Agent review" needs an outcome: approved, changes-requested',
    reason: "needs-outcome",
  });
  // The outcome as a flag, as the MCP tool names it, as well as positionally.
  const looped = await cli(
    "workflow",
    "done",
    "--outcome",
    "changes-requested",
    "--note",
    "add a test for the halt",
  );
  expect(looped.out).toStartWith(
    'Finished "Agent review" (review) via changes-requested → now at "Implement"',
  );
  expect(looped.out).toContain('Arrived from "Agent review" via changes-requested: add a test for the halt');
  expect(await phase()).toBe("Implementation");
  await cli("workflow", "done");
  const halted = await cli("workflow", "done", "approved");
  expect(halted.out).toStartWith(
    'Finished "Agent review" (review) via approved → halted before "Human review"',
  );
  expect(halted.out).toContain("HALTED");
  expect((await cli("workflow", "show")).out).toContain('Halted before "Human review"');
  // The sidebar's badge sees the same thing.
  expect((await client.workflow.pointers())[CHANGE_ID]).toEqual({
    step: "human-review",
    label: "Human review",
    status: "waiting",
  });

  const proceeded = await cli("workflow", "proceed");
  expect(proceeded.out).toContain("This is a user step: only the user can finish it.");
  const refused = await cli("workflow", "done", "approved");
  expect(refused.err).toContain("is a user step: only the user can finish it");
  const finished = await client.workflow.operate(
    changeId,
    { op: "done", outcome: "approved", note: "ship it" },
    "user",
  );
  expect(finished.workflow?.status).toBe("finished");
  expect(finished.workflow?.history.at(-1)).toMatchObject({
    event: "done",
    step: "human-review",
    by: "user",
  });

  // `change show` mentions the workflow; the file on disk is what was read.
  expect((await cli("change", "show")).out).toContain("workflow: Human review (human-review, finished)");
  const file = await readFile(join(tmp, "changes", CHANGE_ID, "workflow.yaml"), "utf8");
  expect(file).toContain("status: finished");
  expect(file).toContain("note: ship it");
});

test("a whole-file write is refused once the file moved, and accepted against its revision", async () => {
  const read = await client.workflow.read(changeId);
  expect(read.workflow).not.toBeNull();
  await client.workflow.operate(changeId, { op: "jump", step: "plan" }, "user");
  const stale = await client.workflow
    .write(changeId, read.text, read.revision)
    .catch((error: unknown) => error);
  expect(stale).toBeInstanceOf(ClientError);
  expect((stale as ClientError).status).toBe(409);
  const fresh = await client.workflow.read(changeId);
  const relabelled = fresh.text.replace("label: Feature", "label: My feature");
  const written = await client.workflow.write(changeId, relabelled, fresh.revision);
  expect(written.workflow?.label).toBe("My feature");
  // The history survives a rewrite that leaves it out.
  const withoutHistory = written.text.slice(0, written.text.indexOf("history:"));
  const rewritten = await client.workflow.write(changeId, withoutHistory, written.revision);
  expect(rewritten.workflow?.history.length).toBe(written.workflow?.history.length);
  const broken = await client.workflow
    .write(changeId, "start: nowhere\nsteps: [{ id: a }]\n")
    .catch((e: unknown) => e);
  expect((broken as ClientError).status).toBe(400);
});

test("save as a template, list it under setup, then detach only with force", async () => {
  expect((await cli("workflow", "save-as", "mine", "--scope", "global")).out).toBe(
    "saved global:workflow-templates/mine",
  );
  const listed = await cli("setup", "workflow-templates", "list");
  expect(listed.out).toContain("global:workflow-templates/mine\tMy feature");
  expect(listed.out).toContain("global:workflow-templates/feature\tFeature");
  expect(listed.out).not.toContain("builtin:");
  const steps = await cli("setup", "workflow-steps", "list");
  expect(steps.out).toContain("global:workflow-steps/commit-pr-checks\tCommit, PR, checks");

  const refused = await cli("workflow", "detach");
  expect(refused.err).toContain("rerun with --force");
  expect((await cli("workflow", "detach", "--force")).out).toBe("workflow detached");
  expect((await client.workflow.read(changeId)).workflow).toBeNull();
  const reattached = await cli("workflow", "attach", "mine");
  expect(reattached.out).toContain('Workflow "My feature" (from template workflow-templates/mine)');

  // One step saves to the workflow steps catalogue, and the toolbox offers it at once.
  const savedStep = await cli("workflow", "save-as", "my-plan", "--scope", "global", "--step", "plan");
  expect(savedStep.out).toBe("saved global:workflow-steps/my-plan");
  // The saved step now remembers that file as where it came from.
  expect((await client.workflow.read(changeId)).workflow?.steps.find((one) => one.id === "plan")?.step).toBe(
    "my-plan",
  );
  expect(
    (await client.workflow.library(changeId)).steps.find(
      (one) => one.key === "global:workflow-steps/my-plan",
    ),
  ).toMatchObject({
    label: "Plan",
    kind: "agent",
  });
  // Saving over a step file is refused: every template pointing to it would change.
  expect(
    (await cli("workflow", "save-as", "my-plan", "--scope", "global", "--step", "implement")).err,
  ).toContain('a workflow step "my-plan" already exists there');
  // …unless asked for: then the file is replaced.
  expect(
    (await cli("workflow", "save-as", "my-plan", "--scope", "global", "--step", "plan", "--overwrite")).out,
  ).toBe("saved global:workflow-steps/my-plan");
  expect((await cli("workflow", "save-as", "x", "--scope", "global", "--step", "nope")).err).toContain(
    'no step "nope"',
  );

  // The key answered is the file written, whatever wins for this change.
  const saved = await client.workflow.saveAs(changeId, { id: "mine", scope: "global" });
  expect(saved.key).toBe("global:workflow-templates/mine");
  expect(saved.library.templates.some((one) => one.key === "global:workflow-templates/mine")).toBe(true);

  // The library names the workspace a `workspace` save writes to — the default, for a record that
  // names none — so the page can tell which files such a save would replace.
  const { workspace } = await client.workflow.library(changeId);
  expect(workspace).not.toBe("");
  const inWorkspace = await client.workflow.saveAs(changeId, { id: "ours", scope: "workspace" });
  expect(inWorkspace.key).toBe("workspace:ours");
  const files = await configFiles("workflow");
  expect(
    files.files.some(
      (file) => file.scope === "workspace" && file.workspace === workspace && file.id === "ours",
    ),
  ).toBe(true);
  // The tests after this one list the templates: this one goes again.
  await removeConfig("workflow", { scope: "workspace", workspace, id: "ours" });
});

test("save as a template points to the step files a step still matches, and copies an edited one", async () => {
  const read = await client.workflow.read(changeId);
  // The copy remembers its step files: the plan the one it was saved to the catalogue as above.
  expect(read.text).toContain("step: my-plan");
  const edited = read.text.replace("Make the change the plan", "Make the edited change the plan");
  expect(edited).not.toBe(read.text);
  await client.workflow.write(changeId, edited, read.revision);
  await client.workflow.saveAs(changeId, { id: "mixed", scope: "global" });
  const template = (await configFiles("workflow")).files.find(
    (one) => one.scope === "global" && one.id === "mixed",
  );
  expect(template?.problems).toBeUndefined();
  expect(template?.text).toContain("    step: my-plan\n");
  expect(template?.text).toContain("    step: agent-review\n");
  expect(template?.text).not.toContain("step: implement");
  expect(template?.text).toContain("Make the edited change the plan");
  // The plan's instructions are its step file's, not written into the template.
  expect(template?.text).not.toContain("Work out how to make the change");
  await removeConfig("workflow", { scope: "global", id: "mixed" });

  // A step saved to the workspace's catalogue is visible to a template of that workspace, not to
  // a global one: there it is a copy, so the global template does not need a file it cannot see.
  expect(
    (await cli("workflow", "save-as", "ws-review", "--scope", "workspace", "--step", "review")).out,
  ).toBe("saved workspace:ws-review");
  await client.workflow.saveAs(changeId, { id: "in-workspace", scope: "workspace" });
  await client.workflow.saveAs(changeId, { id: "everywhere", scope: "global" });
  const files = (await configFiles("workflow")).files;
  const inWorkspace = files.find((one) => one.scope === "workspace" && one.id === "in-workspace");
  const everywhere = files.find((one) => one.scope === "global" && one.id === "everywhere");
  expect(inWorkspace?.text).toContain("    step: ws-review\n");
  expect(everywhere?.text).not.toContain("ws-review");
  expect(everywhere?.text).toContain("fresh eyes");
  await removeConfig("workflow", {
    scope: "workspace",
    workspace: "default",
    id: "in-workspace",
  });
  await removeConfig("workflow", { scope: "global", id: "everywhere" });
  await removeConfig("step", { scope: "workspace", workspace: "default", id: "ws-review" });
});

test("a workflow step turned off leaves the library and cannot be added, until it is turned on", async () => {
  const off = "---\nlabel: Old review\nkind: agent\nenabled: false\n---\nLook.\n";
  const written = await writeConfig("step", { scope: "global", id: "old-review", text: off });
  // The page still lists it, marked off, so it can be turned on again.
  expect(written.files.find((one) => one.id === "old-review")).toMatchObject({
    label: "Old review",
    enabled: false,
  });
  expect(
    (await client.workflow.library(changeId)).steps.some((one) => one.id === "workflow-steps/old-review"),
  ).toBe(false);
  expect((await cli("workflow", "library")).out).not.toContain("old-review");
  const refused = await cli("workflow", "add", "old-review");
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("is turned off");

  await writeConfig("step", {
    scope: "global",
    id: "old-review",
    text: off.replace("enabled: false\n", ""),
  });
  expect(
    (await client.workflow.library(changeId)).steps.some((one) => one.id === "workflow-steps/old-review"),
  ).toBe(true);
  await removeConfig("step", { scope: "global", id: "old-review" });
});

test("a workflow template is listed with its warnings, before a change copies it", async () => {
  // An agent step written out in full with no instructions, beside a reference that has them.
  const text = [
    "label: Hollow",
    "steps:",
    "  - { id: plan, step: plan }",
    "  - { id: ship, label: Ship }",
    "edges:",
    "  - { from: plan, to: ship }",
    "",
  ].join("\n");
  await writeConfig("workflow", { scope: "global", id: "hollow", text });
  const listed = await cli("setup", "workflow-templates", "list");
  expect(listed.out).toContain(
    'global:workflow-templates/hollow\tHollow\twarnings: "ship" is an agent step with no instructions',
  );
  // The shipped template points to step files that say what to do: nothing to warn about.
  expect(listed.out.split("\n")).toContain("global:workflow-templates/feature\tFeature");
  // The page reads the same listing.
  const files = (await configFiles("workflow")).files;
  expect(files.find((one) => one.scope === "global" && one.id === "hollow")?.warnings).toEqual([
    '"ship" is an agent step with no instructions',
  ]);
  expect(files.find((one) => one.scope === "global" && one.id === "feature")?.warnings).toBeUndefined();
  await removeConfig("workflow", { scope: "global", id: "hollow" });
});

test("a change created with a workflow starts on it; an unknown template is reported, not fatal", async () => {
  const created = await fetch(`${baseUrl}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "WF-NEW", state: "Ideation", workflow: "feature" }),
  });
  expect(created.status).toBe(201);
  expect((await client.workflow.read(ChangeId.make("WF-NEW"))).workflow?.current).toBe("plan");
  const unknown = await fetch(`${baseUrl}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "WF-NONE", state: "Ideation", workflow: "nope" }),
  });
  expect(unknown.status).toBe(201);
  const body = (await unknown.json()) as {
    provision: { integration: string; ok: boolean; error?: string }[];
  };
  expect(body.provision).toContainEqual({
    integration: "workflow",
    ok: false,
    error: 'no workflow template "nope": workflow-templates/feature, workflow-templates/mine',
  });
  expect((await client.workflow.read(ChangeId.make("WF-NONE"))).workflow).toBeNull();

  // A template that points to a step file nobody has is written (its structure is fine), not
  // offered, and attaching it by name says why.
  await writeConfig("workflow", {
    scope: "global",
    id: "dangling",
    text: "label: Dangling\nsteps: [{ id: a, step: gone }]\n",
  });
  const dangling = await fetch(`${baseUrl}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "WF-DANGLING", state: "Ideation", workflow: "dangling" }),
  });
  expect(((await dangling.json()) as { provision: unknown[] }).provision).toContainEqual({
    integration: "workflow",
    ok: false,
    error: 'workflow template "dangling" cannot be used: steps[0].step: no workflow step "gone"',
  });
  await removeConfig("workflow", { scope: "global", id: "dangling" });
});

test("turned off, the workflow keeps its place, drops its badge, and tells the agent not to follow it", async () => {
  const before = await client.workflow.read(changeId);
  expect(before.workflow).toMatchObject({ current: "plan", status: "running", active: true });
  expect((await cli("workflow", "off")).out).toBe("workflow off");
  expect((await client.workflow.pointers())[CHANGE_ID]).toBeUndefined();
  expect((await cli("workflow", "show")).out).toStartWith("THIS WORKFLOW IS OFF");
  expect((await cli("workflow", "step")).out).not.toContain("Instructions:");
  expect((await cli("change", "show")).out).toContain("workflow: off (at Plan)");
  const refused = await cli("workflow", "done");
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("the workflow is off: turn it on first");
  const off = await client.workflow.read(changeId);
  expect(off.workflow?.history).toEqual(before.workflow?.history);
  expect(off.text).toContain("active: false");

  const on = await cli("workflow", "on");
  expect(on.out).toContain('Current step: "Plan"');
  expect((await client.workflow.pointers())[CHANGE_ID]).toMatchObject({ step: "plan", status: "running" });
});

test("change create takes the workflow to start on, or none", async () => {
  const withOne = await cli(
    "change",
    "create",
    "WF-CLI",
    "--title",
    "With a workflow",
    "--workflow",
    "feature",
  );
  expect(withOne.code).toBe(0);
  expect((await client.workflow.read(ChangeId.make("WF-CLI"))).workflow?.template).toBe(
    "workflow-templates/feature",
  );
  const none = await cli("change", "create", "WF-BARE", "--title", "By hand", "--workflow", "");
  expect(none.code).toBe(0);
  expect((await client.workflow.read(ChangeId.make("WF-BARE"))).workflow).toBeNull();
  const unknown = await cli("change", "create", "WF-ODD", "--title", "Odd", "--workflow", "nope");
  expect(unknown.code).toBe(0);
  expect(unknown.out).toContain('workflow not attached: no workflow template "nope"');
});

test("a step's phase follows the work: not before a halt is continued, and not when the change is made", async () => {
  // Created in a phase of your choosing, the change keeps it, whatever the start step names.
  const template = [
    "label: Review first",
    "start: look",
    "steps:",
    "  - { id: look, label: Look, phase: Verification }",
    "  - { id: plan, label: Plan, phase: Ideation }",
    "  - { id: implement, label: Implement, phase: Implementation }",
    "  - { id: review, label: Review, phase: Verification }",
    "edges:",
    "  - { from: look, to: plan }",
    "  - { from: plan, to: implement }",
    "  - { from: implement, to: review }",
    "  - { from: review, outcome: approved }",
    "  - { from: review, to: implement, outcome: changes-requested }",
    "",
  ].join("\n");
  await writeConfig("workflow", { scope: "global", id: "review-first", text: template });
  const created = await fetch(`${baseUrl}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "WF-PHASE", state: "Ideation", workflow: "review-first" }),
  });
  expect(created.status).toBe(201);
  const id = ChangeId.make("WF-PHASE");
  expect((await client.workflow.read(id)).workflow?.current).toBe("look");
  expect(await phase("WF-PHASE")).toBe("Ideation");

  // A jump begins the step it lands on: Implementation needs no checkout to be moved to.
  await client.workflow.operate(id, { op: "jump", step: "review" }, "user");
  expect(await phase("WF-PHASE")).toBe("Verification");

  // A jump begins the step it lands on.
  await client.workflow.operate(id, { op: "jump", step: "plan" }, "user");
  expect(await phase("WF-PHASE")).toBe("Ideation");

  // Arriving at a step halted before is not beginning it: the phase waits for the continue.
  await client.workflow.operate(id, { op: "halt", step: "implement", on: true }, "user");
  const halted = await client.workflow.operate(id, { op: "done" }, "agent");
  expect(halted.workflow?.status).toBe("waiting");
  expect(await phase("WF-PHASE")).toBe("Ideation");
  await client.workflow.operate(id, { op: "proceed" }, "user");
  expect(await phase("WF-PHASE")).toBe("Implementation");

  // Finishing the last step ends the workflow where it was: no phase of its own.
  await client.workflow.operate(id, { op: "jump", step: "review" }, "user");
  expect(await phase("WF-PHASE")).toBe("Verification");
  await client.changes.rename(id, { state: "Blocked" });
  const finished = await client.workflow.operate(id, { op: "done", outcome: "approved" }, "agent");
  expect(finished.workflow?.status).toBe("finished");
  expect(await phase("WF-PHASE")).toBe("Blocked");
});

test("a template with another one inside gives a change its steps, and is saved with the block again", async () => {
  const write = (id: string, text: string): Promise<unknown> =>
    writeConfig("workflow", { scope: "global", id, text });
  const inner = (said: string): string =>
    `label: Build\ninstructions: Commit between steps.\nsteps: [{ id: make, instructions: "${said}" }, { id: check, instructions: Check it. }]\nedges: [{ from: make, to: check }, { from: check, to: make, outcome: again }, { from: check, outcome: good }]\n`;
  await write("build", inner("Make it."));
  await write(
    "build-and-ship",
    "label: Build and ship\nsteps: [{ id: build, workflow: build }, { id: ship, instructions: Ship it., position: { x: 0, y: 160 } }]\nedges: [{ from: build, to: ship }]\n",
  );
  const on = async (id: string, ...argv: string[]): Promise<string> => {
    const answer = await cli("--change", id, ...argv);
    expect(answer.err).toBe("");
    return answer.out;
  };
  const create = (id: string): Promise<string> =>
    on(CHANGE_ID, "change", "create", id, "--title", id, "--workflow", "build-and-ship");

  await create("WF-BLOCK");
  expect(await on("WF-BLOCK", "workflow", "show")).toContain("> build.make:");
  expect(await on("WF-BLOCK", "workflow", "step")).toContain(
    'Instructions for every step of "Build":\n  Commit between steps.',
  );
  await on("WF-BLOCK", "workflow", "done");
  expect(await on("WF-BLOCK", "workflow", "done", "good")).toContain('now at "ship"');

  // Editing the inner template reaches the changes made afterwards, through the outer one.
  await write("build", inner("Make it well."));
  await create("WF-BLOCK-2");
  expect(await on("WF-BLOCK-2", "workflow", "step")).toContain("Make it well.");
  expect((await client.workflow.read(ChangeId.make("WF-BLOCK"))).text).not.toContain("Make it well.");

  const saved = async (change: string, id: string): Promise<string> => {
    await client.workflow.saveAs(ChangeId.make(change), { id, scope: "global" });
    const files = (await configFiles("workflow")).files;
    const file = files.find((one) => one.scope === "global" && one.id === id);
    expect(file?.problems).toBeUndefined();
    return file?.text ?? "";
  };
  // Still what its template says: a pointer to it. No longer, or it would contain itself: its steps.
  expect(await saved("WF-BLOCK-2", "again")).toContain("  - id: build\n    workflow: build\n");
  expect(await saved("WF-BLOCK", "older")).toContain("  - id: build.make\n    block: build\n");
  expect(await saved("WF-BLOCK-2", "build")).toContain("  - id: build.make\n    block: build\n");
  // The same through a template in between: "wrapped" contains "build-and-ship".
  await write("build", inner("Make it."));
  await write("wrapped", "label: Wrapped\nsteps: [{ id: all, workflow: build-and-ship }]\n");
  await write("outermost", "label: Outermost\nsteps: [{ id: w, workflow: wrapped }]\n");
  await on(CHANGE_ID, "change", "create", "WF-BLOCK-3", "--title", "Three", "--workflow", "outermost");
  expect(await saved("WF-BLOCK-3", "unrelated")).toContain("  - id: w\n    workflow: wrapped\n");
  const within = await saved("WF-BLOCK-3", "build-and-ship");
  // Only the innermost block, which does not lead back to it, is still a pointer.
  expect(within).toContain("steps:\n  - id: w.all.build\n    workflow: build\n");
  expect(within).toContain("  - id: w.all.ship\n    block: w.all\n    label: ship\n");
  // Still usable, and so is the template around it.
  expect((await client.workflow.library(changeId)).templates.map((one) => one.id)).toEqual(
    expect.arrayContaining([
      "workflow-templates/build-and-ship",
      "workflow-templates/wrapped",
      "workflow-templates/outermost",
    ]),
  );
  for (const id of ["build", "build-and-ship", "again", "older", "wrapped", "outermost", "unrelated"])
    await removeConfig("workflow", { scope: "global", id });
});

test("save as a template under a bare name that finds a nested one replaces it only when told to", async () => {
  expect((await cli("workflow", "save-as", "team/deploy-nested", "--scope", "global")).out).toBe(
    "saved global:workflow-templates/team/deploy-nested",
  );
  // The same id again replaces it, as ever.
  expect((await cli("workflow", "save-as", "team/deploy-nested", "--scope", "global")).out).toBe(
    "saved global:workflow-templates/team/deploy-nested",
  );
  const refused = await cli("workflow", "save-as", "deploy-nested", "--scope", "global");
  expect(refused.err).toContain("names the workflow template workflow-templates/team/deploy-nested");
  expect((await cli("workflow", "save-as", "deploy-nested", "--scope", "global", "--overwrite")).out).toBe(
    "saved global:workflow-templates/team/deploy-nested",
  );
});
