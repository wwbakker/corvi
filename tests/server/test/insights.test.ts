/** Insights: what agents ran, what their models took and the steps of their workflows become records, read from what is there already. */
import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, chmod, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { poll, until } from "@corvi/test-support/wait";
import { agentStandIn, openAgent } from "../src/agents.ts";
import { scripted } from "../src/programs.ts";
import { repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-insights", {
  before: (root) => agentStandIn(root, "claude"),
  env: { CORVI_INSIGHTS_NEWS_MS: "4000" },
});
const { api } = corvi;
const gh = scripted(() => corvi.root(), "gh");

type Stored = {
  id: string;
  kind: string;
  at: string;
  duration?: number;
  outcome?: string;
  change?: string;
  repository?: string;
  commands?: string[];
  background?: boolean;
  mayIncludeWaiting?: boolean;
  model?: string;
  tokens?: object;
  subagent?: string;
  workflow?: string;
  step?: string;
  label?: string;
  result?: string;
  waited?: number;
  number?: number;
  source?: { agent?: string; session?: string; call?: string; url?: string };
};

const folder = (): string => join(corvi.root(), "state", "corvi", "insights");
const recordsOf = async (kind: string, of: string): Promise<Stored[]> => {
  const days = await readdir(join(folder(), kind)).catch((): string[] => []);
  const texts = await Promise.all(days.sort().map((day) => readFile(join(folder(), kind, day), "utf8")));
  return texts
    .flatMap((text) => text.split("\n").filter((line) => line !== ""))
    .map((line) => JSON.parse(line) as Stored)
    .filter((record) => record.change === of);
};

const change = async (id: string, name: string): Promise<string> => {
  const repository = await repositoryWithRemote(corvi.root(), name);
  const made = await api.post("/api/changes", {
    id,
    checkouts: [{ path: repository, location: "new", branch: { kind: "change" } }],
  });
  expect(made.status).toBe(201);
  return join(corvi.root(), "changes", id);
};

const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);
const TODAY = dayOf(Date.now());
/** Yesterday: just after midnight, a time of today can still have to come. */
const DAY = dayOf(Date.now() - 86_400_000);
/** A time of that day, so many seconds into it. */
const at = (seconds: number): string =>
  new Date(Date.parse(`${DAY}T00:00:00.000Z`) + seconds * 1000).toISOString();

const claudeFile = (cwd: string, name: string): string =>
  join(corvi.root(), "claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), `${name}.jsonl`);
const asked = (cwd: string, id: string, command: string, seconds: number): object => ({
  type: "assistant",
  sessionId: "S",
  cwd,
  timestamp: at(seconds),
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
});
const ended = (id: string, seconds: number, toolUseResult: object | string): object => ({
  type: "user",
  sessionId: "S",
  timestamp: at(seconds),
  message: {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: id, content: "x", is_error: typeof toolUseResult === "string" },
    ],
  },
  toolUseResult,
});
const began = (id: string, seconds: number): object => ({
  type: "call-started",
  sessionId: "S",
  timestamp: at(seconds),
  toolUseId: id,
  name: "Bash",
});
const told = (id: string, seconds: number, status: string): object => ({
  type: "queue-operation",
  operation: "enqueue",
  timestamp: at(seconds),
  content: `<task-notification>\n<task-id>b</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n</task-notification>`,
});
const lines = (...rows: object[]): string => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
const DONE = { stdout: "", interrupted: false };

test("what agents ran in a change is recorded when a turn ends, and once", async () => {
  const dir = await change("RAN", "ran");
  const inner = join(dir, "ran");
  const main = claudeFile(dir, "main");
  await corvi.write(
    main.slice(corvi.root().length + 1),
    lines(
      asked(inner, "full", "cd ran && bun run test 2>&1 | tail -5", 10),
      began("full", 20),
      ended("full", 80, DONE),
      asked(inner, "part", "TOKEN=hunter2x bun run test feedback --key hunter2x", 100),
      ended("part", 104, "Error: Exit code 1\nx"),
      asked(inner, "refused", "rm -rf x", 110),
      ended("refused", 111, "User rejected tool use"),
      asked(inner, "beside", "bun run build", 120),
      ended("beside", 121, { ...DONE, backgroundTaskId: "b" }),
      asked("/somewhere/else", "elsewhere", "make", 130),
      ended("elsewhere", 131, DONE),
    ),
  );
  // The same call, copied into the file of another session.
  await corvi.write(
    claudeFile(dir, "copy").slice(corvi.root().length + 1),
    lines(asked(inner, "full", "bun run test", 10), ended("full", 80, DONE)),
  );
  // A subagent of claude has a file of its own.
  await corvi.write(
    join(
      claudeFile(dir, "main").slice(corvi.root().length + 1, -".jsonl".length),
      "subagents",
      "agent-1.jsonl",
    ),
    lines(asked(inner, "sub", "bun run lint", 200), ended("sub", 203, DONE)),
  );
  await corvi.write(
    `pi-agent/sessions/--x--/p.jsonl`,
    lines(
      { type: "session", version: 3, id: "P", timestamp: at(0), cwd: dir },
      {
        type: "message",
        timestamp: at(300),
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "c", name: "bash", arguments: { command: "cargo test" } }],
        },
      },
      {
        type: "message",
        timestamp: at(309),
        message: {
          role: "toolResult",
          toolCallId: "c",
          toolName: "bash",
          isError: false,
          durationMs: 8500,
          content: [],
        },
      },
    ),
  );
  const agent = await openAgent(corvi.root(), api, "RAN", "harness:claude");
  await agent.report("working");
  await agent.report("waiting");
  const first = await poll(
    () => recordsOf("command", "RAN"),
    (all) => all.length >= 4,
  );
  const common = {
    kind: "command",
    workspace: expect.any(String),
    change: "RAN",
    repository: expect.stringContaining("acme/ran"),
  };
  expect(first.sort((a, b) => a.at.localeCompare(b.at))).toEqual([
    {
      ...common,
      id: "claude:full",
      at: at(20),
      duration: 60,
      outcome: "ok",
      source: { agent: "claude", session: "S", call: "full" },
      commands: ["bun run test"],
    },
    {
      ...common,
      id: "claude:part",
      at: at(100),
      duration: 4,
      outcome: "failed",
      source: { agent: "claude", session: "S", call: "part" },
      commands: ["bun run test --key …"],
      mayIncludeWaiting: true,
    },
    {
      ...common,
      id: "claude:sub",
      at: at(200),
      duration: 3,
      outcome: "ok",
      source: { agent: "claude", session: "S", call: "sub" },
      commands: ["bun run lint"],
      mayIncludeWaiting: true,
    },
    {
      ...common,
      id: `pi:c:${at(300)}`,
      at: at(300),
      duration: 8.5,
      outcome: "ok",
      source: { agent: "pi", session: "P", call: "c" },
      commands: ["cargo test"],
    },
  ]);

  // The build that went on ends in a later turn.
  await appendFile(main, lines(told("beside", 520, "completed")));
  await agent.report("working");
  await agent.report("waiting");
  const all = await poll(
    () => recordsOf("command", "RAN"),
    (found) => found.length >= 5,
  );
  expect(all.find((record) => record.id === "claude:beside")).toMatchObject({
    at: at(120),
    duration: 400,
    outcome: "ok",
    background: true,
    commands: ["bun run build"],
  });

  await corvi.restart();
  await appendFile(main, lines(asked(inner, "after", "make", 600), ended("after", 601, DONE)));
  await corvi.restart();
  const last = await poll(
    () => recordsOf("command", "RAN"),
    (found) => found.length >= 6,
  );
  expect(last.map((record) => record.id).sort()).toEqual(
    ["claude:after", "claude:beside", "claude:full", "claude:part", "claude:sub", `pi:c:${at(300)}`].sort(),
  );

  // What was in the commands is in no file, and nobody else can read those.
  expect((await stat(folder())).mode & 0o777).toBe(0o700);
  for (const name of ["read.json", join("command", `${DAY}.jsonl`)]) {
    expect(await readFile(join(folder(), name), "utf8")).not.toContain("hunter2x");
    expect((await stat(join(folder(), name))).mode & 0o777).toBe(0o600);
  }
  expect(existsSync(join(folder(), "ci-run"))).toBe(false);
}, 60_000);

