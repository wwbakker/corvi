/** A change's workflow: the steps its agent follows, kept as `workflow.yaml` in the change's folder. */
import { expect, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { poll, until, waitFor } from "@corvi/test-support/wait";
import { agentIn, agentStandIn, agentWindows } from "../src/agents.ts";
import { repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-workflow", {
  config: {
    workspaces: [{ id: "alpha", name: "Alpha" }],
    harnessProfileDefaults: { user: "harness:claude" },
  },
  before: (root) => agentStandIn(root, "claude"),
});
const { api } = corvi;

/** The steps the tests walk: a plan, the work, and a review that can send it back. */
const REVIEWED = `# Kept by hand.
label: Reviewed
start: plan
steps:
  - { id: plan, label: Plan, instructions: "Write {plan} for {id}." }
  - { id: build, label: Build }
  - { id: review, label: Review, kind: user }
edges:
  - { from: plan, to: build }
  - { from: build, to: review }
  - { from: review, to: build, outcome: changes-requested }
  - { from: review, outcome: approved }
`;

const change = async (id: string, more: object = {}): Promise<string> => {
  const made = await api.post("/api/changes", { id, ...more });
  expect(made.status).toBe(201);
  return `/api/changes/${id}`;
};
/** A change whose workflow file was written by hand. */
const following = async (id: string, text = REVIEWED): Promise<string> => {
  const path = await change(id);
  await corvi.write(`changes/${id}/workflow.yaml`, text);
  return path;
};
const operate = (path: string, operation: object, by = "user"): ReturnType<typeof api.post> =>
  api.post(`${path}/workflow/operations`, { operation, by });
/** An operation that must succeed, and the workflow after it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const moved = async (path: string, operation: object, by = "user"): Promise<any> => {
  const done = await operate(path, operation, by);
  expect([done.status, done.status === 200 ? "" : done.text]).toEqual([200, ""]);
  return done.body.workflow;
};
/** When the work on it began. */
const started = async (path: string): Promise<string | undefined> => (await api.get(path)).body.startedAt;
const file = async (id: string): Promise<any> =>
  // eslint-disable-line @typescript-eslint/no-explicit-any
  Bun.YAML.parse(await corvi.file("changes", id, "workflow.yaml"));

test("a change without a workflow says so, and a template gives it one", async () => {
  const path = await change("WF-1");
  expect((await api.get(`${path}/workflow`)).body).toMatchObject({ workflow: null, text: "" });
  expect((await operate(path, { op: "done" })).status).toBe(400);
  expect((await api.get(`${path}/workflow/guide?part=overview`)).body.workflow).toBeNull();
  expect((await api.post(`${path}/workflow/attach`, { template: "nothing" })).status).toBe(400);

  const stream = await corvi.events();
  const before = stream.received.length;
  const attached = await api.post(`${path}/workflow/attach`, { template: "feature" });
  expect(attached.status).toBe(200);
  expect(attached.body.workflow).toMatchObject({
    label: "Feature",
    current: "plan",
    status: "running",
    active: true,
    history: [{ event: "start", step: "plan", by: "user" }],
  });
  await stream.next(({ event }) => event === "changes", before);
  // The change has a copy of its own, with the text of every step in it.
  const own = await file("WF-1");
  expect(own.steps.map(({ id }: { id: string }) => id)).toEqual([
    "plan",
    "start-ticket",
    "implement",
    "review",
    "blocked",
  ]);
  for (const step of own.steps)
    if (step.action === undefined) expect(step.instructions.length).toBeGreaterThan(20);
  expect(own).toMatchObject({ current: "plan", status: "running" });
  expect(attached.body.text).toBe(await corvi.file("changes", "WF-1", "workflow.yaml"));
  expect((await api.post(`${path}/workflow/attach`, { template: "feature" })).status).toBe(409);
});

test("a file written by hand is followed from its start", async () => {
  const path = await following("WF-2");
  const read = (await api.get(`${path}/workflow`)).body;
  expect(read.workflow).toMatchObject({ current: "plan", status: "running", active: true, history: [] });
  expect(read.text).toBe(REVIEWED);

  const built = await moved(path, { op: "done", note: "planned" }, "agent");
  expect(built).toMatchObject({
    current: "build",
    history: [{ event: "done", step: "plan", to: "build", note: "planned", by: "agent" }],
  });
  // No step of it starts the ticket.
  expect(await started(path)).toBeUndefined();
  await moved(path, { op: "done" }, "agent");
  // Back for another round, then to the end.
  await moved(path, { op: "done", outcome: "changes-requested", note: "a test" });
  await moved(path, { op: "done" }, "agent");
  const finished = await moved(path, { op: "done", outcome: "approved" });
  expect(finished).toMatchObject({ current: "review", status: "finished" });
  const kept = await file("WF-2");
  expect(kept.status).toBe("finished");
  expect(kept.history.map(({ step, to, outcome }: Record<string, string>) => [step, to, outcome])).toEqual([
    ["plan", "build", undefined],
    ["build", "review", undefined],
    ["review", "build", "changes-requested"],
    ["build", "review", undefined],
    ["review", undefined, "approved"],
  ]);
});

test("a step that cannot be finished this way is refused, with a reason an agent can act on", async () => {
  const path = await following("WF-3");
  const refused = async (operation: object, by = "agent"): Promise<string> => {
    const before = await corvi.file("changes", "WF-3", "workflow.yaml");
    const answer = await operate(path, operation, by);
    expect(answer.status).toBe(400);
    expect(typeof answer.body.error).toBe("string");
    expect(await corvi.file("changes", "WF-3", "workflow.yaml")).toBe(before);
    return answer.body.reason;
  };
  expect(await refused({ op: "done", outcome: "all good" })).toBe("no-outcomes");
  expect(await refused({ op: "done", outcome: "approved" })).toBe("unknown-outcome");
  expect(await refused({ op: "proceed" })).toBe("not-halted");
  expect(await refused({ op: "jump", step: "nowhere" })).toBe("unknown-step");
  await moved(path, { op: "jump", step: "review" });
  expect(await refused({ op: "done", outcome: "approved" })).toBe("user-step");
  expect(await refused({ op: "done" }, "user")).toBe("needs-outcome");
  expect(await refused({ op: "done", outcome: "maybe" }, "user")).toBe("unknown-outcome");
  await moved(path, { op: "done", outcome: "approved" });
  expect(await refused({ op: "done", outcome: "approved" }, "user")).toBe("finished");
  expect((await operate(path, { op: "dance" })).status).toBe(400);
  expect((await operate(path, { op: "jump", step: "plan" }, "somebody")).status).toBe(400);
});

