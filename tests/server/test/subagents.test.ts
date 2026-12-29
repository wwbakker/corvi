/** Subagents: started from a profile, sent messages, and waited for. The agents are stand-ins; the test
 * takes the messages and gives the replies, as a harness's relay does. */
import { expect, test } from "bun:test";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { corviIn } from "../src/cli.ts";
import { suite } from "../src/suite.ts";
import {
  agentIn,
  type AgentRun,
  reporterIn,
  shellEnv,
  standInAgents,
  type Windows,
  windowsOf,
} from "../src/terminals.ts";

/** The profiles of the workspace: the fields of each file, and its body. */
const profiles: Readonly<Record<string, readonly [fields: readonly string[], body: string]>> = {
  checker: [["label: Checker", "harness: pi"], "Check {id}, {title}.\n\n{prompt}"],
  fixed: [["label: Fixed", "harness: pi"], "Be brief."],
  later: [["label: Later", "harness: pi", "phases: [Implementation]"], "Later."],
  resting: [["label: Resting", "harness: pi", "enabled: false"], "Rest."],
  typed: [["label: Typed", "harness: claude", "model: opus", "effort: high"], "Be brief."],
  wrong: [["harness: pi"], "It has no label."],
};

const corvi = suite("suite-subagents", {
  // How long an ask for the next message, or for a reply, is held open; and how long an agent may wait
  // before its reply is missed.
  env: { ...shellEnv, CORVI_SUBAGENT_POLL_MS: "1500", CORVI_REPLY_OVERDUE_MS: "300" },
  before: async (root) => {
    await standInAgents(root);
    const folder = join(root, "workspaces", "default", "subagents");
    await mkdir(folder, { recursive: true });
    for (const [name, [fields, body]] of Object.entries(profiles))
      await writeFile(join(folder, `${name}.subagent.md`), ["---", ...fields, "---", body, ""].join("\n"));
  },
});
const { api } = corvi;
const cli = corviIn(corvi.root);

type Instance = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Calls = {
  readonly show: () => Promise<Instance>;
  readonly next: (after?: number) => Promise<Instance>;
  readonly send: (text: string, headers?: Record<string, string>) => Promise<Answer>;
  readonly turn: (text: string, more?: object, headers?: Record<string, string>) => Promise<Answer>;
  readonly result: (turn?: number) => Promise<Answer>;
  readonly open: () => Promise<Answer>;
  readonly close: () => Promise<Answer>;
  readonly get: (what: string) => Promise<Answer>;
};
type Started = Calls & {
  readonly id: string;
  /** What making it answered. */
  readonly created: Instance;
  readonly run: AgentRun;
  readonly report: ReturnType<typeof reporterIn>;
};
type Change = {
  readonly dir: string;
  readonly path: string;
  readonly windows: Windows;
  readonly list: () => Promise<Instance[]>;
  readonly create: (body: object, headers?: Record<string, string>) => Promise<Answer>;
  /** Make a subagent and wait until its agent runs. */
  readonly start: (profile: string, prompt?: string) => Promise<Started>;
  readonly await: (query: string) => Promise<Instance>;
  readonly of: (subagent: string) => Calls;
};

/** A change of the test's own, and the calls about its subagents. */
const change = async (id: string): Promise<Change> => {
  const made = await api.post("/api/changes", { id, title: `About ${id}`, state: "Ideation" });
  expect(made.status).toBe(201);
  const path = `/api/changes/${id}/subagents`;
  const of = (subagent: string): Calls => {
    const own = `${path}/${subagent}`;
    return {
      show: async () => (await api.get(own)).body,
      next: async (after?: number) =>
        (await api.get(`${own}/next${after === undefined ? "" : `?after=${after}`}`)).body,
      send: (text: string, headers = {}) => api.post(`${own}/messages`, { text }, { headers }),
      turn: (text: string, more: object = {}, headers = {}) =>
        api.post(`${own}/turn`, { text, ...more }, { headers }),
      result: (turn?: number) => api.get(`${own}/result${turn === undefined ? "" : `?turn=${turn}`}`),
      open: () => api.post(`${own}/open`),
      close: () => api.post(`${own}/close`),
      get: (what: string) => api.get(`${own}/${what}`),
    };
  };
  return {
    dir: made.body.changeDir as string,
    path,
    windows: windowsOf(api, `changes/${id}`),
    list: async () => (await api.get(path)).body.instances,
    create: (body: object, headers = {}) => api.post(path, body, { headers }),
    start: async (profile: string, prompt?: string) => {
      const created = await api.post(path, { profile, ...(prompt === undefined ? {} : { prompt }) });
      expect(created.status).toBe(201);
      const { id: subagent, harness, paneId } = created.body;
      const run = await agentIn(corvi.root(), harness, paneId);
      return {
        id: subagent as string,
        created: created.body,
        run,
        report: reporterIn(corvi.root(), run.env),
        ...of(subagent),
      };
    },
    await: async (query: string) => (await api.get(`${path}/await?${query}`)).body,
    of,
  };
};