test("a call that nobody saw end is given up a day after its session went quiet", async () => {
  const dir = await change("QUIET", "quiet");
  const path = claudeFile(dir, "quiet");
  await corvi.write(
    path.slice(corvi.root().length + 1),
    lines(
      asked(dir, "q-beside", "bun run serve", 10),
      ended("q-beside", 11, { ...DONE, backgroundTaskId: "b" }),
      asked(dir, "q-began", "bun run test", 20),
      began("q-began", 21),
      // Perhaps nobody ever allowed this one.
      asked(dir, "q-asked", "make", 30),
      asked(dir, "q-done", "make done", 40),
      ended("q-done", 41, DONE),
    ),
  );
  await corvi.restart();
  const first = await poll(
    () => recordsOf("command", "QUIET"),
    (all) => all.length >= 1,
  );
  expect(first.map((record) => record.id)).toEqual(["claude:q-done"]);
  const long = new Date(Date.now() - 25 * 3_600_000);
  await utimes(path, long, long);
  await corvi.restart();
  const all = await poll(
    () => recordsOf("command", "QUIET"),
    (found) => found.length >= 3,
  );
  expect(all.map(({ id, duration, outcome }) => ({ id, duration, outcome }))).toEqual([
    { id: "claude:q-done", duration: 1, outcome: "ok" },
    { id: "claude:q-beside", duration: undefined, outcome: undefined },
    { id: "claude:q-began", duration: undefined, outcome: undefined },
  ]);
}, 60_000);

/** An answer of a model over `lines` lines, each a second later and with all of what it took, as claude writes one. */
const answered = (cwd: string, id: string, seconds: number, lines = 1, more: object = {}): object[] =>
  Array.from({ length: lines }, (_, line) => ({
    type: "assistant",
    sessionId: "S",
    cwd,
    timestamp: at(seconds + line),
    message: {
      id,
      role: "assistant",
      model: "opus",
      content: [{ type: "text", text: `a secret ${line}` }],
      usage: {
        input_tokens: 2,
        output_tokens: 30,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 50,
      },
    },
    ...more,
  }));
const TOOK = { input: 2, output: 30, cacheRead: 400, cacheWrite: 50 };

test("what models took is recorded once for each answer, apart for subagents", async () => {
  const dir = await change("TOOK", "took");
  await corvi.write("changes/TOOK/workflow.yaml", REVIEWED);
  const reviewer = join(dir, "subagents", "r-1");
  await corvi.write("changes/TOOK/subagents/r-1/session.json", {
    id: "r-1",
    changeId: "TOOK",
    profile: "workspace:reviewer",
    label: "Reviewer",
    harness: "claude",
    createdBy: "orchestrator",
    createdAt: at(0),
  });
  const write = (path: string, ...rows: object[]): Promise<string> =>
    corvi.write(path.slice(corvi.root().length + 1), lines(...rows));
  const main = claudeFile(dir, "took");
  // It begins before midnight, and the look comes before its last lines.
  await write(main, ...answered(dir, "over", -2, 2), ...answered("/somewhere/else", "away", 10));
  // Started again: what was said before is in the new file too.
  await write(claudeFile(dir, "again"), ...answered(dir, "over", -2, 2), ...answered(dir, "next", 20, 3));
  await write(join(dir, "transcripts", "claude", "took.jsonl"), ...answered(dir, "copied", 25));
  // Where a session started says whose it is, also after a `cd`.
  await write(claudeFile(reviewer, "r"), ...answered(reviewer, "r1", 30), ...answered(dir, "r2", 31));
  const own = (name: string): string => join(main.slice(0, -".jsonl".length), "subagents", name);
  // What a session starts is of its change too, wherever the agent was by then.
  const elsewhere = join(corvi.root(), "changes", "RAN");
  await write(own("agent-1.jsonl"), ...answered(elsewhere, "s1", 40, 2, { isSidechain: true, agentId: "1" }));
  const aside = (uuid: string, parentUuid: string | null, more: object): object => ({
    uuid,
    parentUuid,
    sessionId: "S",
    cwd: "/somewhere/else",
    timestamp: at(50),
    isSidechain: true,
    agentId: "model-calls",
    ...more,
  });
  const call = (more: object): object => ({
    type: "attachment",
    attachment: { type: "model_call", source: "compact", ...more },
  });
  await write(
    own("model-calls/calls.jsonl.record"),
    aside("1", null, call({ sent: { model: "opus" } })),
    aside("2", "1", { type: "user", message: { role: "user", content: "a secret" } }),
    aside("3", "2", call({ came: { requestId: "compacted", usage: { input_tokens: 7, output_tokens: 8 } } })),
  );
  // An answer that failed took something that nobody knows.
  const nothing = { input_tokens: 0, output_tokens: 0 };
  await write(claudeFile(dir, "failed"), {
    ...answered(dir, "x", 60)[0],
    message: { id: "failed", model: "<synthetic>", usage: nothing, content: [] },
  });
  const usage = { input: 5, output: 6, cacheRead: 0, cacheWrite: 0 };
  await corvi.write(
    "pi-agent/sessions/--took--/p.jsonl",
    lines(
      { type: "session", version: 3, id: "PT", timestamp: at(0), cwd: dir },
      {
        type: "message",
        id: "e1",
        timestamp: at(70),
        message: { role: "assistant", model: "glm", usage, content: [] },
      },
      { type: "compaction", id: "e2", timestamp: at(71), summary: "a secret", usage },
    ),
  );
  await corvi.restart();
  const first = await poll(
    () => recordsOf("model-call", "TOOK"),
    (all) => all.length >= 9,
  );
  const said = (all: Stored[]): object[] =>
    all
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, at: when, model, tokens, subagent }) => ({ id, at: when, model, tokens, subagent }));
  const one = (id: string, seconds: number, more: object = {}): object => ({
    id,
    at: at(seconds),
    model: "opus",
    tokens: TOOK,
    subagent: undefined,
    ...more,
  });
  const all = [
    one("claude:away", 10),
    one("claude:compacted", 50, { tokens: { input: 7, output: 8 } }),
    one("claude:next", 20),
    one("claude:over", -2),
    one("claude:r1", 30, { subagent: "workspace:reviewer" }),
    one("claude:r2", 31, { subagent: "workspace:reviewer" }),
    one("claude:s1", 40, { subagent: "claude" }),
    one(`pi:e1:${at(70)}`, 70, { model: "glm", tokens: usage }),
    one(`pi:e2:${at(71)}`, 71, { model: undefined, tokens: usage }),
  ];
  expect(said(first)).toEqual(all);
  expect(first[0]).toMatchObject({
    kind: "model-call",
    workspace: expect.any(String),
    workflow: "Reviewed",
    repository: expect.stringContaining("acme/took"),
    source: { agent: "claude", session: "S" },
  });

  // The last line of the first answer is of another day, and comes after the look.
  await writeFile(
    main,
    lines(...answered(dir, "over", -2, 2), ...answered("/somewhere/else", "away", 10, 3)),
  );
  await appendFile(claudeFile(dir, "again"), lines(...answered(dir, "next", 86_400 + 5, 1)));
  await appendFile(claudeFile(dir, "again"), lines(...answered(dir, "last", 80)));
  await corvi.restart();
  const second = await poll(
    () => recordsOf("model-call", "TOOK"),
    (found) => found.length >= 10,
  );
  expect(said(second)).toEqual([...all.slice(0, 2), one("claude:last", 80), ...all.slice(2)]);

  // An older Corvi read the sessions for commands only: they are read again, and nothing is there twice.
  const memory = join(folder(), "read.json");
  const { reading: _, ...older } = JSON.parse(await readFile(memory, "utf8"));
  await writeFile(memory, JSON.stringify(older));
  await rm(join(folder(), "model-call"), { recursive: true });
  const commands = (await recordsOf("command", "RAN")).length;
  await corvi.restart();
  const again = await poll(
    () => recordsOf("model-call", "TOOK"),
    (found) => found.length >= 10,
  );
  expect(said(again)).toEqual(said(second));
  expect((await recordsOf("command", "RAN")).length).toBe(commands);
  for (const name of await readdir(join(folder(), "model-call")))
    expect(await readFile(join(folder(), "model-call", name), "utf8")).not.toContain("a secret");
}, 90_000);