test("work that is blocked goes to that step from anywhere, and back to where it was", async () => {
  const path = await change("WF-3B");
  expect((await api.post(`${path}/workflow/attach`, { template: "feature" })).status).toBe(200);
  const at = async (): Promise<unknown> => (await api.get("/api/workflow-pointers")).body["WF-3B"];
  expect(await at()).toMatchObject({ step: "plan", color: "teal" });
  await moved(path, { op: "jump", step: "implement" });
  expect(await at()).toMatchObject({ step: "implement", color: "blue" });
  await moved(path, { op: "jump", step: "blocked", note: "no access to the registry" }, "agent");
  expect(await at()).toMatchObject({ step: "blocked", label: "Blocked", color: "red", yours: true });
  const back = await moved(path, { op: "done", note: "you have it now" });
  expect(back).toMatchObject({ current: "implement", status: "running" });
  const { history } = await file("WF-3B");
  expect(history.at(-2)).toMatchObject({ event: "jump", step: "blocked", note: "no access to the registry" });
  expect(history.at(-1)).toMatchObject({
    event: "done",
    step: "blocked",
    to: "implement",
    note: "you have it now",
  });
});

test("a halt stops the work before its step until the user says to go on", async () => {
  const path = await following("WF-4");
  await moved(path, { op: "halt", step: "build", on: true });
  expect(await moved(path, { op: "done" }, "agent")).toMatchObject({ current: "build", status: "waiting" });
  // The step has not begun, and the work with it.
  expect(await started(path)).toBeUndefined();
  expect((await operate(path, { op: "done" }, "agent")).body.reason).toBe("halted");
  expect((await api.get(`${path}/workflow/guide?part=step`)).body.text).toContain("HALTED");
  expect((await api.get("/api/workflow-pointers")).body["WF-4"]).toEqual({
    step: "build",
    label: "Build",
    status: "waiting",
    yours: false,
  });
  expect(await moved(path, { op: "proceed" })).toMatchObject({ current: "build", status: "running" });
  const kinds = async (): Promise<string[]> =>
    (await api.get("/api/event-log?change=WF-4")).body.events
      .map((event: { kind: string }) => event.kind)
      .filter((kind: string) => kind.startsWith("workflow."));
  await waitFor("the log", async () => (await kinds()).includes("workflow.halted"));
  expect((await kinds()).filter((kind) => kind === "workflow.halted")).toHaveLength(1);
});

test("a workflow turned off keeps its place, and is nobody's to follow meanwhile", async () => {
  const path = await following("WF-5");
  await moved(path, { op: "done" });
  expect(await moved(path, { op: "active", on: false })).toMatchObject({ active: false, current: "build" });
  expect((await file("WF-5")).active).toBe(false);
  expect((await operate(path, { op: "done" }, "agent")).body.reason).toBe("off");
  expect((await api.get("/api/workflow-pointers")).body).not.toHaveProperty("WF-5");
  expect((await api.get(`${path}/workflow/guide?part=step`)).body.text).toContain("OFF");
  expect(await moved(path, { op: "active", on: true })).toMatchObject({ active: true, current: "build" });
  expect(await file("WF-5")).not.toHaveProperty("active");
  expect((await api.get("/api/workflow-pointers")).body["WF-5"].step).toBe("build");
});

test("the steps are changed one at a time", async () => {
  const path = await following("WF-6");
  const between = await moved(path, { op: "add", template: "commit-pr-checks", after: "build" });
  expect(between.edges).toContainEqual({ from: "build", to: "commit-pr-checks" });
  expect(between.edges).toContainEqual({ from: "commit-pr-checks", to: "review" });
  await moved(path, { op: "remove", step: "commit-pr-checks" });
  const added = await moved(path, { op: "add", template: "human-review" });
  expect(added.steps.map(({ id }: { id: string }) => id)).toContain("human-review");
  await moved(path, { op: "connect", from: "human-review", to: "plan", outcome: "changes-requested" });
  await moved(path, { op: "instructions", step: "build", text: "Build it well." });
  await moved(path, { op: "instructions", text: "Be brief." });
  const changed = await file("WF-6");
  expect(changed.instructions.trim()).toBe("Be brief.");
  const build = changed.steps.find(({ id }: { id: string }) => id === "build");
  expect(build.instructions.trim()).toBe("Build it well.");
  expect(changed.edges).toContainEqual({ from: "human-review", to: "plan", outcome: "changes-requested" });
  await moved(path, { op: "disconnect", from: "human-review", to: "plan", outcome: "changes-requested" });
  const without = await moved(path, { op: "remove", step: "human-review" });
  expect(without.steps).toHaveLength(3);
  expect(JSON.stringify(without.edges)).not.toContain("human-review");
  // Changing them is not working through them.
  expect(await started(path)).toBeUndefined();
  // The step the work is at cannot be taken away under it.
  expect((await operate(path, { op: "remove", step: "plan" })).body.reason).toBe("invalid");
});