test("profiles are files with a body; one that is off, not for this phase or wrong is not offered", async () => {
  await change("PROFILES");
  const { body } = await api.get("/api/changes/PROFILES/subagent-profiles");
  expect(body.profiles).toMatchObject([
    {
      key: "workspace:subagents/checker",
      source: "workspace",
      label: "Checker",
      harness: "pi",
      body: "Check {id}, {title}.\n\n{prompt}",
    },
    { key: "workspace:subagents/fixed" },
    { key: "workspace:subagents/typed", harness: "claude", model: "opus", effort: "high" },
  ]);
  expect(body.skipped).toMatchObject([{ key: "workspace:subagents/wrong" }]);
  expect(body.skipped[0].reasons).toHaveLength(1);
});

test("a subagent starts in the background, with a folder of its own and a first message", async () => {
  const { start, windows, dir, list, of } = await change("START");
  const shell = await windows.open();
  const { id, created, run } = await start("checker", "Look at the parser.");
  expect(id).toStartWith("checker-");
  expect(created).toMatchObject({
    changeId: "START",
    profile: "workspace:subagents/checker",
    label: "Checker",
    harness: "pi",
    presence: "attached",
    activity: "idle",
    interrupted: false,
    awaitingReply: false,
    messages: [{ number: 1, role: "orchestrator", body: "Check START, About START.\n\nLook at the parser." }],
  });
  expect(run).toMatchObject({
    args: ["--session-id", id, "--name", "Checker"],
    cwd: join(dir, "subagents", id),
  });
  expect(run.env).toMatchObject({ CORVI_CHANGE_ID: "START", CORVI_SUBAGENT_ID: id });
  expect(await windows.list()).toMatchObject([
    { id: shell.id, active: true },
    { id: created.windowId, active: false, label: "Checker" },
  ]);
  expect(await corvi.json("changes", "START", "subagents", id, "session.json")).toMatchObject({
    id,
    harness: "pi",
    createdBy: "orchestrator",
  });
  const message = await corvi.file("changes", "START", "subagents", id, "001-orchestrator.md");
  expect(message).toStartWith("---\nfrom: orchestrator\nat: ");
  expect(message).toEndWith("\n---\nCheck START, About START.\n\nLook at the parser.\n");
  expect((await list()).map((one: { id: string }) => one.id)).toEqual([id]);
  await until(async () => (await of(id).get("screen")).body.screen?.[0], "pi is ready");
});

test("a task is added to a profile that has no place for it, and without one the agent is told to wait", async () => {
  const { start } = await change("TASK");
  const first = async (profile: string, prompt?: string): Promise<string> =>
    (await start(profile, prompt)).created.messages[0].body;
  expect(await first("fixed", "Use {braces}.")).toBe("Be brief.\n\n## Task\n\nUse {braces}.");
  expect(await first("fixed")).toBe("Be brief.");
  expect(await first("checker")).toBe("Check TASK, About TASK.\n\nPlease await your initial instructions.");
});