const REVIEWED = `label: Reviewed
start: plan
steps:
  - { id: plan, label: Plan }
  - { id: build, label: Build, halt: true }
  - { id: review, label: Review, outcomes: [approved, changes-requested] }
  - { id: finish, label: Finish }
edges:
  - { from: plan, to: build }
  - { from: build, to: review }
  - { from: review, to: build, outcome: changes-requested }
  - { from: review, to: finish, outcome: approved }
  - { from: finish }
history:
  - { event: start, step: plan, by: user, at: "${at(0)}" }
  - { event: done, step: plan, to: build, by: agent, at: "${at(100)}" }
  - { event: proceed, step: build, by: user, at: "${at(130)}" }
  - { event: done, step: build, to: review, by: agent, at: "${at(200)}" }
current: review
`;

test("each time that a change was at a step is recorded once it left, with what waited for the user", async () => {
  expect((await api.post("/api/changes", { id: "STEPS" })).status).toBe(201);
  await corvi.write("changes/STEPS/workflow.yaml", REVIEWED);
  const question = {
    question: "Go on?",
    header: "Go on",
    options: [
      { label: "Yes", description: "", recommended: true },
      { label: "No", description: "" },
    ],
  };
  const path = "/api/changes/STEPS";
  const operate = async (outcome: string): Promise<void> => {
    const operation = { op: "done", outcome };
    const done = await api.post(`${path}/workflow/operations`, { operation, by: "agent" });
    expect(done.status).toBe(200);
  };
  const recorded = async (count: number): Promise<Stored[]> => {
    await corvi.restart();
    const all = await poll(
      () => recordsOf("workflow-step", "STEPS"),
      (found) => found.length >= count,
    );
    return all.sort((a, b) => a.at.localeCompare(b.at));
  };
  const first = await recorded(2);
  const common = { kind: "workflow-step", workspace: expect.any(String), change: "STEPS", source: {} };
  expect(first).toEqual([
    {
      ...common,
      id: `STEPS:plan:${at(0)}`,
      at: at(0),
      duration: 100,
      outcome: "ok",
      workflow: "Reviewed",
      step: "plan",
      label: "Plan",
    },
    {
      ...common,
      id: `STEPS:build:${at(100)}`,
      at: at(100),
      duration: 100,
      outcome: "ok",
      workflow: "Reviewed",
      step: "build",
      label: "Build",
      waited: 30,
    },
  ]);

  // The review asks something that it stops for, and one thing that it does not.
  const from = Date.now();
  const asked = await api.post(`${path}/questions`, { questions: [{ ...question, wait: true }, question] });
  expect(asked.status).toBe(201);
  await Bun.sleep(300);
  const answers = [{ id: 1, kind: "option", label: "Yes" }];
  expect((await api.post(`${path}/questions/answers`, { answers })).status).toBe(200);
  // The agent goes on, and the user thinks again later: that is no waiting.
  expect((await api.post(`${path}/inbox/read`)).status).toBe(200);
  const stopped = (Date.now() - from) / 1000;
  await Bun.sleep(1500);
  const again = [{ id: 1, kind: "option", label: "No" }];
  expect((await api.post(`${path}/questions/answers`, { answers: again })).status).toBe(200);
  await operate("changes-requested");

  // While the questions do not read, how long it waited is not known: that is not written down as nothing.
  const questions = await corvi.file("changes", "STEPS", "questions.json");
  await corvi.write("changes/STEPS/questions.json", "{");
  const memory = async (): Promise<{ lookedAt: string; workflows: { change: string }[] }> =>
    JSON.parse(await readFile(join(folder(), "read.json"), "utf8"));
  const { lookedAt } = await memory();
  const missed = async (before: string): Promise<string> => {
    await corvi.restart();
    const looked = await poll(memory, (now) => now.lookedAt !== before);
    expect(looked.workflows.map(({ change: id }) => id)).not.toContain("STEPS");
    expect(await recordsOf("workflow-step", "STEPS")).toHaveLength(2);
    return looked.lookedAt;
  };
  const then = await missed(lookedAt);
  await corvi.write("changes/STEPS/questions.json", questions);
  // Neither is a workflow that does not read one without steps. Root reads it all the same.
  const workflow = join(corvi.root(), "changes", "STEPS", "workflow.yaml");
  if (process.getuid?.() !== 0) {
    await chmod(workflow, 0o000);
    await missed(then).finally(() => chmod(workflow, 0o600));
  }
  const second = await recorded(3);
  expect(second.slice(0, 2)).toEqual(first);
  expect(second[2]).toMatchObject({ step: "review", result: "changes-requested", outcome: "ok" });
  expect(second[2]?.waited).toBeGreaterThanOrEqual(0.3);
  expect(second[2]?.waited).toBeLessThanOrEqual(stopped);

  const proceed = { operation: { op: "proceed" }, by: "user" };
  expect((await api.post(`${path}/workflow/operations`, proceed)).status).toBe(200);
  await operate("");
  await operate("approved");
  expect((await recorded(5)).map(({ step, result }) => [step, result])).toEqual([
    ["plan", undefined],
    ["build", undefined],
    ["review", "changes-requested"],
    ["build", undefined],
    ["review", "approved"],
  ]);

  // Completing the change is what ends its last step.
  expect((await api.post(`${path}/complete`, {})).status).toBe(200);
  const last = await recorded(6);
  expect(last[5]).toMatchObject({ step: "finish", outcome: "stopped", duration: expect.any(Number) });
  expect((await recorded(6)).length).toBe(6);
}, 90_000);

test("cancelling a trial ends its last step, and that of an ordinary change is not over", async () => {
  const trial = { benchmark: "efforts", task: "login", approach: "high" };
  for (const [id, more] of [
    ["STOPPED-TRIAL", { trial }],
    ["STOPPED", {}],
  ] as const) {
    expect((await api.post("/api/changes", { id, ...more })).status).toBe(201);
    await corvi.write(`changes/${id}/workflow.yaml`, REVIEWED);
    expect((await api.post(`/api/changes/${id}/cancel`, {})).status).toBe(200);
  }
  await corvi.restart();
  const steps = async (id: string): Promise<unknown[]> =>
    (await recordsOf("workflow-step", id)).map(({ step, outcome }) => [step, outcome]).toSorted();
  const done = [
    ["build", "ok"],
    ["plan", "ok"],
  ];
  await until(() => steps("STOPPED-TRIAL"), [...done, ["review", "stopped"]]);
  await until(() => steps("STOPPED"), done);
}, 60_000);

const daysAgo = (days: number, seconds = 0): string =>
  new Date(Date.parse(`${TODAY}T12:00:00.000Z`) - days * 86_400_000 + seconds * 1000)
    .toISOString()
    .replace(".000", "");

