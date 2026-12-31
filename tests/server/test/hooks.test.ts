import { afterAll, expect, test } from "bun:test";
import {
  appendFile,
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import { type Agent, processes, startAgent } from "../src/agent-hooks.ts";
import { corvi, hookCommand } from "../src/under-test.ts";

/** What Corvi runs inside Claude Code and Antigravity: hooks that note what the agent does, and a reporter that tells
 * the server. */
const root = await testTempDir("agent-hooks");
afterAll(() => rm(root, { recursive: true, force: true }));

const jsonl = (...entries: readonly unknown[]): string =>
  entries.map((it) => `${JSON.stringify(it)}\n`).join("");

const transcript = async (name: string, ...entries: readonly unknown[]): Promise<string> => {
  const path = join(root, `${name}.jsonl`);
  await writeFile(path, jsonl(...entries));
  return path;
};

const said = (text: string, uuid?: string): unknown => ({
  type: "assistant",
  ...(uuid === undefined ? {} : { uuid }),
  message: { content: [{ type: "text", text }] },
});

const SUBAGENT = { CORVI_SUBAGENT_ID: "reviewer-1" };
const working = { status: "working", name: "claude" };
const prompt = {
  notification_type: "permission_prompt",
  message: "Claude needs your permission to use Bash",
};

test("a session is told in order, with its title and its answer, and cleared when Claude is gone", async () => {
  await using claude = await startAgent(root, "claude", "in-order");
  const path = await transcript("in-order", said("From the file."), {
    type: "ai-title",
    aiTitle: "Fix the build",
  });
  const one = { session_id: "s-1", transcript_path: path };
  const known = { name: "claude", sessionName: "Fix the build", agentSession: "s-1" };
  // Nothing is printed: Claude Code would give it to the model.
  expect(await claude.hook("SessionStart", one)).toBe("");
  expect(await claude.told(1)).toEqual([{ status: "waiting", ...known }]);
  await claude.hook("UserPromptSubmit", { session_id: "s-1", prompt: "go" });
  expect((await claude.told(2))[1]).toEqual({ status: "working", ...known });
  // A tool that ends is no news while it works.
  await claude.hook("PostToolUse", { session_id: "s-1" });
  await claude.hook("Stop", { ...one, last_assistant_message: "All done.\nDetails follow." });
  expect((await claude.told(3))[2]).toEqual({
    status: "waiting",
    reason: "done",
    ...known,
    message: "All done.",
  });
  // Without the answer in the event it is read from the transcript.
  await claude.hook("Stop", one);
  expect((await claude.told(4))[3]).toEqual({
    status: "waiting",
    reason: "done",
    ...known,
    message: "From the file.",
  });
  // It ends without saying so.
  await claude.end();
  expect((await claude.told(5)).slice(4)).toEqual([{ status: "clear" }]);
  await waitFor("its files to go", async () => (await claude.files()).length === 0);
  expect(await claude.log()).toEqual([]);
});

test("a question waits for the user, and a command that they allow makes it work again", async () => {
  await using claude = await startAgent(root, "claude", "question");
  await claude.hook("UserPromptSubmit");
  await claude.told(1);
  await claude.hook("Notification", prompt);
  const blocked = {
    status: "waiting",
    reason: "input",
    name: "claude",
    message: prompt.message,
    blocked: true,
  };
  expect((await claude.told(2))[1]).toEqual(blocked);
  // No hook says that it was allowed.
  await claude.startChild();
  expect((await claude.told(3))[2]).toEqual(working);
  await claude.endChild();
  // A reminder changes nothing, and neither does an event that Corvi does not know.
  await claude.hook("Notification", { notification_type: "idle_prompt", message: "Still there?" });
  await claude.hook("Whatever");
  await claude.hook("SessionEnd");
  expect((await claude.told(4)).slice(3)).toEqual([{ status: "clear" }]);
  await claude.end();
  await waitFor("its files to go", async () => (await claude.files()).length === 0);
  expect(claude.statuses()).toHaveLength(4);
});

test("work in the background keeps it working, but for the watch on an artifact", async () => {
  await using claude = await startAgent(root, "claude", "background");
  const suite = { id: "b1", type: "shell", status: "running", description: "Run the suite" };
  const watch = {
    id: "b2",
    type: "monitor",
    description: "live updates for artifact https://x (auto-armed on publish)",
  };
  await claude.hook("Stop", { last_assistant_message: "Started.", background_tasks: [suite, watch] });
  expect((await claude.told(1))[0]).toEqual({
    ...working,
    message: "Waiting on 1 background task: Run the suite",
  });
  await claude.hook("Stop", { last_assistant_message: "It passed.", background_tasks: [watch] });
  expect((await claude.told(2))[1]).toEqual({
    status: "waiting",
    reason: "done",
    name: "claude",
    message: "It passed.",
  });
  await claude.hook("StopFailure", { error: "rate_limit", last_assistant_message: "You've hit your limit" });
  expect((await claude.told(3))[2]).toEqual({
    status: "waiting",
    reason: "input",
    name: "claude",
    message: "You've hit your limit",
  });
});

test("a stopped session that something wakes is told as working before any hook runs", async () => {
  await using claude = await startAgent(root, "claude", "woken");
  const turn = (index: number): unknown => ({
    type: "user",
    message: { content: "…" },
    turnPosition: { turnIndex: index },
  });
  const path = await transcript("woken", turn(1), said("Done for now."));
  await claude.hook("Stop", { transcript_path: path });
  await claude.told(1);
  // The output of a command of Claude Code itself begins nothing, nor does a line that is not whole yet.
  const next = JSON.stringify(turn(2));
  await appendFile(
    path,
    jsonl({ type: "user", message: { content: "<command-name>/config" } }) + next.slice(0, 20),
  );
  await Bun.sleep(2_300);
  expect(claude.statuses()).toHaveLength(1);
  await appendFile(path, `${next.slice(20)}\n`);
  expect((await claude.told(2))[1]).toEqual(working);
  await appendFile(path, jsonl(said("Handled it.")));
  await claude.hook("Stop", { transcript_path: path });
  expect((await claude.told(3))[2]).toMatchObject({ reason: "done", message: "Handled it." });
  // A turn that began before the hook read the file counts too.
  await appendFile(path, jsonl(said("Again."), turn(3)));
  await claude.hook("Stop", { transcript_path: path });
  expect((await claude.told(5)).slice(3)).toEqual([expect.objectContaining({ message: "Again." }), working]);
});

test("a compaction leaves a session as it was, also that of one of Claude's own subagents", async () => {
  await using claude = await startAgent(root, "claude", "compacted");
  const compact = { source: "compact" };
  await claude.hook("UserPromptSubmit");
  await claude.told(1);
  await claude.hook("SessionStart", compact);
  // Room for the reporter, which looks four times a second, to tell what this wrote before the next hook writes over it.
  await Bun.sleep(600);
  const path = await transcript("compacted", said("Done for now."));
  await claude.hook("Stop", { transcript_path: path });
  const waiting = { status: "waiting", reason: "done", name: "claude", message: "Done for now." };
  expect(await claude.told(2)).toEqual([working, waiting]);
  // The user compacts it at the prompt. The summary has a place in the order of turns, and begins none.
  const position = { turnPosition: { promptIndex: 1, turnIndex: 2 } };
  const summary = { type: "user", isCompactSummary: true, message: { content: "Continued." }, ...position };
  await appendFile(path, jsonl({ type: "system", subtype: "compact_boundary" }, summary));
  await claude.hook("SessionStart", compact);
  // Room for the reporter to look in the transcript, which it does once a second.
  await Bun.sleep(2_300);
  expect(claude.statuses()).toHaveLength(2);
  await appendFile(path, jsonl({ type: "user", message: { content: "Go on." }, ...position }));
  expect((await claude.told(3))[2]).toEqual(working);
});

test("each turn of a subagent is told once, with why it failed", async () => {
  await using claude = await startAgent(root, "claude", "turns", SUBAGENT);
  const path = await transcript("turns", said("Old.", "a1"));
  const one = { session_id: "s1", transcript_path: path };
  await claude.hook("Stop", {
    ...one,
    last_assistant_message: "Started.",
    background_tasks: [{ description: "Tests" }],
  });
  await claude.hook("UserPromptSubmit", one);
  expect(claude.turns()).toEqual([]);
  await claude.hook("Stop", { ...one, last_assistant_message: "Looks good.\n\n--json is odd." });
  await claude.hook("StopFailure", { ...one, error: "rate_limit" });
  await claude.hook("StopFailure", { last_assistant_message: "You've hit your limit" });
  await claude.hook("Stop", { session_id: "s1", last_assistant_message: " " });
  expect(claude.turns()).toEqual([
    { key: "claude-stop-s1-a1", text: "Looks good.\n\n--json is odd." },
    { key: "claude-failure-s1-a1", text: "(the turn failed: rate_limit)", failed: "rate_limit" },
    {
      key: expect.stringMatching(/^claude-failure-.{8,}$/),
      text: "(the turn failed: You've hit your limit)",
      failed: "You've hit your limit",
    },
    { key: expect.stringMatching(/^claude-stop-.{8,}$/), text: "(the run ended without a reply)" },
  ]);
  expect(await claude.queued()).toEqual([]);
  expect(await claude.log()).toEqual([]);
});

test("a server that does not answer at first gets the turn from the hook, and one that refuses it is not asked again", async () => {
  await using claude = await startAgent(root, "claude", "retry", SUBAGENT);
  claude.refuse("turn", 1);
  await claude.hook("Stop", { last_assistant_message: "Looks good." });
  expect(claude.turns()).toEqual([expect.objectContaining({ text: "Looks good." })]);
  expect(claude.refused()).toEqual([...claude.turns()]);
  claude.refuse("turn", 1, 404);
  await claude.hook("Stop", { last_assistant_message: "For nobody." });
  expect(claude.turns()).toHaveLength(1);
  expect(await claude.queued()).toEqual([]);
  expect(await claude.log()).toEqual([
    expect.stringMatching(/ \[reviewer-1\] claude hook: Corvi refused the turn: .*not now/),
  ]);
});

/** Two turns that end while the server does not answer. */
const twoTurns = async (claude: Agent, name: string): Promise<void> => {
  const path = await transcript(name, said("Old.", "a1"));
  claude.refuse("turn", 1_000);
  await claude.hook("Stop", { session_id: "s", transcript_path: path, last_assistant_message: "First." });
  expect(await claude.queued()).toHaveLength(1);
  await appendFile(path, jsonl(said("Second.", "a2")));
  await claude.hook("Stop", { session_id: "s", transcript_path: path, last_assistant_message: "Second." });
  expect(await claude.queued()).toHaveLength(2);
};

test("turns that the server did not take wait for the reporter, which tells them in order", async () => {
  await using claude = await startAgent(root, "claude", "queue", { ...SUBAGENT, CORVI_RELAY_BUDGET_MS: "0" });
  await twoTurns(claude, "queue");
  // What is no turn does not hold up the others.
  await writeFile(join(claude.state, "outbox", "reviewer-1", "broken.json"), "{");
  await waitFor("a try of the reporter", () => Promise.resolve(claude.refused().length >= 2));
  expect(claude.refused().every((it) => it.text === "First." || "status" in it)).toBe(true);
  claude.refuse("turn", 0);
  await waitFor("both turns", () => Promise.resolve(claude.turns().length >= 2));
  await waitFor("the queue to empty", async () => (await claude.queued()).length === 0);
  expect(claude.turns()).toEqual([
    { key: "claude-stop-s-a1", text: "First." },
    { key: "claude-stop-s-a2", text: "Second." },
  ]);
  const log = (await claude.log()).join("\n");
  expect(log).toContain("queued for the reporter");
  expect(log).toContain("relayed queued turn claude-stop-s-a1 after");
  expect(log).toContain("which is not a turn");
}, 15_000);

test("a reporter whose agent is gone still tells what waits", async () => {
  await using claude = await startAgent(root, "claude", "last-words", {
    ...SUBAGENT,
    CORVI_RELAY_BUDGET_MS: "0",
  });
  claude.refuse("turn", 1_000);
  await claude.hook("Stop", { last_assistant_message: "Last words." });
  await claude.told(1);
  await claude.end();
  expect((await claude.told(2))[1]).toEqual({ status: "clear" });
  await waitFor("its files to go", async () => (await claude.files()).length === 0);
  claude.refuse("turn", 0);
  await waitFor("the turn", () => Promise.resolve(claude.turns().length === 1));
}, 15_000);

/** Another Corvi on this computer, which does not have the change, and what it was asked. */
const anotherCorvi = (): Disposable & { readonly port: string; readonly asked: readonly string[] } => {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/identity") return Response.json({ changeIds: ["Z-9"] });
      asked.push(pathname);
      return Response.json({ error: "no change C-1" }, { status: 404 });
    },
  });
  return { port: String(server.port), asked, [Symbol.dispose]: () => void server.stop(true) };
};