test("the relay takes a message once, and its reply answers that message", async () => {
  const { start, await: wait } = await change("RELAY");
  const { id, next, turn, send, show, result, report } = await start("checker", "One.");
  expect(await next()).toMatchObject({ status: "message", message: { number: 1, role: "orchestrator" } });
  await report("working", "--name", "pi");
  expect(await show()).toMatchObject({ activity: "working", pane: { status: "working" } });
  expect((await result(1)).body).toBeNull();
  const replied = await turn("Found it.", { inReplyTo: 1 });
  expect(replied.status).toBe(201);
  expect(replied.body).toMatchObject({ number: 2, role: "subagent", body: "Found it.", inReplyTo: 1 });
  expect(await wait(`id=${id}&wait=0`)).toMatchObject({
    status: "ready",
    outcomes: [{ id, status: "ready", reason: "replied", turn: 1, reply: 2 }],
  });
  expect((await result()).body).toMatchObject({ number: 2, body: "Found it." });
  // Whatever an agent calls its pane, its reply can be read again.
  const strange = await start("checker", "Odd.");
  expect((await strange.turn("Done.", { inReplyTo: 1, pane: "a\n---é" })).status).toBeLessThan(500);
  expect((await strange.show()).id).toBe(strange.id);
  // Nothing new: the ask is held open, then answered with nothing.
  expect(await next(1)).toEqual({ status: "none" });
  expect((await send("Two.")).body).toMatchObject({ number: 3, role: "orchestrator", body: "Two." });
  for (const text of ["", " \n"]) expect((await send(text)).status).toBe(400);
  // While a message waits, an earlier reply is not an answer to it.
  expect((await wait(`id=${id}&wait=0`)).status).toBe("timeout");
  expect((await wait(`id=${id}&turn=1&wait=0`)).status).toBe("ready");
  expect(await next(1)).toMatchObject({ status: "message", message: { number: 3 } });
  expect((await corvi.file("changes", "RELAY", "subagents", id, "002-subagent.md")).split("\n")).toContain(
    "in_reply_to: 1",
  );
});

test("a message sent, a reply given and a subagent made with the same key count once", async () => {
  const { start, create, list, path } = await change("KEYS");
  const { show, send, next, turn } = await start("checker", "One.");
  const key = { "idempotency-key": "once" };
  await next();
  const replies = [await turn("Done.", { inReplyTo: 1 }, key), await turn("Done.", { inReplyTo: 1 }, key)];
  expect(replies.map((reply) => reply.body.number)).toEqual([2, 2]);
  const sent = await Promise.all([1, 2].map(() => send("Two.", { "idempotency-key": "again" })));
  expect(sent.map((message) => message.body.number)).toEqual([3, 3]);
  expect((await show()).messages).toHaveLength(3);
  const made = [await create({ profile: "checker" }, key), await create({ profile: "checker" }, key)];
  expect(made.map((one) => one.status)).toEqual([201, 201]);
  expect(made[1]?.body.id).toBe(made[0]?.body.id);
  expect(await list()).toHaveLength(2);
  expect(await readdir(join(corvi.root(), path.replace("/api/", "")))).toHaveLength(2);
});

test("a wait and an ask for the next message are answered when it comes", async () => {
  const { start, path, await: wait } = await change("PARK");
  const { id, next, turn, send } = await start("checker", "One.");
  await next();
  const [answered] = await Promise.all([wait(`id=${id}`), turn("Here.", { inReplyTo: 1 })]);
  expect(answered).toMatchObject({ status: "ready", outcomes: [{ id, reply: 2 }] });
  const [message] = await Promise.all([next(1), send("Two.")]);
  expect(message).toMatchObject({ status: "message", message: { number: 3, body: "Two." } });
  // Nothing happens: the wait ends by itself, and says how the subagent stands.
  expect(await wait(`id=${id}`)).toMatchObject({
    status: "timeout",
    subagents: [{ id, presence: "attached", activity: "working" }],
  });
  for (const query of ["wait=soon", `id=${id}&turn=x`, `id=${id}&turn=99`, "turn=1&all=1"])
    expect({ query, status: (await api.get(`${path}/await?${query}`)).status }).toEqual({
      query,
      status: 400,
    });
  expect((await api.get(`${path}/await?id=none`)).status).toBe(404);
});