test("the runs of the CI and their jobs are recorded once, with every attempt", async () => {
  const run = (id: number, days: number, more: object = {}): object => ({
    id,
    path: ".github/workflows/ci.yml",
    event: "push",
    head_branch: "main",
    html_url: `https://github.com/acme/ci/actions/runs/${id}`,
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
    created_at: daysAgo(days),
    run_started_at: daysAgo(days),
    updated_at: daysAgo(days, 9999),
    ...more,
  });
  const jobs = (id: number, days: number, conclusion = "success"): object => ({
    jobs: [
      {
        id: id * 10,
        name: "test",
        html_url: `https://github.com/acme/ci/actions/runs/${id}/job/${id * 10}`,
        status: "completed",
        conclusion,
        created_at: daysAgo(days),
        started_at: daysAgo(days, 5),
        completed_at: daysAgo(days, 65),
        steps: [
          {
            name: "Run actions/checkout@v4",
            status: "completed",
            conclusion: "success",
            started_at: daysAgo(days, 5),
            completed_at: daysAgo(days, 7),
          },
        ],
      },
      { id: id * 10 + 1, name: "deploy", status: "completed", conclusion: "skipped" },
    ],
  });
  const api_ = "api --hostname github.com";
  const runs = `${api_} repos/acme/ci/actions/runs`;
  const left = (remaining: number): Promise<void> =>
    gh.answers(`${api_} rate_limit`, { out: { resources: { core: { limit: 5000, remaining } } } });
  const list = (...all: object[]): Promise<void> =>
    gh.answers(`${runs}?per_page=100&page=1`, { out: { workflow_runs: all } });
  const pulls = `${api_} repos/acme/ci/pulls`;
  const closed = (page: number, ...all: object[]): Promise<void> =>
    gh.answers(`${pulls}?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`, { out: all });
  const pull = (number: number, days: number, merged = true): object => ({
    number,
    updated_at: daysAgo(days),
    merged_at: merged ? daysAgo(days) : null,
  });
  await gh.answers(`${pulls}?state=closed`, { err: "HTTP 502", code: 1 });
  const again = run(2, 2, { run_attempt: 2, run_started_at: daysAgo(1) });
  await list(
    run(4, 0, { status: "in_progress", conclusion: null }),
    run(3, 1, { conclusion: "skipped" }),
    again,
    run(1, 40, { conclusion: "failure" }),
    run(9, 100),
  );
  await gh.answers(`${runs}/2/attempts/1/jobs`, { out: jobs(2, 2, "cancelled") });
  await gh.answers(`${runs}/2/attempts/1 `, { out: run(2, 2, { conclusion: "cancelled" }) });
  await gh.answers(`${runs}/2/attempts/2/jobs`, { out: jobs(2, 1) });
  await gh.answers(`${runs}/1/attempts/1/jobs`, { err: "HTTP 500", code: 1 });
  // The hour has less than half of its requests left: those are the user's. Said before there is a project, since the server
  // that runs now can still be looking.
  await left(2400);
  const made = await api.post("/api/projects?workspace=default", {
    title: "CI",
    repositories: ["https://github.com/acme/ci.git", "https://gitlab.com/acme/ci.git"],
  });
  expect(made.status).toBe(201);

  await corvi.restart();
  const memory = async (): Promise<any> =>
    // eslint-disable-line @typescript-eslint/no-explicit-any
    JSON.parse(await readFile(join(folder(), "runs.json"), "utf8").catch(() => '{"repositories":[]}'));
  const waits = await poll(memory, (known) => known.repositories.length > 0);
  expect(waits.repositories).toEqual([
    { repository: "github.com/acme/ci", isWhole: false, problem: expect.stringContaining("are left to you") },
  ]);
  expect((await gh.calls()).filter((call) => call.startsWith(runs))).toEqual([]);

  // What was read before something failed is kept.
  await left(5000);
  await corvi.restart();
  const all = async (kind: string): Promise<Stored[]> => {
    const days = (await readdir(join(folder(), kind)).catch((): string[] => [])).sort();
    const texts = await Promise.all(days.map((day) => readFile(join(folder(), kind, day), "utf8")));
    return texts.flatMap((text) => text.trim().split("\n")).map((line) => JSON.parse(line) as Stored);
  };
  const some = await poll(memory, (known) => known.repositories[0]?.problem?.includes("HTTP 500"));
  expect(some.repositories[0]).toMatchObject({ isWhole: false });
  expect((await all("ci-run")).map(({ id, outcome }) => [id, outcome])).toEqual([
    ["github:github.com/acme/ci:2:1", "stopped"],
    ["github:github.com/acme/ci:2:2", "ok"],
  ]);

  await gh.answers(`${runs}/1/attempts/1/jobs`, { out: jobs(1, 40, "failure") });
  const before = (await gh.calls()).length;
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.isWhole === true);
  expect((await all("ci-run"))[0]).toEqual({
    id: "github:github.com/acme/ci:1:1",
    kind: "ci-run",
    at: daysAgo(40),
    duration: 65,
    outcome: "failed",
    repository: "github.com/acme/ci",
    source: { url: "https://github.com/acme/ci/actions/runs/1" },
    workflow: "ci.yml",
    event: "push",
    branch: "main",
    attempt: 1,
  } as Stored);
  expect((await all("ci-job"))[0]).toMatchObject({
    id: "github:github.com/acme/ci:1:1:10",
    at: daysAgo(40, 5),
    duration: 60,
    queued: 5,
    job: "test",
    steps: [{ name: "Run actions/checkout", duration: 2, outcome: "ok" }],
  });
  // Only what was not known was asked.
  const askedSince = async (from: number): Promise<string[]> =>
    (await gh.calls()).slice(from).filter((call) => call.startsWith(runs));
  expect(await askedSince(before)).toEqual([
    `${runs}?per_page=100&page=1`,
    `${runs}/1/attempts/1/jobs?per_page=100&page=1`,
  ]);

  // Each pull request that was merged, once, with how much it changed. That all runs were read, as an earlier Corvi did, says
  // nothing of the pull requests: their past is still read.
  const followed = (await memory()).repositories[0];
  expect(followed).toMatchObject({ isWhole: true, problem: expect.stringContaining("HTTP 502") });
  expect(followed.pullsReadAt).toBeUndefined();
  const whole = (number: number, days: number): object => ({
    ...pull(number, days),
    html_url: `https://github.com/acme/ci/pull/${number}`,
    head: { ref: `branch-${number}` },
    additions: number * 10,
    deletions: number,
    changed_files: 3,
    commits: 2,
  });
  await closed(1, pull(13, 1), pull(12, 2, false), pull(11, 40), pull(10, 100));
  await gh.answers(`${pulls}/13`, { out: whole(13, 1) });
  await gh.answers(`${pulls}/11`, { err: "HTTP 500", code: 1 });
  // There are two requests to make before the rest of the hour is the user's: the list, and the first of them.
  await left(2502);
  const beforeLimit = (await gh.calls()).length;
  const askedPulls = async (from: number): Promise<string[]> =>
    (await gh.calls()).slice(from).filter((call) => call.startsWith(pulls));
  const page = `${pulls}?state=closed&sort=updated&direction=desc&per_page=100&page=1`;
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.problem?.includes("are left to you"));
  expect(await askedPulls(beforeLimit)).toEqual([page, `${pulls}/13`]);
  expect((await all("pull-request")).map(({ number }) => number)).toEqual([13]);
  expect((await memory()).repositories[0].pullsReadAt).toBeUndefined();

  await left(5000);
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.problem?.includes("HTTP 500"));
  expect((await all("pull-request")).map(({ number }) => number)).toEqual([13]);
  expect((await memory()).repositories[0].pullsReadAt).toBeUndefined();

  await gh.answers(`${pulls}/11`, { out: whole(11, 40) });
  const beforePulls = (await gh.calls()).length;
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.pullsReadAt !== undefined);
  expect(await askedPulls(beforePulls)).toEqual([page, `${pulls}/11`]);
  expect(await all("pull-request")).toEqual([
    {
      id: "github:github.com/acme/ci:pull:11",
      kind: "pull-request",
      at: daysAgo(40),
      repository: "github.com/acme/ci",
      source: { url: "https://github.com/acme/ci/pull/11" },
      branch: "branch-11",
      number: 11,
      added: 110,
      removed: 11,
      files: 3,
      commits: 2,
    } as Stored,
    expect.objectContaining({ number: 13 }),
  ]);
  const readAt = (await memory()).repositories[0].pullsReadAt;
  const beforeThird = (await gh.calls()).length;
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.pullsReadAt !== readAt);
  expect(await askedPulls(beforeThird)).toEqual([page]);

  // One that got no runner in time: GitHub cancels the job, gives it the time that it was made, and calls the run failed.
  const noRunner = {
    id: 69,
    name: "test-macos",
    status: "completed",
    conclusion: "cancelled",
    steps: [],
    runner_name: "",
    created_at: daysAgo(1),
    started_at: daysAgo(1),
    completed_at: daysAgo(1, 900),
  };
  const { jobs: ran } = jobs(6, 1) as { jobs: object[] };
  await list(run(7, 1, { conclusion: "failure" }), run(6, 1, { conclusion: "failure" }), again);
  await gh.answers(`${runs}/6/attempts/1/jobs`, { out: { jobs: [...ran, noRunner] } });
  await gh.answers(`${runs}/7/attempts/1/jobs`, {
    out: { jobs: [{ ...noRunner, id: 79 }, ...(jobs(7, 1, "failure") as { jobs: object[] }).jobs] },
  });
  await corvi.restart();
  const known = async (kind: string, id: string): Promise<Stored | undefined> =>
    (await all(kind)).find((one) => one.id === `github:github.com/acme/ci:${id}`);
  expect(
    await poll(
      () => known("ci-run", "6:1"),
      (one) => one !== undefined,
    ),
  ).toMatchObject({ outcome: "not-started" });
  const waited = await known("ci-job", "6:1:69");
  expect(waited).toMatchObject({ outcome: "not-started", at: daysAgo(1), queued: 900, steps: [] });
  expect(waited).not.toHaveProperty("duration");
  // A job did fail in the other.
  expect(await known("ci-run", "7:1")).toMatchObject({ outcome: "failed" });

  // Each page of the jobs of a large run is a request too. Half of a run is none: the next look takes it whole.
  const many = Array.from({ length: 101 }, (_, nth) => ({
    id: 5000 + nth,
    name: `part ${nth}`,
    status: "completed",
    conclusion: "success",
    created_at: daysAgo(1),
    started_at: daysAgo(1),
    completed_at: daysAgo(1, 9),
  }));
  await list(run(5, 1), again);
  await gh.answers(`${runs}/5/attempts/1/jobs?per_page=100&page=1`, { out: { jobs: many.slice(0, 100) } });
  await gh.answers(`${runs}/5/attempts/1/jobs?per_page=100&page=2`, { out: { jobs: many.slice(100) } });
  await left(2502);
  const paused = (await gh.calls()).length;
  await corvi.restart();
  await poll(memory, (known) => known.repositories[0]?.problem?.includes("are left to you"));
  expect(await askedSince(paused)).toEqual([
    `${runs}?per_page=100&page=1`,
    `${runs}/5/attempts/1/jobs?per_page=100&page=1`,
  ]);
  const ofLarge = async (kind: string): Promise<number> =>
    (await all(kind)).filter(({ id }) => id.startsWith("github:github.com/acme/ci:5:")).length;
  expect([await ofLarge("ci-run"), await ofLarge("ci-job")]).toEqual([0, 0]);
  await left(5000);
  await corvi.restart();
  await poll(
    () => ofLarge("ci-run"),
    (count) => count === 1,
  );
  expect(await ofLarge("ci-job")).toBe(101);
}, 90_000);

