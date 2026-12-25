import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { EventLogPageDto, LoggedEventDto } from "@corvi/contracts/event-log";
import { ensureHost, type HostClient } from "@corvi/terminal-host/node/host-client";
import { isStale, liveStatusOf, presentStatus, type AgentStatus } from "../src/terminals/server/status.ts";
import {
  checkoutsOf,
  runSh,
  testTempDir,
  waitFor,
  startTestServer,
  stopTestServer,
  withEnv,
} from "./helpers.ts";

/**
 * The agent-status channel end to end: the endpoint, its validation, and the presenter that reads
 * the store. The `corvi status` CLI against this server is an integration test
 * (`tests/integration/app/cliStatus.test.ts`). The server and the terminal host run on Node.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const id = "PROJ-STATUS";

const startServer = async (): Promise<void> => {
  ({ server, url } = await startTestServer(tmp));
};

const hostSocket = (): string => join(tmp, "state", "corvi", "host.sock");

const hostClient = async (): Promise<HostClient> =>
  (await ensureHost({ socket: hostSocket(), checkout: process.cwd(), buildId: "dev", runtime: "node" }))
    .client;

/** Open a host window through the window route and return its session id and incarnation. */
const openWindow = async (): Promise<{ sessionId: string; incarnation: number }> => {
  const windows = (await fetch(`${url}/api/changes/${id}/terminal/windows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "new" }),
  }).then((response) => response.json())) as { id: string; active: boolean }[];
  const sessionId = (windows.find((window) => window.active) ?? windows[windows.length - 1])?.id;
  if (sessionId === undefined) throw new Error("the new window did not appear");
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId);
  if (session === undefined) throw new Error("the new window has no host session");
  return { sessionId, incarnation: session.incarnation };
};

const postStatus = (body: Record<string, unknown>): Promise<Response> =>
  fetch(`${url}/api/terminals/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const windowsOf = async (): Promise<
  Record<
    string,
    {
      id: string;
      icon?: string;
      label: string;
      busy: boolean;
      attention: boolean;
      attentionReason?: string;
      state?: string;
      agentSessions?: { pane: string; harness: string; sessionId: string }[];
    }[]
  >
> => (await fetch(`${url}/api/terminals`).then((response) => response.json())) as never;

beforeAll(async () => {
  tmp = await testTempDir("status");
  await startServer();
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, checkouts: checkoutsOf([repo]) }),
  });
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

test("an endpoint report presents the host window as an agent, and clear returns it to a shell", async () => {
  const { sessionId, incarnation } = await openWindow();
  expect(
    (
      await postStatus({
        sessionId,
        incarnation,
        status: "working",
        name: "pi",
        sessionName: "Fix login",
        message: "on it",
      })
    ).ok,
  ).toBe(true);
  let window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.icon).toBe("agent");
  expect(window?.label).toBe("Fix login");
  expect(window?.busy).toBe(true);
  expect(window?.attention).toBe(false);
  expect(window?.state).toBe("ok");

  // A stale incarnation is refused, and never overwrites the live one.
  expect((await postStatus({ sessionId, incarnation: incarnation + 1, status: "waiting" })).ok).toBe(false);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.state).toBe("ok");

  expect((await postStatus({ sessionId, incarnation, status: "waiting", name: "pi" })).ok).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.attention).toBe(true);
  expect(window?.state).toBe("idle");
  expect(window?.attentionReason).toBeUndefined();

  // Why it waits reaches the window: blocked on you, then done.
  expect(
    (await postStatus({ sessionId, incarnation, status: "waiting", reason: "input", name: "pi" })).ok,
  ).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.attentionReason).toBe("input");
  expect(
    (await postStatus({ sessionId, incarnation, status: "waiting", reason: "done", name: "pi" })).ok,
  ).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.attentionReason).toBe("done");

  // Working again leaves no reason behind, even when a report names one beside working.
  expect(
    (await postStatus({ sessionId, incarnation, status: "working", reason: "input", name: "pi" })).ok,
  ).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.attentionReason).toBeUndefined();
  expect((await postStatus({ sessionId, incarnation, status: "waiting", name: "pi" })).ok).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.attentionReason).toBeUndefined();

  expect((await postStatus({ sessionId, incarnation, status: "clear" })).ok).toBe(true);
  window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.icon).toBe("terminal");
  expect(window?.attention).toBe(false);
}, 40_000);

test("what an agent does is logged with no page connected, once per transition", async () => {
  const { sessionId, incarnation } = await openWindow();
  const report = async (more: Record<string, unknown>): Promise<void> => {
    expect((await postStatus({ sessionId, incarnation, name: "pi", ...more })).ok).toBe(true);
  };
  await report({ status: "working" });
  await report({ status: "working" });
  await report({ status: "waiting", reason: "input", message: "May I?" });
  await report({ status: "working" });
  await report({ status: "waiting", reason: "done", message: "All green." });
  await report({ status: "waiting", reason: "done", message: "All green." });
  await (await hostClient()).kill(sessionId);

  const events = async (): Promise<readonly LoggedEventDto[]> =>
    ((await (await fetch(`${url}/api/event-log?change=${id}`)).json()) as EventLogPageDto).events.filter(
      (event) => event.window === sessionId,
    );
  await waitFor(
    "the terminal's end to be logged",
    async () => (await events()).some((event) => event.kind === "terminal.ended"),
    20_000,
  );
  expect((await events()).toReversed().map(({ kind, detail }) => [kind, detail])).toEqual([
    ["terminal.opened", undefined],
    ["agent.working", undefined],
    ["agent.input", "May I?"],
    ["agent.working", undefined],
    ["agent.done", "All green."],
    ["terminal.ended", undefined],
  ]);
}, 60_000);