test("a wait is for any subagent, or for all", async () => {
  const { start, await: wait } = await change("MANY");
  const [one, two] = [await start("checker", "One."), await start("checker", "Two.")];
  await one.next();
  await two.next();
  await one.turn("First.", { inReplyTo: 1 });
  const any = await wait("wait=0");
  expect(any.status).toBe("ready");
  expect(any.outcomes.map((outcome: { id: string }) => outcome.id)).toEqual([one.id]);
  expect((await wait("all=1&wait=0")).status).toBe("timeout");
  await two.turn("Out of credit.", { inReplyTo: 1, failed: "usage limit" });
  const all = await wait("all=1&wait=0");
  expect(all.status).toBe("failed");
  expect(all.outcomes).toMatchObject([
    { id: one.id, status: "ready" },
    { id: two.id, status: "failed", failed: "usage limit" },
  ]);
  expect((await two.show()).failed).toBe("usage limit");
});

test("a subagent whose window is closed is lost, and a message brings it back", async () => {
  const { start, windows, await: wait } = await change("LOST");
  const { id, next, turn, close, send, show, created } = await start("checker", "One.");
  await next();
  const [parked] = await Promise.all([wait(`id=${id}`), windows.act("close", { window: created.windowId })]);
  // It was working on a message, which nobody will answer now.
  expect(parked).toMatchObject({ status: "interrupted", outcomes: [{ id, turn: 1 }] });
  expect(await next()).toEqual({ status: "interrupted" });
  expect(await show()).toMatchObject({ presence: "detached", interrupted: true });
  expect((await send("Go on.")).status).toBe(201);
  const again = await show();
  expect(again).toMatchObject({ presence: "attached", interrupted: false });
  expect(again.paneId).not.toBe(created.paneId);
  const run = await agentIn(corvi.root(), "pi", again.paneId);
  expect(run.args.slice(0, 2)).toEqual(["--session-id", id]);
  expect(await next(1)).toMatchObject({ status: "message", message: { body: "Go on." } });
  await turn("Went on.", { inReplyTo: 2 });
  expect((await close()).status).toBe(200);
  expect((await show()).presence).toBe("detached");
  expect(await windows.list()).toEqual([]);
  expect((await send("And again.")).status).toBe(201);
  expect((await close()).status).toBe(200);
  expect((await wait(`id=${id}&wait=0`)).status).toBe("lost");
});

test("opening a subagent shows its window, or starts it again", async () => {
  const { start, windows } = await change("OPEN");
  await windows.open();
  const { open, close, created } = await start("checker", "One.");
  expect((await open()).body).toMatchObject({ windowId: created.windowId });
  expect((await windows.list()).find((window) => window.active)?.id).toBe(created.windowId);
  await close();
  const reopened = (await open()).body;
  expect(reopened).toMatchObject({ presence: "attached" });
  expect(reopened.windowId).not.toBe(created.windowId);
  expect((await windows.list()).find((window) => window.active)?.id).toBe(reopened.windowId);
});

test("claude starts on its first message, and later ones are typed into it one at a time", async () => {
  const { start, await: wait } = await change("TYPED");
  const { id, run, report, send, turn, show, close, open } = await start("typed", "Go.");
  const session = run.args[1] as string;
  expect(session).toMatch(/^[0-9a-f-]{36}$/);
  expect(run.args).toEqual([
    "--session-id",
    session,
    "--model",
    "opus",
    "--effort",
    "high",
    "--",
    "Be brief.\n\n## Task\n\nGo.",
  ]);
  await report("working", "--name", "claude");
  await send("Second,\nin two lines.");
  await send("Third.");
  await show();
  expect(await run.typed()).toBe("");
  // The reply does not say which message it answers: it is the one that was being worked on.
  await report("waiting", "--name", "claude", "--reason", "done");
  expect((await turn("Did it.")).body).toMatchObject({ inReplyTo: 1 });
  const second = "\x15\x1b[200~Second,\nin two lines.\x1b[201~\r";
  await until(run.typed, second);
  await report("working", "--name", "claude");
  await report("waiting", "--name", "claude", "--reason", "done");
  expect((await turn("Second done.")).body).toMatchObject({ inReplyTo: 2 });
  await until(run.typed, `${second}\x15\x1b[200~Third.\x1b[201~\r`);
  await report("waiting", "--name", "claude", "--reason", "done");
  await turn("Third done.");
  expect((await wait(`id=${id}&wait=0`)).outcomes).toMatchObject([{ status: "ready", turn: 3 }]);
  // The window is closed and opened: the same session goes on.
  await close();
  await open();
  const again = await agentIn(corvi.root(), "claude", (await show()).paneId);
  expect(again.args.slice(0, 2)).toEqual(["--resume", session]);
});