test("the page hears that there are more records, not more often than it can use, and also of the last", async () => {
  const dir = await change("NEWS", "news");
  const agent = await openAgent(corvi.root(), api, "NEWS", "harness:claude");
  const file = claudeFile(dir, "news").slice(corvi.root().length + 1);
  const rows: object[] = [];
  const turn = async (id: string): Promise<void> => {
    rows.push(asked(dir, id, "make", 400), ended(id, 401, DONE));
    await corvi.write(file, lines(...rows));
    await agent.report("working");
    await agent.report("waiting");
    await poll(
      () => recordsOf("command", "NEWS"),
      (all) => all.length === rows.length / 2,
    );
  };
  const events = await corvi.events();
  const heard = (): number => events.received.filter(({ event }) => event === "insights").length;
  // Whatever an earlier test still had to tell is told with the first of these.
  await turn("one");
  await events.next(({ event }) => event === "insights");
  const [before, from] = [heard(), Date.now()];
  await turn("two");
  await turn("three");
  await poll(
    () => Promise.resolve(heard()),
    (count) => count > before,
  );
  expect(heard()).toBe(before + 1);
  expect(Date.now() - from).toBeGreaterThan(1500);
  events.close();
}, 60_000);

/** Records as Corvi keeps them, written beside those that it made itself. */
let kept = 0;
const keep = async (kind: string, ...records: object[]): Promise<void> => {
  await mkdir(join(folder(), kind), { recursive: true });
  for (const record of records) {
    const { at: when } = record as { at: string };
    await appendFile(
      join(folder(), kind, `${when.slice(0, 10)}.jsonl`),
      `${JSON.stringify({ id: `kept:${(kept += 1)}`, kind, source: {}, ...record })}\n`,
    );
  }
};
const inFolder = (path: string): string => join(corvi.root(), "projects", "default", path);
const project = async (title: string, ...repositories: string[]): Promise<string> => {
  const made = await api.post("/api/projects?workspace=default", { title, repositories });
  expect(made.status).toBe(201);
  return made.body.id as string;
};
const command = (days: number, name: string, duration: number, more: object = {}): object => ({
  at: daysAgo(days),
  duration,
  outcome: "ok",
  commands: name === "" ? [] : name.split(" + "),
  ...more,
});