/** Note where a server is, as one does when it starts. A pane has nothing else to find it by. */
const record = async (
  claude: Agent,
  url = claude.url,
  port = Number(new URL(claude.url).port),
): Promise<void> => {
  await mkdir(join(claude.state, ".."), { recursive: true });
  const file = join(claude.state, "..", `corvi-app-${port}.json`);
  await writeFile(file, JSON.stringify({ url, port, pid: process.pid }));
};

test("another server that hangs does not keep a status from its own", async () => {
  await using claude = await startAgent(root, "claude", "beside-stuck", { CORVI_URL: "", CORVI_PORT: "1" });
  const stuck = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Promise<Response>(() => undefined),
  });
  try {
    // The lowest port is asked first.
    await record(claude, stuck.url.origin, 1);
    await record(claude);
    await claude.hook("Stop", { last_assistant_message: "Done." });
    expect(await claude.told(1)).toEqual([
      { status: "waiting", reason: "done", name: "claude", message: "Done." },
    ]);
  } finally {
    await stuck.stop(true);
  }
});

test("what is for a server that is slow goes to no other", async () => {
  using other = anotherCorvi();
  const env = { ...SUBAGENT, CORVI_URL: "", CORVI_PORT: other.port, CORVI_RELAY_BUDGET_MS: "0" };
  await using claude = await startAgent(root, "claude", "slow", env);
  await record(claude);
  claude.delay(3_000);
  await claude.hook("Stop", { last_assistant_message: "Looks good." });
  expect(await claude.queued()).toHaveLength(1);
  claude.delay(0);
  await waitFor("the turn", () => Promise.resolve(claude.turns().length === 1));
  await claude.told(1);
  expect(claude.turns()).toEqual([expect.objectContaining({ text: "Looks good." })]);
  expect(other.asked).toEqual([]);
});

