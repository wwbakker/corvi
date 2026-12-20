import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";

import { firstSentence, paneStatus, startReporter } from "../src/agent-state.ts";
import type { HostEvent } from "../src/host.ts";
import type { ExecResult } from "../src/relay-core.ts";
import { trackSessions, type Sessions } from "../src/sessions.ts";
import {
  created,
  delivered,
  ended,
  failed,
  permissionAsked,
  permissionReplied,
  questionAsked,
  queued,
  renamed,
  said,
  started,
} from "./events.ts";

const sessionsAfter = (...events: readonly HostEvent[]): Sessions => {
  const sessions = trackSessions({ onExpired: () => {} });
  for (const event of events) sessions.see(event);
  return sessions;
};

const running = [created("ses_1"), queued("ses_1", "m1"), started("ses_1"), delivered("ses_1", "m1")];

test("the notification sentence is the first one, on a single line", () => {
  expect(firstSentence("I fixed the layout. Then I pushed.")).toBe("I fixed the layout.");
  expect(firstSentence("line one\n\nline two")).toBe("line one line two");
  // An answer that never ends a sentence is still said, just cut short and marked.
  const long = "a".repeat(300);
  expect(firstSentence(long)).toHaveLength(180);
  expect(firstSentence(long).endsWith("…")).toBe(true);
});

test("a pane waits without a reason until prompted, works during the run, and is done after it", () => {
  expect(paneStatus(sessionsAfter())).toEqual({ state: "waiting" });
  expect(paneStatus(sessionsAfter(created("ses_1")))).toEqual({ state: "waiting" });
  expect(paneStatus(sessionsAfter(created("ses_1"), queued("ses_1", "m1")))).toEqual({
    state: "working",
    agentSession: "ses_1",
  });
  expect(paneStatus(sessionsAfter(...running, renamed("ses_1", "Fix login")))).toEqual({
    state: "working",
    sessionName: "Fix login",
    agentSession: "ses_1",
  });
  const done = [...running, said("ses_1", "Fixed it. Pushed too."), ended("ses_1")];
  expect(paneStatus(sessionsAfter(...done))).toEqual({
    state: "waiting",
    reason: "done",
    agentSession: "ses_1",
    message: "Fixed it.",
  });
  // The next prompt makes the old answer old news.
  expect(paneStatus(sessionsAfter(...done, queued("ses_1", "m2")))).toEqual({
    state: "working",
    agentSession: "ses_1",
  });
});

test("a permission prompt, a question and a failed run need the user's input", () => {
  const asked = [...running, permissionAsked("ses_1", "per_1")];
  expect(paneStatus(sessionsAfter(...asked))).toEqual({
    state: "waiting",
    reason: "input",
    blocked: true,
    agentSession: "ses_1",
    message: "Permission needed: shell echo hi",
  });
  expect(paneStatus(sessionsAfter(...asked, permissionReplied("ses_1", "per_1"))).state).toBe("working");
  expect(paneStatus(sessionsAfter(...running, questionAsked("ses_1", "frm_1", "Which one?")))).toEqual({
    state: "waiting",
    reason: "input",
    blocked: true,
    agentSession: "ses_1",
    message: "Which one?",
  });
  expect(paneStatus(sessionsAfter(...running, failed("ses_1", "quota exceeded")))).toEqual({
    state: "waiting",
    reason: "input",
    agentSession: "ses_1",
    message: "quota exceeded",
  });
});

/** A reporter on these sessions whose `corvi` records its arguments and answers with `code`. */
const reporting = (
  sessions: Sessions,
  code: (args: readonly string[]) => number = () => 0,
): {
  readonly reporter: ReturnType<typeof startReporter>;
  readonly calls: string[];
  readonly logs: string[];
} => {
  const calls: string[] = [];
  const logs: string[] = [];
  const exec = async (args: readonly string[]): Promise<ExecResult> => {
    calls.push(args.join(" "));
    await Bun.sleep(1); // a call takes a moment, so a status can overtake the one being sent
    return { code: code(args), stdout: "", stderr: "no" };
  };
  return { reporter: startReporter(sessions, exec, (line) => logs.push(line)), calls, logs };
};

const withHeartbeat = async (ms: string, work: () => Promise<void>): Promise<void> => {
  const saved = process.env.CORVI_STATUS_HEARTBEAT_MS;
  process.env.CORVI_STATUS_HEARTBEAT_MS = ms;
  try {
    await work();
  } finally {
    if (saved === undefined) delete process.env.CORVI_STATUS_HEARTBEAT_MS;
    else process.env.CORVI_STATUS_HEARTBEAT_MS = saved;
  }
};

test("a working reporter publishes again on the heartbeat, and stops when the run ends", () =>
  withHeartbeat("20", async () => {
    const sessions = sessionsAfter();
    const { reporter, calls } = reporting(sessions);
    expect(calls).toEqual(["status waiting --name opencode"]);
    for (const event of running) sessions.see(event);
    reporter.update();
    const working = (): number => calls.filter((call) => call.startsWith("status working")).length;
    await until(async () => working() >= 3, true, budget(5_000), 5);
    sessions.see(ended("ses_1"));
    reporter.update();
    const done = "status waiting --reason done --name opencode --agent-session ses_1";
    await until(async () => calls.at(-1), done, budget(5_000), 5);
    const settled = calls.length;
    await Bun.sleep(80); // four heartbeats: none may come
    expect(calls).toHaveLength(settled);
    await reporter.stop();
    expect(calls.at(-1)).toBe("status clear");
  }));

test("an unchanged status is published once, and statuses that pile up land as the latest", async () => {
  const sessions = sessionsAfter();
  const { reporter, calls } = reporting(sessions);
  reporter.update();
  for (const event of [...running, ended("ses_1")]) {
    sessions.see(event);
    reporter.update();
  }
  await until(async () => calls.length >= 2, true, budget(5_000), 5);
  // The first call was still running: `working` was overtaken before it could go.
  expect(calls).toEqual([
    "status waiting --name opencode",
    "status waiting --reason done --name opencode --agent-session ses_1",
  ]);
  await reporter.stop();
});

test("a corvi that refuses the session's id or the reason still gets the wait", async () => {
  const sessions = sessionsAfter(...running, permissionAsked("ses_1", "per_1"));
  const { reporter, calls, logs } = reporting(sessions, (args) => (args.includes("--reason") ? 2 : 0));
  // Each call starts once the one before it was refused.
  await until(async () => calls.length, 3, budget(5_000), 5);
  const message = "--message Permission needed: shell echo hi";
  expect(calls).toEqual([
    `status waiting --reason input --blocked --name opencode --agent-session ses_1 ${message}`,
    `status waiting --reason input --blocked --name opencode ${message}`,
    `status waiting --name opencode ${message}`,
  ]);
  expect(logs).toEqual([]);
  await reporter.stop();

  // One that knows the reason keeps it.
  const newer = reporting(sessions, (args) => (args.includes("--agent-session") ? 2 : 0));
  await until(async () => newer.calls.length, 2, budget(5_000), 5);
  expect(newer.calls.at(-1)).toBe(`status waiting --reason input --blocked --name opencode ${message}`);
  await newer.reporter.stop();
});