test("a first report that says why it waits is logged, and one that only starts is not", async () => {
  const kindsAfter = async (...reports: Record<string, unknown>[]): Promise<(string | undefined)[]> => {
    const { sessionId, incarnation } = await openWindow();
    for (const report of [...reports, { status: "working", name: "last" }])
      expect((await postStatus({ sessionId, incarnation, name: "claude", ...report })).ok).toBe(true);
    const titles = async (): Promise<string[]> =>
      ((await (await fetch(`${url}/api/event-log?change=${id}`)).json()) as EventLogPageDto).events
        .filter((event) => event.window === sessionId && event.kind.startsWith("agent."))
        .map((event) => event.title)
        .toReversed();
    // The last report is always news, so once it is there the others are too.
    await waitFor("the last report to be logged", async () => (await titles()).at(-1) === "last is working");
    return (await titles()).slice(0, -1);
  };
  const done = { status: "waiting", reason: "done", sessionName: "Fix the parser" };
  expect(await kindsAfter(done, done)).toEqual(['"Fix the parser" is done']);
  expect(await kindsAfter({ status: "waiting", reason: "input" })).toEqual(["claude needs your input"]);
  expect(await kindsAfter({ status: "waiting" })).toEqual([]);
}, 60_000);

test("a terminal the user closes was closed, and one that fails says with which code", async () => {
  const ended = async (window: string): Promise<string | undefined> => {
    const { events } = (await (
      await fetch(`${url}/api/event-log?kind=terminal.ended`)
    ).json()) as EventLogPageDto;
    return events.find((event) => event.window === window)?.title;
  };
  const closed = await openWindow();
  const failed = await openWindow();
  await fetch(`${url}/api/changes/${id}/terminal/windows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "close", window: closed.sessionId }),
  });
  await (await hostClient()).write(failed.sessionId, "exit 3\r");
  // Every read of the windows prunes what is closed and gone: the log must still know.
  await waitFor(
    "both ends to be logged",
    async () => {
      await windowsOf();
      return (await ended(closed.sessionId)) !== undefined && (await ended(failed.sessionId)) !== undefined;
    },
    20_000,
  );
  expect(await ended(closed.sessionId)).toBe("A terminal was closed");
  expect(await ended(failed.sessionId)).toBe("A terminal ended with exit code 3");
}, 60_000);

test("a dead session's status is not presented, and a reused id starts clean", async () => {
  const { sessionId, incarnation } = await openWindow();
  expect((await postStatus({ sessionId, incarnation, status: "waiting", name: "pi" })).ok).toBe(true);
  const client = await hostClient();
  await client.kill(sessionId);
  // `kill` only signals the pty; the session is alive until the host observes the exit, so wait
  // for that before asserting the refusal (the endpoint accepts a session with a kill pending).
  await waitFor(
    "the kill to land",
    async () => (await client.list()).find((entry) => entry.id === sessionId)?.alive === false,
    15_000,
  );
  // A status for the dead incarnation is refused.
  expect((await postStatus({ sessionId, incarnation, status: "working" })).ok).toBe(false);
  // The window is gone from the presentation.
  await waitFor(
    "the dead window to disappear",
    async () => !(await windowsOf())[id]?.some((entry) => entry.id === sessionId),
    20_000,
  );
}, 40_000);

test("the agent session a report names stays with its window, across a server restart, until a clear", async () => {
  const { sessionId, incarnation } = await openWindow();
  const open = async (): Promise<unknown> =>
    (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.agentSessions;
  const report = async (body: Record<string, unknown>): Promise<void> => {
    expect((await postStatus({ sessionId, incarnation, ...body })).ok).toBe(true);
  };
  await report({ status: "waiting", name: "claude" });
  expect(await open()).toBeUndefined();
  await report({ status: "waiting", name: "claude", agentSession: "c-1" });
  expect(await open()).toEqual([{ pane: sessionId, harness: "claude", sessionId: "c-1" }]);
  // Another session in the same pane replaces it; a report that names none says nothing about it.
  await report({ status: "working", name: "claude", agentSession: "c-2" });
  await report({ status: "waiting", name: "claude" });
  expect(await open()).toEqual([{ pane: sessionId, harness: "claude", sessionId: "c-2" }]);

  // An idle agent does not report again after a restart, and still has its session open.
  server.kill();
  await server.exited;
  await startServer();
  expect(await open()).toEqual([{ pane: sessionId, harness: "claude", sessionId: "c-2" }]);

  await report({ status: "clear" });
  expect(await open()).toBeUndefined();
}, 60_000);

test("a plain shell is a terminal, not an agent", async () => {
  const { sessionId } = await openWindow();
  const window = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(window?.icon).toBe("terminal");
  expect(window?.attention).toBe(false);
}, 40_000);

test("a status emitted as OSC presents through the presenter, and clear suppresses it", async () => {
  const { sessionId, incarnation } = await openWindow();
  const client = await hostClient();
  const payload = Buffer.from(
    JSON.stringify({ status: "working", name: "pi", sessionName: "Osc session" }),
    "utf8",
  ).toString("base64");
  client.write(sessionId, `printf '\\033]1337;corvi=${payload}\\007'; sleep 30\n`);
  await waitFor(
    "the OSC status to present",
    async () => (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.label === "Osc session",
    20_000,
  );
  const shown = (await windowsOf())[id]?.find((entry) => entry.id === sessionId);
  expect(shown?.icon).toBe("agent");
  // An explicit clear is a tombstone: it suppresses the host's OSC status too.
  expect((await postStatus({ sessionId, incarnation, status: "clear" })).ok).toBe(true);
  await waitFor(
    "the clear to suppress the OSC status",
    async () => (await windowsOf())[id]?.find((entry) => entry.id === sessionId)?.icon === "terminal",
    20_000,
  );
}, 40_000);

// --- Pure TTL rules -------------------------------------------------------------------------

const agedStatus = (state: "working" | "waiting", ageMs: number): AgentStatus => ({
  state,
  at: new Date(Date.now() - ageMs).toISOString(),
});

test("a stale working status presents as no status; waiting has no TTL", () =>
  withEnv({ CORVI_STATUS_TTL_MS: "1000" }, () => {
    expect(isStale(agedStatus("working", 500))).toBe(false);
    expect(isStale(agedStatus("working", 5000))).toBe(true);
    // A reporter that died while waiting is still waiting; only `working` heartbeats.
    expect(isStale(agedStatus("waiting", 5000))).toBe(false);
    expect(isStale(null)).toBe(false);
    expect(isStale(undefined)).toBe(false);

    // Presentation: a stored value wins, `null` is an explicit clear (suppresses the fallback),
    // `undefined` falls back to the host's OSC value, and a stale `working` presents as none.
    const fresh = agedStatus("working", 0);
    const stale = agedStatus("working", 5000);
    const waiting = agedStatus("waiting", 5000);
    expect(presentStatus(fresh, undefined)).toBe(fresh);
    expect(presentStatus(null, fresh)).toBeUndefined();
    expect(presentStatus(undefined, fresh)).toBe(fresh);
    expect(presentStatus(stale, waiting)).toBeUndefined();
    expect(presentStatus(waiting, undefined)).toBe(waiting);
  }));

test("liveStatusOf shows the presented status, and when the pane was last heard from at all", () => {
  const now = Date.parse("2026-12-11T00:10:00Z");
  const working = (at: string): AgentStatus => ({ state: "working", at });
  // Fresh: the status, and the report it came from.
  expect(liveStatusOf(working("2026-12-11T00:09:50Z"), undefined, "2026-12-11T00:09:50Z", now)).toEqual({
    agentStatus: "working",
    agentStatusAt: "2026-12-11T00:09:50Z",
    agentReportedAt: "2026-12-11T00:09:50Z",
  });
  // Stale (its heartbeat stopped arriving): no status, but the report is kept.
  expect(liveStatusOf(working("2026-12-11T00:01:00Z"), undefined, "2026-12-11T00:01:00Z", now)).toEqual({
    agentReportedAt: "2026-12-11T00:01:00Z",
  });
  // Cleared: no status, and no fallback to what the host parsed.
  expect(liveStatusOf(null, working("2026-12-11T00:09:00Z"), "2026-12-11T00:09:30Z", now)).toEqual({
    agentReportedAt: "2026-12-11T00:09:30Z",
  });
  // Only what the host parsed from the agent's own output: that is a report too.
  expect(
    liveStatusOf(
      undefined,
      { state: "waiting", at: "2026-12-11T00:09:00Z", message: "Done." },
      undefined,
      now,
    ),
  ).toEqual({
    agentStatus: "waiting",
    agentStatusAt: "2026-12-11T00:09:00Z",
    agentMessage: "Done.",
    agentReportedAt: "2026-12-11T00:09:00Z",
  });
  // A server's own mark, with no report behind it: shown, but the pane has not been heard from.
  expect(liveStatusOf(working("2026-12-11T00:09:55Z"), undefined, undefined, now)).toEqual({
    agentStatus: "working",
    agentStatusAt: "2026-12-11T00:09:55Z",
  });
  // A blocked prompt is named only with waiting.
  expect(
    liveStatusOf({ state: "waiting", at: "2026-12-11T00:09:00Z", blocked: true }, undefined, undefined, now),
  ).toEqual({ agentStatus: "waiting", agentStatusAt: "2026-12-11T00:09:00Z", agentBlocked: true });
});