test("a turn waits for its server while only another one is there", async () => {
  using other = anotherCorvi();
  const env = { ...SUBAGENT, CORVI_URL: "", CORVI_PORT: other.port, CORVI_RELAY_BUDGET_MS: "0" };
  await using claude = await startAgent(root, "claude", "moved", env);
  await claude.hook("Stop", { last_assistant_message: "Looks good." });
  expect(await claude.queued()).toHaveLength(1);
  await record(claude);
  await waitFor("the turn", () => Promise.resolve(claude.turns().length === 1));
  expect(claude.turns()).toEqual([expect.objectContaining({ text: "Looks good." })]);
  expect(other.asked.filter((path) => path.endsWith("/turn"))).toEqual([]);
});

test("hooks that run at once lose nothing, and start one reporter", async () => {
  await using claude = await startAgent(root, "claude", "at-once");
  const count = 6;
  await claude.hooks(...Array.from({ length: count }, () => ({ event: "UserPromptSubmit", input: {} })));
  const state = (await claude.files()).find((it) => it.endsWith(".json")) ?? "";
  expect(JSON.parse(await readFile(join(claude.state, state), "utf8"))).toMatchObject({
    seq: count,
    status: "working",
  });
  await waitFor("one reporter", async () => (await claude.reporters()).length === 1);
  const pid = (await claude.files()).find((it) => it.endsWith(".pid")) ?? "";
  expect(await claude.reporters()).toEqual([Number(await readFile(join(claude.state, pid), "utf8"))]);
  await claude.told(1);
});