test("a project shows what took the most time, and the runs of it", async () => {
  await change("FIGURED", "figured");
  const id = await project("Figures", "https://github.com/acme/figures.git");
  const ours = { repository: "github.com/acme/figures" };
  await keep(
    "command",
    command(1, "make", 10, { ...ours, change: "FIGURED" }),
    command(1.5, "make", 30, { ...ours, outcome: "failed" }),
    command(2, "make", 20, ours),
    command(3, "make", 900, { ...ours, outcome: "stopped" }),
    command(3, "make + make check", 70, ours),
    command(4, "", 5, ours),
    command(20, "make", 1000, ours),
    // Of a project with that name, so not of this one; and of no repository of it.
    command(1, "make", 5000, { ...ours, workspace: "default", project: "other" }),
    command(1, "make", 5000, { repository: "github.com/acme/else" }),
  );
  await keep("ci-job", {
    at: daysAgo(2),
    duration: 300,
    outcome: "ok",
    workflow: "ci.yml",
    job: "test",
    branch: "main",
    ...ours,
    source: { url: "https://github.com/acme/figures/actions/runs/1/job/2" },
  });
  const shown = (await api.get(`/api/projects/${id}/insights?days=7`)).body;
  expect(shown).toMatchObject({ days: 7, commands: 6, notRead: 1, notCounted: 1 });
  expect(shown.repositories).toEqual([{ repository: "github.com/acme/figures" }]);
  expect(shown.ranks).toEqual([
    { kind: "command", name: "make + make check", runs: 1, failed: 0, total: 70, median: 70, slowest: 70 },
    { kind: "command", name: "make", runs: 3, failed: 1, total: 60, median: 20, slowest: 30 },
    { kind: "ci-job", name: "ci.yml / test", runs: 1, failed: 0, total: 300, median: 300, slowest: 300 },
  ]);
  expect((await api.get(`/api/projects/${id}/insights`)).body.ranks[0]).toMatchObject({
    total: 1060,
    median: 25,
  });

  const runs = `/api/projects/${id}/insights/runs?days=7`;
  const make = (await api.get(`${runs}&kind=command&name=make`)).body;
  expect(make.runs.map((run: { duration: number }) => run.duration)).toEqual([10, 30, 20, 900]);
  expect(make.runs[0]).toMatchObject({ change: "FIGURED", title: "FIGURED", outcome: "ok" });
  expect(make.days.map((day: { runs: number }) => day.runs).reduce((a: number, b: number) => a + b)).toBe(3);
  expect(make.older).toBeUndefined();
  const job = (await api.get(`${runs}&kind=ci-job&name=${encodeURIComponent("ci.yml / test")}`)).body;
  expect(job.runs).toMatchObject([
    { branch: "main", url: "https://github.com/acme/figures/actions/runs/1/job/2" },
  ]);

  // A page at a time.
  await keep("command", ...Array.from({ length: 60 }, (_, i) => command(5 + i / 100, "tick", 1, ours)));
  const first = (await api.get(`${runs}&kind=command&name=tick`)).body;
  const second = (await api.get(`${runs}&kind=command&name=tick&before=${encodeURIComponent(first.older)}`))
    .body;
  expect([first.runs.length, second.runs.length, second.older]).toEqual([50, 10, undefined]);
  expect(new Set([...first.runs, ...second.runs].map((run: { id: string }) => run.id)).size).toBe(60);

  // A few days go by the hour.
  const hours = (await api.get(`${runs.replace("days=7", "days=3")}&kind=command&name=make`)).body.days;
  expect(hours.map(({ day }: { day: string }) => day)).toEqual(
    [daysAgo(2), daysAgo(1.5), daysAgo(1)].map((time) => `${time.slice(0, 13)}:00:00Z`),
  );

  expect((await api.get(`/api/projects/${id}/insights?days=0`)).status).toBe(400);
  expect((await api.get(`${runs}&kind=else&name=make`)).status).toBe(400);
  expect((await api.get("/api/projects/none/insights")).status).toBe(404);
}, 60_000);

test("a project shows what its work took, by change", async () => {
  await change("COSTLY", "costly");
  const id = await project("Costs", "https://github.com/acme/costs.git");
  const ours = { repository: "github.com/acme/costs" };
  const step = (days: number, name: string, duration: number, more: object = {}): object => ({
    at: daysAgo(days),
    duration,
    change: "COSTLY",
    workflow: "Feature",
    step: name.toLowerCase(),
    label: name,
    ...ours,
    ...more,
  });
  await keep("workflow-step", step(1, "Plan", 100, { waited: 40 }), step(20, "Plan", 1000));
  await keep("workflow-step", step(1, "Review", 30, { result: "changes-requested" }));
  await keep("model-call", {
    at: daysAgo(1),
    change: "COSTLY",
    model: "large",
    source: { agent: "claude" },
    tokens: { input: 5, output: 7 },
    ...ours,
  });
  const at = daysAgo(1);
  await keep("pull-request", { at, number: 3, branch: "b", added: 10, removed: 2, commits: 4, ...ours });
  await keep("ci-job", {
    at,
    duration: 60,
    outcome: "ok",
    workflow: "ci.yml",
    job: "t",
    branch: "main",
    ...ours,
  });
  // Of another project.
  await keep("model-call", { at, model: "large", tokens: { output: 9 }, repository: "github.com/acme/else" });

  const costs = (await api.get(`/api/projects/${id}/insights/costs?days=7`)).body;
  const day = at.slice(0, 10);
  const work = { at: day, change: 0, ...ours };
  const tokens = { ...work, measure: "tokens", model: "large", harness: "claude" };
  expect(costs.changes).toEqual([
    { id: "COSTLY", title: "COSTLY", model: "large", harness: "claude", workflow: "Feature" },
  ]);
  expect(costs.facts).toEqual([
    { ...work, measure: "time", value: 60, part: "Plan" },
    { ...work, measure: "waiting", value: 40, part: "Plan" },
    { ...work, measure: "time", value: 30, part: "Review" },
    { ...work, measure: "review-rounds", value: 1, part: "Review" },
    { ...tokens, value: 5, part: "new input" },
    { ...tokens, value: 7, part: "output" },
    { measure: "commits", at: day, value: 4, ...ours },
    { measure: "lines", at: day, value: 10, part: "added", ...ours },
    { measure: "lines", at: day, value: 2, part: "removed", ...ours },
    { measure: "ci-time", at: day, value: 60, part: "ci.yml", ...ours },
  ]);
  const short = (await api.get(`/api/projects/${id}/insights/costs?days=3`)).body;
  expect([short.hourly, short.facts[0].at]).toEqual([true, `${at.slice(0, 13)}:00:00Z`]);

  expect((await api.get(`/api/projects/${id}/insights/costs?days=401`)).status).toBe(400);
  expect((await api.get("/api/projects/none/insights/costs")).status).toBe(404);
}, 60_000);

test("a change that was completed has all that it took, and only its own project counts by it", async () => {
  const shared = "https://github.com/acme/shared.git";
  const [one, two] = [await project("Shared one", shared), await project("Shared two", shared)];
  await gh.answers("pr list", { out: [] });
  for (const [id, owner] of [
    ["SHARED-1", one],
    ["SHARED-2", two],
  ]) {
    const path = await repositoryWithRemote(corvi.root(), id!.toLowerCase());
    const checkouts = [{ path, location: "new", branch: { kind: "change" } }];
    const made = await api.post("/api/changes", { id, project: owner, checkouts });
    expect(made.status).toBe(201);
    const record = join(corvi.root(), "changes", id!, "change.json");
    const kept = JSON.parse(await readFile(record, "utf8")) as object;
    await writeFile(record, JSON.stringify({ ...kept, createdAt: daysAgo(20) }));
    expect(await api.post(`/api/changes/${id}/complete`, { force: true })).toMatchObject({ status: 200 });
    // Only now, so that nothing is asked of GitHub.
    await promisify(execFile)("git", ["-C", path, "remote", "set-url", "origin", shared]);
  }
  const ran = (days: number, duration: number, branch: string): object => ({
    at: daysAgo(days),
    duration,
    outcome: "ok",
    workflow: "ci.yml",
    job: "test",
    repository: "github.com/acme/shared",
    branch,
  });
  await keep("ci-job", ran(15, 1000, "SHARED-2"), ran(1, 50, "SHARED-2"), ran(15, 7, "SHARED-1"));
  // From before the change was made, so of another one with that branch.
  await keep("ci-job", ran(30, 9999, "SHARED-2"));

  type Costs = { changes: { id: string; counted?: boolean }[]; facts: { at?: string; value: number }[] };
  const took = async (id: string): Promise<object> => {
    const { changes, facts } = (await api.get(`/api/projects/${id}/insights/costs?days=7`)).body as Costs;
    return {
      changes: changes.map((each) => [each.id, each.counted]),
      facts: facts.map((fact) => [fact.at === undefined ? "before" : "in it", fact.value]),
    };
  };
  expect(await took(two)).toEqual({
    changes: [["SHARED-2", true]],
    facts: [
      ["before", 1000],
      ["in it", 50],
    ],
  });
  expect(await took(one)).toEqual({
    changes: [
      ["SHARED-1", true],
      ["SHARED-2", undefined],
    ],
    facts: [
      ["before", 7],
      ["in it", 50],
    ],
  });
}, 60_000);