test("the whole text is written against the version it was read from, and keeps where the work is", async () => {
  const path = await following("WF-7");
  await moved(path, { op: "done", note: "planned" }, "agent");
  const { text, revision } = (await api.get(`${path}/workflow`)).body;
  const write = (body: object): ReturnType<typeof api.put> => api.put(`${path}/workflow`, body);
  const renamed = text.replace("label: Reviewed", "label: Renamed");
  const first = await write({ text: renamed, revision });
  expect(first.status).toBe(200);
  expect(first.body.revision).not.toBe(revision);
  expect((await write({ text, revision })).status).toBe(409);
  expect((await write({ text: "label: [", revision: first.body.revision })).status).toBe(400);
  // What was done is not the text's to say.
  const rewritten = await write({ text: REVIEWED });
  expect(rewritten.body.workflow).toMatchObject({
    label: "Reviewed",
    current: "build",
    history: [{ step: "plan", note: "planned" }],
  });
  const gone = REVIEWED.replaceAll("build", "make");
  const lost = await write({ text: gone });
  expect([lost.status, lost.body.reason]).toEqual([400, "invalid"]);
  // A step that was only renamed takes the place of the old one.
  expect((await write({ text: `${gone}current: make\n` })).body.workflow.current).toBe("make");
});

test("a file that does not read is shown with what is wrong, and left alone", async () => {
  const text = "label: Broken\nstart: nowhere\nsteps:\n  - { id: plan, label: Plan }\nedges: []\n";
  const path = await following("WF-8", text);
  const { workflow, problems, revision, text: shown } = (await api.get(`${path}/workflow`)).body;
  expect(workflow).toBeNull();
  expect(problems.length).toBeGreaterThan(0);
  expect(shown).toBe(text);
  expect((await operate(path, { op: "done" })).status).toBe(400);
  expect(await corvi.file("changes", "WF-8", "workflow.yaml")).toBe(text);
  // The page's editor can put it right.
  const fixed = await api.put(`${path}/workflow`, { text: REVIEWED, revision });
  expect(fixed.body.workflow.current).toBe("plan");
});

test("an agent reads the whole once and its step as it gets there, with the change's names filled in", async () => {
  const path = await following("WF-9");
  const guide = async (part: string): Promise<string> =>
    (await api.get(`${path}/workflow/guide?part=${part}`)).body.text;
  for (const label of ["Plan", "Build", "Review"]) expect(await guide("overview")).toContain(label);
  expect(await guide("step")).toContain(
    `Write ${join(corvi.root(), "changes", "WF-9", "PLAN.md")} for WF-9.`,
  );
  await moved(path, { op: "jump", step: "review" });
  await moved(path, { op: "done", outcome: "changes-requested", note: "Add a test." });
  expect(await guide("step")).toContain("Add a test.");
  expect((await api.get(`${path}/workflow/guide?part=all`)).status).toBe(400);
});

test("a step says which repositories get no pull request, whatever its instructions say", async () => {
  const path = await following("WF-NOPR");
  const step = async (): Promise<string> => (await api.get(`${path}/workflow/guide?part=step`)).body.text;
  expect(await step()).not.toContain("pull request");
  const own = await repository(corvi.root(), "own");
  const checkouts = [{ path: own, location: "new", branch: { kind: "change" } }];
  expect((await api.post(`${path}/repos`, { checkouts })).status).toBe(200);
  expect(await step()).toContain("when the change is completed: own into main.");
  expect(await step()).toContain("open a pull request for it");
});

test("a workflow is saved as a template for others, and one step as a step", async () => {
  const path = await following("WF-10");
  await moved(path, { op: "done" });
  const saved = await api.post(`${path}/workflow/save-as`, { id: "mine", scope: "workspace" });
  expect([saved.status, saved.body.key]).toEqual([200, "workspace:mine"]);
  const library = async (): Promise<{ templates: { key: string }[]; steps: { key: string }[] }> =>
    (await api.get(`${path}/workflow/library`)).body;
  const keys = (entries: readonly { key: string }[]): string[] => entries.map(({ key }) => key);
  expect(keys((await library()).templates)).toEqual(
    expect.arrayContaining(["workspace:feature", "workspace:mine"]),
  );
  // The template is a start for others: how far this change is stays out of it.
  const other = await change("WF-11", { workflow: "mine" });
  expect((await api.get(`${other}/workflow`)).body.workflow).toMatchObject({
    label: "Reviewed",
    current: "plan",
  });

  const step = { id: "my-plan", step: "plan", scope: "workspace" };
  expect((await api.post(`${path}/workflow/save-as`, step)).body.key).toBe("workspace:my-plan");
  expect(keys((await library()).steps)).toEqual(
    expect.arrayContaining(["workspace:human-review", "workspace:my-plan"]),
  );
  // The step says from now on which file it is from.
  expect((await file("WF-10")).steps[0].step).toBe("my-plan");
  // Others may point to that file, so it is replaced only on request.
  expect((await api.post(`${path}/workflow/save-as`, step)).status).toBe(409);
  expect((await api.post(`${path}/workflow/save-as`, { ...step, overwrite: true })).status).toBe(200);
  expect((await api.post(`${path}/workflow/save-as`, { ...step, id: "other", step: "nowhere" })).status).toBe(
    400,
  );
  // Nor is it known what a folder has that cannot be read.
  const closed = join(corvi.root(), "workspaces", "alpha", "closed");
  await mkdir(closed);
  await chmod(closed, 0);
  try {
    const refused = await api.post(`${path}/workflow/save-as`, { ...step, id: "unseen" });
    expect([refused.status, refused.body.error]).toEqual([
      500,
      expect.stringContaining("closed could not be read"),
    ]);
  } finally {
    await chmod(closed, 0o755);
  }
});