test("a reporter that was killed is replaced by the next hook, and one that lost its place ends quietly", async () => {
  await using claude = await startAgent(root, "claude", "replaced");
  await claude.hook("UserPromptSubmit");
  await claude.told(1);
  const [first] = await claude.reporters();
  process.kill(first ?? 0, "SIGKILL");
  await waitFor("it to end", async () => (await claude.reporters()).length === 0);
  await claude.hook("Stop", { last_assistant_message: "Done." });
  expect((await claude.told(2)).at(-1)).toMatchObject({ status: "waiting", message: "Done." });
  const [second] = await claude.reporters();
  expect(second).not.toBe(first);
  const file = join(claude.state, (await claude.files()).find((it) => it.endsWith(".pid")) ?? "");
  await writeFile(file, "1");
  await waitFor("it to end", async () => (await claude.reporters()).length === 0);
  // The files are the other's, and it says nothing over that one.
  expect(await claude.files()).toHaveLength(2);
  expect(claude.statuses().filter((it) => it.status === "clear")).toEqual([]);
  expect(await claude.log()).toEqual([expect.stringContaining("claude reporter: reporter 1 took over")]);
});

test("a hook whose program is replaced while it runs, as an update does, is told all the same", async () => {
  const program = join(root, "installed-corvi");
  await copyFile(corvi, program);
  await using claude = await startAgent(root, "claude", "updated", {}, program);
  const input = join(root, "updated.pipe");
  expect(Bun.spawnSync(["mkfifo", input]).exitCode).toBe(0);
  const ran = claude.hooks({ event: "Stop", from: input });
  // The hook waits for as long as this is open, and the agent for the hook.
  await using pipe = await open(input, "w");
  await waitFor("the hook to run", async () =>
    (await processes()).some(({ command }) => command === `${program} hook claude Stop`),
  );
  await copyFile(corvi, `${program}.new`);
  await rename(`${program}.new`, program);
  await pipe.write(JSON.stringify({ last_assistant_message: "Done." }));
  await pipe.close();
  await ran;
  expect(await claude.told(1)).toEqual([
    { status: "waiting", reason: "done", name: "claude", message: "Done." },
  ]);
  expect((await claude.log()).join("\n")).not.toContain("cannot start the reporter");
});