test("nothing is typed into a claude that waits for an answer to a question of its own", async () => {
  const { start } = await change("BLOCKED");
  const { run, report, send, turn, show } = await start("typed", "Go.");
  await report("working", "--name", "claude");
  await turn("Did it.");
  await report("waiting", "--name", "claude", "--reason", "input", "--blocked", "--message", "Allow Bash?");
  expect((await send("Next.")).status).toBe(201);
  expect(await show()).toMatchObject({ pane: { status: "waiting", blocked: true, message: "Allow Bash?" } });
  expect(await run.typed()).toBe("");
  await report("waiting", "--name", "claude", "--reason", "done");
  await until(run.typed, "\x15\x1b[200~Next.\x1b[201~\r");
});

test("an answer after a failure takes the place of the failure, and what the user asked answers nobody", async () => {
  const { start, await: wait } = await change("LIMIT");
  const { id, report, turn, result } = await start("typed", "Go.");
  await turn("Limit reached.", { failed: "Limit reached." });
  expect((await wait(`id=${id}&turn=1&wait=0`)).status).toBe("failed");
  // It goes on by itself: its answer is waited for again.
  await report("working", "--name", "claude");
  expect((await wait(`id=${id}&turn=1&wait=0`)).status).toBe("timeout");
  expect((await turn("The review.")).body.inReplyTo).toBe(1);
  expect((await wait(`id=${id}&turn=1&wait=0`)).outcomes).toMatchObject([{ status: "ready", reply: 3 }]);
  expect((await result(1)).body.body).toBe("The review.");
  expect((await turn("You're welcome.")).body.inReplyTo).toBeUndefined();
});

test("an agent that waits while its reply is due is named, with whether it asks something", async () => {
  const { start, await: wait } = await change("DUE");
  const { id, next, report, show } = await start("checker", "One.");
  await next();
  await report("waiting", "--name", "pi", "--reason", "input", "--blocked", "--message", "Allow?");
  expect(await wait(`id=${id}&wait=0`)).toMatchObject({
    status: "timeout",
    overdue: [{ id, turn: 1, blocked: true }],
  });
  await report("working", "--name", "pi");
  expect((await show()).replyOverdue).toBeUndefined();
  await report("waiting", "--name", "pi", "--reason", "done");
  await waitFor("the reply to be missed", async () => (await show()).replyOverdue !== undefined);
  expect((await show()).replyOverdue).toMatchObject({ turn: 1, waitingSince: expect.any(String) });
});

test("an agent's own commands take a message and hand in the reply", async () => {
  const { start } = await change("COMMAND");
  const { id, run, result } = await start("checker", "One.");
  const env = { CORVI_CHANGE_ID: "COMMAND", CORVI_SUBAGENT_ID: id };
  const subagent = (...args: string[]): ReturnType<typeof cli> =>
    cli(["subagent", ...args], { env, cwd: run.cwd });
  const next = await subagent("next", "--subagent", id, "--json");
  expect(next.code).toBe(0);
  expect(JSON.parse(next.out)).toMatchObject({ status: "message", message: { number: 1 } });
  // A reply that begins like an option follows `--`.
  const turn = await subagent(
    ...["turn", "--subagent", id, "--in-reply-to", "1", "--idempotency-key", "k", "--json"],
    ...["--", "--fine, ship it"],
  );
  expect(turn.code).toBe(0);
  expect(JSON.parse(turn.out)).toMatchObject({ number: 2, inReplyTo: 1 });
  expect((await result(1)).body.body).toBe("--fine, ship it");
  const read = await subagent("result", id, "--turn", "1", "--json");
  expect(JSON.parse(read.out)).toMatchObject({ body: "--fine, ship it" });
  const awaited = await subagent("await", id, "--json");
  expect(awaited.code).toBe(0);
  expect(JSON.parse(awaited.out)).toMatchObject({ status: "ready" });
});