test("a step remembers its file by a name that finds no other, and a template points there", async () => {
  const text = (label: string): string => `---\nlabel: ${label}\n---\n${label} it.\n`;
  await corvi.write("workspaces/alpha/weigh.step.md", text("Weigh"));
  await corvi.write("workspaces/alpha/deep/weigh.step.md", text("Weigh deeper"));
  const path = await following("WF-40");
  // The window adds a step by the name that it is given here.
  const { steps } = (await api.get(`${path}/workflow/library`)).body;
  expect(steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "workspace:weigh", id: "weigh", name: "workspace:weigh" }),
      expect.objectContaining({ key: "workspace:deep/weigh", id: "deep/weigh", name: "deep/weigh" }),
    ]),
  );
  await moved(path, { op: "add", template: "workspace:weigh" });
  await moved(path, { op: "add", template: "deep/weigh" });
  const names = [
    { id: "weigh", step: "workspace:weigh" },
    { id: "weigh-2", step: "deep/weigh" },
  ];
  expect((await file("WF-40")).steps.slice(3)).toMatchObject(names);
  const saved = await api.post(`${path}/workflow/save-as`, { id: "weighed", scope: "workspace" });
  expect(saved.status).toBe(200);
  const template = Bun.YAML.parse(await corvi.file("workspaces/alpha/weighed.workflow.yaml")) as {
    steps: object[];
  };
  expect(template.steps.slice(3)).toMatchObject(names);
});

test("a step that is saved as a file is not taken for the file of that name in a checkout", async () => {
  const source = await repository(corvi.root(), "brewery");
  await corvi.write("repositories/brewery/.corvi/brew.step.md", "---\nlabel: Brew\n---\nBrew it there.\n");
  const path = await change("WF-41", {
    checkouts: [{ path: source, location: "original", branch: { kind: "current" } }],
  });
  await corvi.write("changes/WF-41/workflow.yaml", REVIEWED);
  const step = { id: "brew", step: "build", scope: "workspace" };
  expect((await api.post(`${path}/workflow/save-as`, step)).body.key).toBe("workspace:brew");
  expect((await file("WF-41")).steps[1].step).toBe("workspace:brew");
});

test("a workflow taken off leaves the change with none", async () => {
  const path = await following("WF-12");
  const gone = await api.delete(`${path}/workflow`);
  expect([gone.status, gone.body.workflow]).toEqual([200, null]);
  expect((await api.get(`${path}/workflow`)).body.workflow).toBeNull();
  expect((await api.get("/api/workflow-pointers")).body).not.toHaveProperty("WF-12");
  expect((await api.post(`${path}/workflow/attach`, { template: "feature" })).status).toBe(200);
});

test("a change made with a workflow starts on it, with the work when its first step does that, and an unknown one is told", async () => {
  await corvi.write(
    "workspaces/alpha/late.workflow.yaml",
    `label: Late
steps:
  - { id: ticket, label: Start the ticket, action: start-ticket }
  - { id: build, label: Build }
edges:
  - { from: ticket, to: build }
`,
  );
  const began = await api.post("/api/changes", { id: "WF-13", workflow: "late" });
  expect(began.body.change.startedAt).toBeString();
  const { workflow } = (await api.get("/api/changes/WF-13/workflow")).body;
  expect(workflow).toMatchObject({ current: "build", status: "running" });
  expect(workflow.history).toMatchObject([
    { event: "start", step: "ticket", by: "user" },
    { event: "run", step: "ticket", by: "corvi" },
    { event: "done", step: "ticket", to: "build", outcome: "ok", by: "corvi" },
  ]);
  const made = await api.post("/api/changes", { id: "WF-14", workflow: "nothing" });
  expect(made.status).toBe(201);
  expect(made.body.provision).toContainEqual(
    expect.objectContaining({ integration: "workflow", ok: false, error: expect.any(String) }),
  );
});

test("a finished change's workflow is read, not moved", async () => {
  const path = await following("WF-15");
  expect((await api.post(`${path}/cancel`, {})).status).toBe(200);
  expect((await api.get(`${path}/workflow`)).body.workflow.label).toBe("Reviewed");
  expect((await operate(path, { op: "done" })).status).toBe(409);
  expect((await api.get("/api/workflow-pointers")).body).not.toHaveProperty("WF-15");
});

test("an agent waits for the scripts that set the change up, unless it is told to go or to stay away", async () => {
  await corvi.write(
    "workspaces/alpha/install.script.md",
    "---\nlabel: Install\ntarget: new\nonCreate: true\n---\nwhile [ ! -e go ]; do sleep 0.05; done\n",
  );
  const source = await repository(corvi.root(), "setup");
  const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
  const make = (id: string): Promise<string> =>
    change(id, { checkouts, workflow: "feature", startAgent: true });
  const waits = async (path: string): Promise<unknown> => (await api.get(`${path}/workflow`)).body.agentWaits;
  const agents = (id: string): Promise<readonly string[]> =>
    agentWindows(corvi.root(), `CORVI_CHANGE_ID=${id}`);

  const waiting = await make("WF-20");
  expect(await waits(waiting)).toBe(true);
  expect((await api.get(`${waiting}/workflow/guide?part=step`)).body.text).toContain(
    '"Install" is running in window',
  );
  expect(await agents("WF-20")).toEqual([]);
  await writeFile(join(corvi.root(), "changes", "WF-20", "go"), "");
  await waitFor("the agent", async () => (await agents("WF-20")).length === 1);
  const agent = await agentIn(corvi.root(), api, (await agents("WF-20"))[0] ?? "");
  expect(agent.arguments).toContain("workflow");
  expect(await waits(waiting)).toBeUndefined();

  const now = await make("WF-21");
  expect((await api.post(`${now}/workflow/agent`, { waiting: "start" })).status).toBe(200);
  await waitFor("the agent", async () => (await agents("WF-21")).length === 1);

  const never = await make("WF-22");
  const dropped = await api.post(`${never}/workflow/agent`, { waiting: "drop" });
  expect([dropped.status, dropped.body.agentWaits]).toEqual([200, undefined]);
  await until(() => waits(never), undefined);
  expect(await agents("WF-22")).toEqual([]);
  // One that waits does not begin once the change is made inactive, which ends the script that it waits for.
  const resting = await make("WF-24");
  expect(await waits(resting)).toBe(true);
  expect((await api.post(`${resting}/deactivate`, {})).status).toBe(200);
  expect(await waits(resting)).toBeUndefined();
  expect(await agents("WF-24")).toEqual([]);
  // With none waiting there is nothing to do, and that is no failure.
  expect((await api.post(`${never}/workflow/agent`, { waiting: "drop" })).status).toBe(200);
  expect((await api.post(`${never}/workflow/agent`, { waiting: "maybe" })).status).toBe(400);
}, 60_000);