test("a trial counts once it was cancelled, with its score, and an ordinary change that was cancelled does not", async () => {
  const id = await project("Trials", "https://github.com/acme/trials.git");
  const trial = { benchmark: "efforts", task: "login", approach: "high" };
  for (const [name, more] of [
    ["TRIAL-1", { trial }],
    ["TRIAL-2", { trial: { ...trial, approach: "low" } }],
    ["GIVEN-UP", {}],
  ] as const) {
    expect((await api.post("/api/changes", { id: name, project: id, ...more })).status).toBe(201);
    await keep("workflow-step", {
      at: daysAgo(0.01),
      duration: 60,
      change: name,
      workflow: "Trial",
      step: "a",
      label: "A",
      repository: "github.com/acme/trials",
    });
    if (name === "TRIAL-1") expect((await api.patch(`/api/changes/${name}`, { score: 7 })).status).toBe(200);
    expect((await api.post(`/api/changes/${name}/cancel`, {})).status).toBe(200);
  }
  const { changes, facts } = (await api.get(`/api/projects/${id}/insights/costs?days=7`)).body;
  type Shown = { id: string; counted?: boolean; trial?: object };
  const shown = changes.map((each: Shown) => [each.id, each.counted, each.trial]);
  expect(shown).toHaveLength(3);
  expect(shown).toContainEqual(["TRIAL-1", undefined, { ...trial, counted: true }]);
  expect(shown).toContainEqual(["TRIAL-2", undefined, { ...trial, approach: "low", counted: true }]);
  expect(shown).toContainEqual(["GIVEN-UP", undefined, undefined]);
  const scores = facts.filter((fact: { measure: string }) => fact.measure === "score");
  expect(scores).toEqual([
    {
      measure: "score",
      at: expect.any(String),
      value: 7,
      change: changes.findIndex((each: Shown) => each.id === "TRIAL-1"),
    },
  ]);
}, 60_000);

const SHIPPED = [
  "ci-duration.query.md",
  "review-rounds.query.md",
  "time-per-command.query.md",
  "time-per-step.query.md",
  "tokens-per-change.query.md",
];
type Point = { x: string; value: number | null; series?: string; more?: object };
type Query = {
  id: string;
  state: string;
  problem?: string;
  revision: string;
  approvedContent?: string;
  points?: Point[];
};

test("a query script draws a graph once the user approved it, and says why when it does not", async () => {
  const id = await project("Queries", "https://github.com/acme/queries.git");
  const ours = { repository: "github.com/acme/queries" };
  await keep(
    "command",
    command(1, "make", 10, ours),
    command(40, "make", 99, ours),
    command(1, "make", 5000, { repository: "github.com/acme/else" }),
  );
  const script = (path: string, body: string, fields = "input: command"): Promise<void> =>
    mkdir(join(inFolder(id), "queries"), { recursive: true }).then(() =>
      writeFile(
        join(inFolder(id), "queries", `${path}.query.md`),
        `---\nlabel: ${path}\n${fields}\n---\n${body}\n`,
      ),
    );
  const ran = join(corvi.root(), "ran.txt");
  const point = `echo '{"x":"a","value":1.5,"series":"s","runs":3,"note":"n"}'; echo '{"x":"b","value":null}'`;
  await script("counted", `echo run >> '${ran}'\nwc -l | tr -d ' ' >> '${ran}'\n${point}`);
  await script("missing", "true", "input: command\nneeds: [no-such-program, sh]");
  // One that only the workspace's own PATH has.
  await corvi.write("tools/only-here", '#!/bin/sh\ncat > /dev/null\necho \'{"x":"a","value":1}\'\n');
  await chmod(join(corvi.root(), "tools", "only-here"), 0o755);
  const PATH = `${join(corvi.root(), "tools")}:${process.env.PATH}`;
  const saved = await api.put("/api/settings", {
    workspaces: [{ id: "default", name: "Default workspace", settings: { env: { PATH } } }],
  });
  expect(saved.status).toBe(200);
  await script("own", "only-here", "input: command\nneeds: [only-here]");
  await script("huge", `echo '{"x":"a","value":1e308}'`);
  await script("failing", "echo first; echo 'it broke' >&2; exit 3");
  await script("prose", `${point}\necho hello`);
  await script("silent", "true");
  await script("endless", "yes '{}'");
  await script(
    "crowded",
    `for s in 1 2 3 4 5 6 7 8 9; do echo "{\\"x\\":\\"a\\",\\"value\\":1,\\"series\\":\\"$s\\"}"; done`,
  );
  await script("other", `#!/usr/bin/env -S sed -nf\n1s/.*/{"x":"a","value":2}/p`);
  await script("bad", "true", "input: nothing");
  await script("off", "true", "input: command\nenabled: false");
  await corvi.write(
    "workspaces/default/shared.query.md",
    `---\nlabel: shared\ninput: ci-run\nshow: bar\n---\n${point}\n`,
  );

  // A new workspace has those that Corvi ships.
  const all = async (project = id): Promise<Query[]> =>
    ((await api.get(`/api/projects/${project}/insights`)).body.queries as Query[]).filter(
      (query) => !SHIPPED.some((file) => query.id === `workspace:${file}`),
    );
  const one = async (name: string): Promise<Query> => {
    const found = (await all()).find((query) => query.id === name);
    if (found === undefined) throw new Error(`no query ${name}`);
    return found;
  };
  const named = (name: string): string => `project:queries/${name}.query.md`;
  const approve = async (query: Query): Promise<void> => {
    const answer = await api.post(
      `/api/projects/${id}/insights/queries/${encodeURIComponent(query.id)}/approve`,
      { revision: query.revision },
    );
    expect(answer.status).toBe(200);
  };

  const before = await all();
  const states = Object.fromEntries(before.map(({ id: key, state }) => [key, state]));
  expect(states).toEqual({
    [named("bad")]: "wrong",
    ...Object.fromEntries(
      ["counted", "crowded", "endless", "failing", "huge", "missing", "other", "own", "prose", "silent"].map(
        (name) => [named(name), "approval"],
      ),
    ),
    "workspace:shared.query.md": "approval",
  });
  expect(existsSync(ran)).toBe(false);
  for (const query of before) if (query.state === "approval") await approve(query);

  const done = await poll(
    () => all(),
    (queries) => queries.every((query) => query.state !== "running"),
  );
  const state = Object.fromEntries(done.map((query) => [query.id, query]));
  expect(state[named("counted")]).toMatchObject({
    state: "ready",
    points: [
      { x: "a", value: 1.5, series: "s", more: { runs: "3", note: "n" } },
      { x: "b", value: null },
    ],
  });
  expect(state[named("missing")]).toMatchObject({ state: "needs", problem: "no-such-program" });
  expect(state[named("own")]).toMatchObject({ state: "ready", points: [{ x: "a", value: 1 }] });
  expect(state[named("huge")]).toMatchObject({
    state: "wrong",
    problem: expect.stringContaining("too large"),
  });
  expect(state[named("failing")]).toMatchObject({
    state: "failed",
    problem: expect.stringMatching(/code 3.*it broke/s),
  });
  expect(state[named("prose")]).toMatchObject({ state: "wrong", problem: expect.stringContaining("Line 3") });
  expect(state[named("silent")]).toMatchObject({ state: "empty" });
  // Its output has an end, whatever it prints.
  // It is told that it may not write more. Killed for it, it would be a crash (153) that the system reports.
  expect(state[named("endless")]).toMatchObject({
    state: "failed",
    problem: expect.stringContaining("ended with code 1."),
  });
  expect(state[named("crowded")]).toMatchObject({
    state: "wrong",
    problem: expect.stringContaining("8 series"),
  });
  expect(state[named("other")]).toMatchObject({ state: "ready", points: [{ x: "a", value: 2 }] });
  expect(state["workspace:shared.query.md"]).toMatchObject({ state: "ready", source: "workspace" });

  // It got the one record of this project in its period, and ran once.
  await all();
  expect(await readFile(ran, "utf8")).toBe("run\n1\n");

  // Another text is another approval, and what was approved is shown beside it.
  await script("counted", `echo again >> '${ran}'\n${point}`);
  const changed = await one(named("counted"));
  expect(changed).toMatchObject({ state: "approval", approvedContent: expect.stringContaining("echo run") });
  const stale = await api.post(
    `/api/projects/${id}/insights/queries/${encodeURIComponent(changed.id)}/approve`,
    { revision: before.find((query) => query.id === changed.id)?.revision },
  );
  expect(stale.status).toBe(409);
  expect(await readFile(ran, "utf8")).toBe("run\n1\n");
  await approve(changed);
  await poll(
    () => one(named("counted")),
    (query) => query.state === "ready",
  );
  expect(await readFile(ran, "utf8")).toBe("run\n1\nagain\n");

  // One of the project hides that of the workspace with the same path, also when it is off.
  await writeFile(
    join(inFolder(id), "shared.query.md"),
    "---\nlabel: ours\ninput: command\nenabled: false\n---\ntrue\n",
  );
  expect((await all()).map((query) => query.id)).not.toContain("workspace:shared.query.md");

  // One of the workspace is approved for all of its projects.
  const other = await project("Beside", "https://github.com/acme/beside.git");
  const theirs = await all(other);
  expect(theirs.map((query) => query.id)).toEqual(["workspace:shared.query.md"]);
  expect(theirs[0]?.state).not.toBe("approval");
}, 90_000);