test("a subagent follows the files that it was made from when they move", async () => {
  const folder = "workspaces/default";
  await corvi.write(`${folder}/harnesses/own.harness.md`, "---\nlabel: Own\nharness: pi\n---\n");
  await corvi.write(
    `${folder}/subagents/moving.subagent.md`,
    "---\nlabel: Moving\nharness: pi\nbasedOnHarnessProfile: own\n---\nBe quick.\n",
  );
  const { start } = await change("MOVES");
  const { id, show, created } = await start("moving");
  expect(created).toMatchObject({
    profile: "workspace:subagents/moving",
    harnessProfileKey: "workspace:harnesses/own",
  });
  const move = async (from: string, to: string): Promise<void> => {
    const query = new URLSearchParams({ root: "workspace", workspace: "default", from, to });
    const { references } = (await api.get(`/api/config/references?${query}`)).body;
    expect(references.filter(({ holder }: { holder: string }) => holder === "instance")).toHaveLength(1);
    expect(JSON.stringify(references)).toContain(id);
    const root = { _tag: "workspace", workspace: "default" };
    expect((await api.post("/api/config/move", { root, from, to, rewrite: true })).status).toBe(200);
  };
  await move("harnesses/own.harness.md", "harnesses/mine.harness.md");
  await move("subagents/moving.subagent.md", "subagents/moved.subagent.md");
  expect(await show()).toMatchObject({
    profile: "workspace:subagents/moved",
    harnessProfileKey: "workspace:harnesses/mine",
  });
});

test("a subagent that cannot be made or found is refused", async () => {
  const { create, path, list } = await change("REFUSED");
  for (const body of [{ profile: "nobody" }, { profile: "resting" }, { profile: "later" }, {}])
    expect({ body, status: (await create(body)).status }).toEqual({ body, status: 400 });
  expect(await list()).toEqual([]);
  for (const what of ["", "/next", "/result", "/screen"])
    expect((await api.get(`${path}/nobody${what}`)).status).toBe(404);
  expect((await api.post(`${path}/nobody/messages`, { text: "x" })).status).toBe(404);
  expect((await api.get("/api/changes/NOWHERE/subagents")).status).toBe(404);
  const { id, result, turn } = await (await change("REFUSED-2")).start("checker", "One.");
  for (const turnOf of ["0", "x"])
    expect((await api.get(`/api/changes/REFUSED-2/subagents/${id}/result?turn=${turnOf}`)).status).toBe(400);
  expect((await result(9)).status).toBe(400);
  // A reply to a message that was never handed over is kept, and settles nothing.
  expect((await turn("Early.", { inReplyTo: 1 })).status).toBe(201);
  expect((await api.get(`/api/changes/REFUSED-2/subagents/await?id=${id}&wait=0`)).body.status).toBe(
    "timeout",
  );
  const working = async (): Promise<number> => (await api.get("/api/power")).body.agents.length;
  const before = await working();
  expect((await api.post("/api/changes/REFUSED-2/cancel", {})).status).toBe(200);
  expect((await api.post("/api/changes/REFUSED-2/subagents", { profile: "checker" })).status).toBe(400);
  // They are over: nothing lists them, nor waits for them before the computer is powered off.
  expect((await api.get("/api/changes/REFUSED-2/subagents")).body).toEqual({ instances: [] });
  expect(await working()).toBe(before - 1);
  // Its folder went to the archive with what was said.
  expect(await corvi.file("changes-archive", "REFUSED-2", "subagents", id, "002-subagent.md")).toContain(
    "Early.",
  );
});

test("a subagent and its conversation outlive the server", async () => {
  const { start, await: wait } = await change("LIVES");
  const { id, next, turn, created } = await start("checker", "One.");
  await next();
  await corvi.restart();
  const after = (await api.get(`/api/changes/LIVES/subagents/${id}`)).body;
  expect(after).toMatchObject({ presence: "attached", activity: "working", paneId: created.paneId });
  expect((await turn("Still here.", { inReplyTo: 1 })).status).toBe(201);
  expect((await wait(`id=${id}&wait=0`)).status).toBe("ready");
});