test("a step says that setting up failed until the script it names has ended well", async () => {
  await corvi.write(
    "workspaces/alpha/install.script.md",
    "---\nlabel: Install\ntarget: new\nonCreate: true\n---\ntest -e fixed\n",
  );
  const source = await repository(corvi.root(), "setup-again");
  const path = await change("WF-23", {
    checkouts: [{ path: source, location: "new", branch: { kind: "change" } }],
    workflow: "feature",
  });
  const step = async (): Promise<string> => (await api.get(`${path}/workflow/guide?part=step`)).body.text;
  await waitFor("the failure", async () => (await step()).includes("did not succeed"));
  const key = /"Install" \((.+)\) failed with exit code 1/.exec(await step())?.[1];
  await writeFile(join(corvi.root(), "changes", "WF-23", "fixed"), "");
  // What was put right by hand is not known to Corvi.
  expect(await step()).toContain("did not succeed");
  expect((await api.post(`${path}/scripts`, { key })).status).toBe(200);
  await waitFor("the run that ends well", async () => !(await step()).includes('"Install"'));
  expect(await step()).not.toContain("new worktrees");
}, 60_000);

/** As somebody writes it who knows what each step is for. */
const REMARKED = `# Ours, for the shop.
label: Reviewed
start: plan
steps:
  # Never skip this one.
  - { id: plan, label: Plan, instructions: "Write {plan} for {id}." } # short

  - id: build
    label: Build   # the work itself
    instructions: |
      Build it.

      - and test it
  # Somebody else looks.
  - id: review
    label: Review
edges:
  - { from: plan, to: build }
  - { from: build, to: review } # always
`;

test("what was written by hand stays when the workflow moves on or is edited", async () => {
  const path = await following("WF-30", REMARKED);
  const text = (): Promise<string> => corvi.file("changes", "WF-30", "workflow.yaml");
  await moved(path, { op: "done" });
  const after = await text();
  expect(after.startsWith(REMARKED)).toBe(true);
  expect(await file("WF-30")).toMatchObject({ current: "build" });

  await moved(path, { op: "halt", step: "review", on: true });
  expect(await text()).toBe(after.replace("    label: Review\n", "    label: Review\n    halt: true\n"));
  await moved(path, { op: "halt", step: "review", on: false });
  expect(await text()).toBe(after);

  await moved(path, { op: "remove", step: "review" });
  const less = await text();
  expect(less).toContain("  # Never skip this one.\n  - { id: plan, label: Plan,");
  expect(less).toContain("label: Build   # the work itself\n");
  expect(less).not.toContain("Somebody else looks");
  expect((await file("WF-30")).steps.map(({ id }: { id: string }) => id)).toEqual(["plan", "build"]);

  await moved(path, { op: "add", template: "human-review" });
  expect((await text()).startsWith(less.slice(0, less.indexOf("edges:")))).toBe(true);
  expect((await file("WF-30")).steps).toHaveLength(3);

  // The first one goes: where the others stand is written now, as it no longer follows from their number.
  await moved(path, { op: "remove", step: "plan" });
  const last = await text();
  expect(last).toContain("label: Build   # the work itself\n");
  expect(last).not.toContain("Never skip");
  expect((await file("WF-30")).steps[0]).toMatchObject({ id: "build", position: { x: 0, y: 140 } });

  // One that is written as a whole keeps its own remarks.
  const { revision } = (await api.get(`${path}/workflow`)).body;
  const given = (await text()).replace("# Ours, for the shop.", "# Ours, for all shops.");
  expect((await api.put(`${path}/workflow`, { text: given, revision })).status).toBe(200);
  expect(await text()).toBe(given);
});

test("an agent does not start without the workflow prompt, and the answer names the file to copy in", async () => {
  const prompt = join(corvi.root(), "workspaces/alpha/workflow.prompt.md");
  await rm(prompt);
  const made = async (id: string): Promise<{ integration: string; ok: boolean; lacks?: string }> => {
    const body = { id, workflow: "feature", startAgent: true };
    const { provision } = (await api.post("/api/changes", body)).body;
    return provision.find((one: { integration: string }) => one.integration === "agent");
  };
  expect(await made("WF-LACKS")).toMatchObject({ ok: false, lacks: "workflow.prompt.md" });
  const root = { _tag: "workspace", workspace: "alpha" };
  const copied = await api.post("/api/config/builtins", { root, file: "workflow.prompt.md" });
  expect(copied.body).toEqual({ copied: ["workflow.prompt.md"] });
  expect(await made("WF-HAS")).toMatchObject({ ok: true });
});