test("a workspace without the queries that Corvi ships is offered them", async () => {
  const id = await project("Offered", "https://github.com/acme/offered.git");
  const insights = async (): Promise<{ queries: Query[]; offered: { file: string; label: string }[] }> =>
    (await api.get(`/api/projects/${id}/insights`)).body;
  const files = SHIPPED;
  const root = { _tag: "workspace", workspace: "default" };
  // A new workspace has them.
  expect((await insights()).offered).toEqual([]);
  for (const file of files) await rm(join(corvi.root(), "workspaces", "default", file));
  expect((await insights()).offered.map(({ file }) => file).sort()).toEqual(files);
  const close = async (archived: boolean): Promise<void> => {
    expect((await api.patch(`/api/projects/${id}`, { archived })).status).toBe(200);
  };
  await close(true);
  expect((await insights()).offered).toEqual([]);
  await close(false);

  // One of the project's own is as good.
  await corvi.write(
    `projects/default/${id}/graphs/${files[0]}`,
    "---\nlabel: Ours\ninput: ci-run\n---\ntrue\n",
  );
  expect((await insights()).offered.map(({ file }) => file)).toEqual(files.slice(1));
  for (const file of files.slice(1))
    expect((await api.post("/api/config/builtins", { root, file })).status).toBe(200);
  const now = await insights();
  expect(now.offered).toEqual([]);
  expect(now.queries.find((query) => query.id === `workspace:${files[1]}`)?.state).toBe("approval");

  await rm(join(corvi.root(), "projects", "default", id, "graphs"), { recursive: true });
  expect((await api.post("/api/config/builtins", { root, file: files[0] })).status).toBe(200);
}, 60_000);

test("the queries that Corvi ships read the records", async () => {
  if (Bun.which("jq") === null) return;
  const id = await project("Shipped", "https://github.com/acme/shipped.git");
  const ours = { repository: "github.com/acme/shipped" };
  await keep(
    "command",
    command(1, "make", 10, ours),
    command(1, "make", 30, ours),
    command(1, "a + b", 9, ours),
  );
  await keep("ci-run", { at: daysAgo(2), duration: 60, outcome: "ok", workflow: "ci.yml", ...ours });
  const call = (change: string | undefined, days: number, model: string, more: object = {}): object => ({
    at: daysAgo(days),
    change,
    model,
    tokens: { input: 10, output: 2_000, cacheRead: 3_400_000, cacheWrite: 1_990 },
    ...ours,
    ...more,
  });
  await keep(
    "model-call",
    call("A", 3, "opus"),
    call("A", 2, "opus", { subagent: "workspace:reviewer" }),
    call("A", 2, "haiku", { tokens: { output: 5 } }),
    call("B", 1, "opus", { tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }),
    call("D", 5, "opus", { tokens: { output: 999_950 } }),
    call(undefined, 4, "opus", { model: undefined, tokens: { input: 7 } }),
  );
  const step = (change: string, days: number, name: string, duration: number, more: object = {}): object => ({
    at: daysAgo(days),
    change,
    workflow: "Feature",
    step: name.toLowerCase(),
    label: name,
    duration,
    outcome: "ok",
    ...ours,
    ...more,
  });
  await keep(
    "workflow-step",
    step("A", 5, "Build", 600),
    step("A", 4, "Review", 100, { result: "changes-requested" }),
    step("A", 3, "Review", 100, { result: "changes-requested-only-nits" }),
    step("A", 2, "Review", 130, { result: "approved", waited: 90 }),
    step("B", 1, "Review", 50, { result: "approved" }),
    // Left open when the change was completed, and one that was never reviewed.
    step("B", 1, "Build", 99_999, { outcome: "stopped" }),
    step("C", 1, "Build", 7_200, { result: "no-changes" }),
  );
  const all = async (): Promise<Query[]> =>
    ((await api.get(`/api/projects/${id}/insights`)).body.queries as Query[])
      .filter((query) => SHIPPED.some((file) => query.id === `workspace:${file}`))
      .sort((a, b) => (a.id < b.id ? 1 : -1));
  for (const query of await all())
    await api.post(`/api/projects/${id}/insights/queries/${encodeURIComponent(query.id)}/approve`, {
      revision: query.revision,
    });
  const done = await poll(all, (queries) => queries.every((query) => query.state !== "running"));
  const row = (x: string, series: string, value: number, more: object): Point => ({
    x,
    series,
    value,
    more,
  });
  expect(done.map(({ id: key, state, points }) => [key, state, points])).toEqual([
    [
      "workspace:tokens-per-change.query.md",
      "ready",
      [
        row("B", "opus", 2, { input: "1", output: "1", "from cache": "0", subagents: "–" }),
        row("A", "opus", 6_808_000, {
          input: "4k",
          output: "4k",
          "from cache": "6.8M",
          subagents: "3.4M",
        }),
        row("A", "haiku", 5, { input: "–", output: "5", "from cache": "–", subagents: "–" }),
        row("no change", "not known", 7, { input: "7", output: "–", "from cache": "–", subagents: "–" }),
        row("D", "opus", 999_950, { input: "–", output: "1M", "from cache": "–", subagents: "–" }),
      ],
    ],
    [
      "workspace:time-per-step.query.md",
      "ready",
      [
        row("Build", "Feature", 7_200, { times: "2", "in all": "2.2h", waited: "–" }),
        row("Review", "Feature", 100, { times: "4", "in all": "6m", waited: "2m" }),
      ],
    ],
    [
      "workspace:time-per-command.query.md",
      "ready",
      [{ x: daysAgo(1).slice(0, 10), value: 30, series: "make", more: { runs: "2" } }],
    ],
    [
      "workspace:review-rounds.query.md",
      "ready",
      [
        { x: "A", value: 2, more: { reviews: "3", workflow: "Feature" } },
        { x: "B", value: 0, more: { reviews: "1", workflow: "Feature" } },
      ],
    ],
    [
      "workspace:ci-duration.query.md",
      "ready",
      [{ x: daysAgo(2).slice(0, 10), value: 60, series: "ci.yml", more: { runs: "1" } }],
    ],
  ]);
}, 60_000);