test("a status that the server did not take is told again, and logged once", async () => {
  await using claude = await startAgent(root, "claude", "again", { CORVI_STATUS_HEARTBEAT_MS: "100" });
  claude.refuse("status", 4);
  await claude.hook("UserPromptSubmit");
  // It repeats that it works, so that the server does not forget.
  await claude.told(3);
  expect(new Set(claude.statuses().map((it) => JSON.stringify(it)))).toEqual(
    new Set([JSON.stringify(working)]),
  );
  expect(await claude.log()).toEqual([
    expect.stringMatching(/ \[w-again\] claude reporter: status working failed: .*not now/),
    expect.stringMatching(/claude reporter: status published again after 4 failed$/),
  ]);
});

const request = {
  step_index: 0,
  type: "USER_INPUT",
  content:
    "<USER_REQUEST>\nFix the build. Then run the tests.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>",
};

test("Antigravity is answered at once, and told in order", async () => {
  await using agy = await startAgent(root, "antigravity", "agy", SUBAGENT);
  const path = await transcript(
    "agy",
    request,
    { step_index: 1, type: "PLANNER_RESPONSE", content: "" },
    { step_index: 2, type: "GENERIC", content: "ran a tool" },
    { step_index: 3, type: "PLANNER_RESPONSE", content: "Fixed it. The tests pass." },
  );
  const one = { conversationId: "c-1", rootConversationId: "c-1", transcriptPath: path };
  const name = { name: "antigravity" };
  const known = { ...name, sessionName: "Fix the build." };
  expect(await agy.hook("SessionStart", one)).toBe("{}\n");
  expect(await agy.told(1)).toEqual([{ status: "working", ...name }]);
  expect(await agy.hook("Stop", { ...one, fullyIdle: false })).toBe("{}\n");
  expect((await agy.told(2))[1]).toEqual({
    status: "working",
    ...known,
    message: "Waiting for background work to finish.",
  });
  // One of its own subagents, which says nothing about the session.
  expect(await agy.hook("Stop", { ...one, conversationId: "child", fullyIdle: true })).toBe("{}\n");
  expect(agy.turns()).toEqual([]);
  await agy.hook("PreInvocation", one);
  expect((await agy.told(3))[2]).toEqual({ status: "working", ...known });
  expect(await agy.hook("Stop", { ...one, fullyIdle: true })).toBe("{}\n");
  expect((await agy.told(4))[3]).toEqual({
    status: "waiting",
    reason: "done",
    ...known,
    message: "Fixed it.",
  });
  expect(agy.turns()).toEqual([{ key: "agy-c-1-3", text: "Fixed it. The tests pass." }]);
  await agy.end();
  expect((await agy.told(5))[4]).toEqual({ status: "clear" });
  await waitFor("its files to go", async () => (await agy.files()).length === 0);
});