test("a project can have a workflow of its own to start with, before that of its workspace", async () => {
  const { path } = (await api.post("/api/projects", { title: "Shop" })).body;
  await writeFile(join(path, "ours.workflow.yaml"), REVIEWED.replace("label: Reviewed", "label: Ours"));
  const record = join(path, "PROJECT.md");
  const text = await Bun.file(record).text();
  await writeFile(record, text.replace("title: Shop", "title: Shop\ndefaultWorkflow: project:ours"));
  const wizard = async (query: string): Promise<{ defaultWorkflow: string; keys: string[] }> => {
    const { defaultWorkflow, workflows } = (await api.get(`/api/wizard?workspace=alpha${query}`)).body;
    return { defaultWorkflow, keys: workflows.map(({ key }: { key: string }) => key) };
  };
  const own = await wizard("&project=shop");
  expect(own.defaultWorkflow).toBe("project:ours");
  expect(own.keys).toContain("project:ours");
  const other = await wizard("");
  expect(other.defaultWorkflow).not.toBe("project:ours");
  expect(other.keys).not.toContain("project:ours");
  expect((await api.get("/api/wizard?workspace=alpha&project=nowhere")).status).toBe(400);

  const made = await change("WF-OURS", { project: "shop", workflow: "project:ours" });
  expect((await api.get(`${made}/workflow`)).body.workflow.label).toBe("Ours");
  // The same when nobody chooses, as a change that an agent makes.
  const unchosen = await api.post("/api/changes", {
    id: "WF-USUAL",
    title: "Usual",
    workspace: "alpha",
    project: "shop",
  });
  expect(unchosen.status).toBe(201);
  expect((await api.get("/api/changes/WF-USUAL/workflow")).body.workflow.label).toBe("Ours");
});

/** Work, a script that Corvi runs, and what comes after it. `more` is a way out of the script. */
const checked = (more = ""): string => `label: Checked
start: work
steps:
  - { id: work, label: Work }
  - { id: checks, label: Checks, script: checks }
  - { id: after, label: After }
edges:
  - { from: work, to: checks }
  - { from: checks, to: after, outcome: ok }
${more}`;
/** It counts its runs, and then ends as the test says: by the exit code in `end`. */
const COUNTED = `---
label: Checks
target: new
notify: "false"
---
echo run >> runs
while [ ! -e end ]; do sleep 0.05; done
code=$(cat end); rm end; exit $code
`;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const flowOf = async (path: string): Promise<any> => (await api.get(`${path}/workflow`)).body.workflow;
const standing = async (path: string): Promise<string> => {
  const { current, status } = await flowOf(path);
  return `${current} ${status}`;
};
const endWith = (id: string, code: number): Promise<void> =>
  writeFile(join(corvi.root(), "changes", id, "end"), String(code));
const runs = async (id: string): Promise<number> =>
  (await corvi.file("changes", id, "runs")).trim().split("\n").length;
/** The window that the script of its step runs in. */
const running = async (path: string): Promise<string> => {
  const read = async (): Promise<string | undefined> => (await api.get(`${path}/workflow`)).body.runWindow;
  const window = await poll(read, (it) => it !== undefined);
  expect(window).toBeString();
  return window ?? "";
};

test("Corvi runs the script of a step, and the workflow goes on by how it ended", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-1", checked("  - { from: checks, to: work, outcome: failed }\n"));
  await moved(path, { op: "done" }, "agent");
  expect(await standing(path)).toBe("checks running");
  const window = await running(path);
  const guide = (await api.get(`${path}/workflow/guide?part=step`)).body.text;
  expect(guide).toContain(`it runs the script checks in window ${window}`);
  const refused = await operate(path, { op: "done" }, "agent");
  expect([refused.status, refused.body.reason]).toEqual([400, "corvi-step"]);
  expect((await api.get(`${path}/workflow/await?wait=0`)).body.status).toBe("timeout");
  // Who waits gets the step that it comes to.
  const waiting = api.get(`${path}/workflow/await?wait=30`);
  await endWith("RUN-1", 3);
  const back = (await waiting).body;
  expect(back).toMatchObject({ status: "ready", workflow: { current: "work", status: "running" } });
  expect(back.text).toContain('Arrived from "Checks" via failed: it ended with exit code 3');

  await moved(path, { op: "done" }, "agent");
  await running(path);
  await endWith("RUN-1", 0);
  await until(() => standing(path), "after running");
  expect(await runs("RUN-1")).toBe(2);
}, 60_000);

test("a script that fails without a way out for that waits for the user, who can have it run again", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-2", checked());
  await moved(path, { op: "done" }, "agent");
  await running(path);
  await endWith("RUN-2", 1);
  await until(() => standing(path), "checks waiting");
  expect((await flowOf(path)).history.at(-1)).toMatchObject({ event: "failed", step: "checks", by: "corvi" });
  expect((await api.get("/api/workflow-pointers")).body["RUN-2"]).toMatchObject({ status: "waiting" });
  await moved(path, { op: "proceed" });
  // Closing its window stops it, and that is no end that is good.
  const window = await running(path);
  await until(() => runs("RUN-2"), 2);
  const closed = await api.post(`${path}/terminal/windows`, { action: "close", window });
  expect(closed.status).toBe(200);
  await until(() => standing(path), "checks waiting");
  // The user can do the step instead.
  await moved(path, { op: "jump", step: "after" });
  expect(await standing(path)).toBe("after running");
  expect(await runs("RUN-2")).toBe(2);
}, 60_000);

test("what a script printed can be read after it failed, until the step runs again", async () => {
  // Without any field its window goes when it ends.
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED.replace('notify: "false"\n', ""));
  const path = await following("RUN-14", checked());
  const windows = async (): Promise<string[]> =>
    (await api.get(`${path}/terminal/windows`)).body.map(({ id }: { id: string }) => id);
  const before = await windows();
  const added = async (): Promise<string[]> => (await windows()).filter((id) => !before.includes(id));
  await moved(path, { op: "done" }, "agent");
  const window = await running(path);
  await endWith("RUN-14", 3);
  await until(() => standing(path), "checks waiting");
  expect((await api.get(`${path}/workflow`)).body.runWindow).toBe(window);
  expect(await added()).toEqual([window]);

  await moved(path, { op: "proceed" });
  await until(() => runs("RUN-14"), 2);
  const next = await running(path);
  expect(next).not.toBe(window);
  expect(await added()).toEqual([next]);
  await endWith("RUN-14", 0);
  await until(() => standing(path), "after running");
  await until(added, []);
}, 60_000);

test("a script goes on while the workflow is off or the server is away, and runs once", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const off = await following("RUN-3", checked());
  await moved(off, { op: "done" }, "agent");
  await running(off);
  await moved(off, { op: "active", on: false });
  await endWith("RUN-3", 0);
  await waitFor("its end", async () => !(await Bun.file(join(corvi.root(), "changes/RUN-3/end")).exists()));
  expect(await standing(off)).toBe("checks running");
  await moved(off, { op: "active", on: true });
  await until(() => standing(off), "after running");

  const away = await following("RUN-4", checked());
  const ended = await following("RUN-5", checked());
  for (const path of [away, ended]) {
    await moved(path, { op: "done" }, "agent");
    await running(path);
  }
  await corvi.restart();
  await endWith("RUN-5", 0);
  await until(() => standing(ended), "after running");
  expect(await standing(away)).toBe("checks running");
  await endWith("RUN-4", 0);
  await until(() => standing(away), "after running");
  expect(await Promise.all(["RUN-3", "RUN-4", "RUN-5"].map(runs))).toEqual([1, 1, 1]);
}, 90_000);

test("a step whose script is not there fails, and a file with two things for a step to do does not read", async () => {
  const path = await following("RUN-6", checked().replace("script: checks", "script: nowhere"));
  await moved(path, { op: "done" }, "agent");
  await until(() => standing(path), "checks waiting");
  expect((await flowOf(path)).history.at(-1).note).toContain("no such script: nowhere");
  const text = checked().replace("script: checks", "script: checks, prompt: look");
  const refused = await api.put(`${path}/workflow`, { text });
  expect([refused.status, refused.body.error]).toEqual([400, expect.stringContaining("steps[1]")]);
  const round = checked().replace("to: after, outcome: ok", "to: checks, outcome: ok");
  expect((await api.put(`${path}/workflow`, { text: round })).body.error).toContain("would never stop");
});

test("a script of the project runs for a step once the user approved it as it is", async () => {
  const project = (await api.post("/api/projects?workspace=alpha", { title: "Checked", repositories: [] }))
    .body.id;
  const script = (line: string): Promise<string> =>
    corvi.write(
      `projects/alpha/${project}/ours.script.md`,
      `---\nlabel: Ours\ntarget: new\n---\n${line}\necho run >> runs\n`,
    );
  await script("true");
  const path = await change("RUN-7", { project });
  await corvi.write("changes/RUN-7/workflow.yaml", checked().replace("script: checks", "script: ours"));
  const listed = async (): Promise<{
    target: object;
    title: string;
    approved: boolean;
    contentRevision: string;
  }> => (await api.get(`/api/projects/${project}/schedules?workspace=alpha`)).body.setupScripts[0];
  expect(await listed()).toBeUndefined();
  await moved(path, { op: "done" }, "agent");
  await until(() => standing(path), "checks waiting");
  expect((await flowOf(path)).history.at(-1).note).toContain("it needs your approval");
  const approve = async (): Promise<void> => {
    const { target, contentRevision } = await listed();
    const sent = { target, revision: contentRevision };
    const done = await api.post(`/api/projects/${project}/schedule-approvals?workspace=alpha`, sent);
    expect(done.status).toBe(200);
  };
  expect(await listed()).toMatchObject({ title: "Ours", approved: false });
  await approve();
  await moved(path, { op: "proceed" });
  await until(() => standing(path), "after running");
  expect(await runs("RUN-7")).toBe(1);
  // Another text needs another approval.
  await script("false");
  await moved(path, { op: "jump", step: "checks" });
  await until(() => standing(path), "checks waiting");
  expect([await runs("RUN-7"), (await listed()).approved]).toEqual([1, false]);
}, 60_000);

test("a step that gets another name while its script runs does not run it again", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-8", checked());
  await moved(path, { op: "done" }, "agent");
  await running(path);
  const text = (await corvi.file("changes", "RUN-8", "workflow.yaml"))
    .replaceAll("id: checks", "id: tests")
    .replaceAll("to: checks", "to: tests")
    .replaceAll("from: checks", "from: tests")
    .replaceAll("current: checks", "current: tests");
  // While somebody writes the file by hand, it need not read at every moment.
  const before = await corvi.file("changes", "RUN-8", "workflow.yaml");
  await corvi.write("changes/RUN-8/workflow.yaml", "steps: [");
  await endWith("RUN-8", 0);
  await waitFor("its end", async () => !(await Bun.file(join(corvi.root(), "changes/RUN-8/end")).exists()));
  await Bun.sleep(1200);
  await corvi.write("changes/RUN-8/workflow.yaml", before);
  await until(() => standing(path), "after running");

  const other = await following("RUN-9", checked());
  await moved(other, { op: "done" }, "agent");
  const window = await running(other);
  const renamed = await api.put(`${other}/workflow`, { text: text.replaceAll("RUN-8", "RUN-9") });
  expect([renamed.status, renamed.body.workflow.current]).toEqual([200, "tests"]);
  expect(await running(other)).toBe(window);
  await endWith("RUN-9", 0);
  await until(() => standing(other), "after running");
  expect(await runs("RUN-9")).toBe(1);
}, 60_000);

test("a workflow that does not read when the server starts goes on once it is put right", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-11", checked());
  await moved(path, { op: "done" }, "agent");
  await running(path);
  const text = await corvi.file("changes", "RUN-11", "workflow.yaml");
  await corvi.write("changes/RUN-11/workflow.yaml", "steps: [");
  await corvi.restart();
  await endWith("RUN-11", 0);
  await corvi.write("changes/RUN-11/workflow.yaml", text);
  await until(() => standing(path), "after running");
  expect(await runs("RUN-11")).toBe(1);
}, 60_000);

test("a workflow that somebody moved by hand to a step that Corvi does is found", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-12", checked());
  const text = (await api.get(`${path}/workflow`)).body.text;
  await corvi.write("changes/RUN-12/workflow.yaml", `${text}\ncurrent: checks\nstatus: running\n`);
  await running(path);
  await endWith("RUN-12", 0);
  await until(() => standing(path), "after running");
  expect(await runs("RUN-12")).toBe(1);
}, 60_000);