test("a run of Antigravity that did not end by itself says how it ended", async () => {
  await using agy = await startAgent(root, "antigravity", "agy-broken", SUBAGENT);
  const path = await transcript("agy-broken", request);
  const error = "transport error (HTTP 429): Quota reached. Resets in 1h5m.";
  const stop = { conversationId: "c-2", fullyIdle: true, transcriptPath: path };
  await agy.hook("Stop", { ...stop, terminationReason: "ERROR", error });
  expect((await agy.told(1))[0]).toMatchObject({
    status: "waiting",
    reason: "input",
    message: "The run ended on an error: transport error (HTTP 429): Quota reached.",
  });
  await appendFile(path, jsonl({ step_index: 1, type: "PLANNER_RESPONSE", content: "Half of it" }));
  await agy.hook("Stop", { ...stop, terminationReason: "USER_CANCELED" });
  // It says nothing about why it waits.
  expect((await agy.told(2))[1]).toEqual({
    status: "waiting",
    name: "antigravity",
    sessionName: "Fix the build.",
    message: "Half of it",
  });
  expect(agy.turns()).toEqual([
    { key: "agy-c-2-0", text: `(the run ended on an error, without a reply: ${error})`, failed: error },
    { key: "agy-c-2-1", text: "Half of it\n\n(the run was then cancelled)" },
  ]);
});

test("outside a terminal of Corvi a hook does nothing", async () => {
  for (const [agent, event, answer] of [
    ["claude", "SessionStart", ""],
    ["antigravity", "Stop", "{}\n"],
  ] as const) {
    const state = join(root, `outside-${agent}`);
    const run = Bun.spawn([...hookCommand(agent), event], {
      env: { PATH: process.env.PATH, HOME: root, XDG_STATE_HOME: state },
      stdin: new TextEncoder().encode("{}"),
      stdout: "pipe",
    });
    expect(await run.exited).toBe(0);
    expect(await new Response(run.stdout).text()).toBe(answer);
    expect(await readdir(state).catch((): string[] => [])).toEqual([]);
  }
});