test("a step has its instructions from a prompt: a template by its name, a change as text", async () => {
  await corvi.write("workspaces/alpha/look.prompt.md", "---\nlabel: Look\n---\nLook at {id}.\n");
  await corvi.write(
    "workspaces/alpha/looked.workflow.yaml",
    "label: Looked\nsteps:\n  - { id: look, label: Look well, prompt: look }\nedges: []\n",
  );
  const path = await change("PROMPT-1", { workflow: "looked" });
  expect((await flowOf(path)).steps[0]).toMatchObject({ prompt: "look", instructions: "Look at {id}." });
  const guide = (await api.get(`${path}/workflow/guide?part=step`)).body.text;
  expect(guide).toContain("Look at PROMPT-1.");
  // Somebody can leave nothing of it, and a file that lacks it does not read.
  await moved(path, { op: "instructions", step: "look", text: "" });
  expect((await flowOf(path)).steps[0]).toMatchObject({ prompt: "look", instructions: "" });
  await moved(path, { op: "instructions", step: "look", text: "Look at {id}." });
  const bare = "steps:\n  - { id: look, label: Look, prompt: look }\nedges: []\n";
  expect((await api.put(`${path}/workflow`, { text: bare })).body.error).toContain("steps[0].prompt: ");
  // A step file without its prompt is offered to nobody.
  await corvi.write("workspaces/alpha/lost.step.md", "---\nlabel: Lost\nprompt: nowhere\n---\n");
  const offered = (await api.get(`${path}/workflow/library`)).body.steps;
  expect(offered.map(({ id }: { id: string }) => id)).not.toContain("lost");
  const lost = await operate(path, { op: "add", template: "lost" });
  expect(lost.body.error).toContain('cannot be used: prompt: no prompt "nowhere"');
  await rm(join(corvi.root(), "workspaces/alpha/lost.step.md"));
  const unknown = await operate(path, { op: "add", template: "nothing-such" });
  expect(unknown.body.error).toContain("actions: start-ticket; prompts: ");
  // What is offered as a step, and added by its name.
  const { prompts, actions } = (await api.get(`${path}/workflow/library`)).body;
  expect(actions).toMatchObject([{ id: "start-ticket", action: "start-ticket" }]);
  expect(prompts.map(({ id }: { id: string }) => id)).toContain("look");
  expect(prompts.map(({ id }: { id: string }) => id)).not.toContain("workflow");
  await moved(path, { op: "add", template: "start-ticket", after: "look" });
  await moved(path, { op: "add", template: "look" });
  const added = (await flowOf(path)).steps.slice(1);
  expect(added).toMatchObject([{ action: "start-ticket" }, { id: "look-2", prompt: "look" }]);

  // A template says the name again, and the name follows the file.
  const saved = await api.post(`${path}/workflow/save-as`, { id: "looked-too", scope: "workspace" });
  expect(saved.status).toBe(200);
  const text = await corvi.file("workspaces", "alpha", "looked-too.workflow.yaml");
  expect(text).toContain("prompt: look");
  expect(text).not.toContain("Look at");
  await rm(join(corvi.root(), "workspaces/alpha/look.prompt.md"));
  const gone = await change("PROMPT-2");
  const refused = await api.post(`${gone}/workflow/attach`, { template: "looked" });
  expect([refused.status, refused.body.error]).toEqual([400, expect.stringContaining('no prompt "look"')]);
});

test("Corvi does no step of a change that is being opened again before its work is back", async () => {
  const source = await repository(corvi.root(), "again");
  await corvi.write(
    "workspaces/alpha/checks.script.md",
    '---\nlabel: Checks\ntarget: new\nnotify: "false"\n---\necho run >> runs\n[ -e again/mine.txt ]\n',
  );
  const checkouts = [{ path: source, location: "new", branch: { kind: "change" } }];
  const path = await change("RUN-13", { checkouts });
  await corvi.write("changes/RUN-13/workflow.yaml", checked());
  await corvi.write("changes/RUN-13/again/mine.txt", "mine\n");
  expect((await api.post(`${path}/cancel`, { force: true })).status).toBe(200);
  // Git says when the checkout is there, and goes on when the test does.
  const [begun, go] = [join(corvi.root(), "begun"), join(corvi.root(), "go")];
  const hook = `#!/bin/sh\ntouch "${begun}"\nwhile [ ! -e "${go}" ]; do sleep 0.05; done\n`;
  await mkdir(join(source, ".git/hooks"), { recursive: true });
  await writeFile(join(source, ".git/hooks/post-checkout"), hook, { mode: 0o755 });
  const reopened = api.post(`${path}/reopen`);
  await waitFor("the checkout", () => Bun.file(begun).exists());
  await moved(path, { op: "jump", step: "checks" });
  // It was told of the step, so without the lock it would have begun by now.
  await Bun.sleep(1500);
  const early = await Bun.file(join(corvi.root(), "changes/RUN-13/runs")).exists();
  await writeFile(go, "");
  expect((await reopened).status).toBe(200);
  expect(early).toBe(false);
  await until(() => standing(path), "after running");
  expect(await runs("RUN-13")).toBe(1);
}, 60_000);

test("a change that is open again goes on with the step that Corvi does", async () => {
  await corvi.write("workspaces/alpha/checks.script.md", COUNTED);
  const path = await following("RUN-10", checked());
  await moved(path, { op: "done" }, "agent");
  await running(path);
  expect((await api.post(`${path}/cancel`, { force: true })).status).toBe(200);
  expect((await api.post(`${path}/reopen`)).status).toBe(200);
  // Its window went with the change, so nobody knows how it ended.
  await until(() => standing(path), "checks waiting");
  await moved(path, { op: "proceed" });
  await running(path);
  await endWith("RUN-10", 0);
  await until(() => standing(path), "after running");
}, 60_000);
