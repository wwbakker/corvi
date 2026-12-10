/**
 * The CLI's contract with the integrations: the exact argv the Claude hooks, the pi/opencode
 * reporters and the subagent relay loop send, run through the real CLI against a real isolated
 * server. The integrations are the CLI's machine callers and cannot be updated together with it
 * (each is loaded by its own agent), so this pins what they depend on — the commands they spell,
 * the `--json` shapes they parse and the exit codes they branch on — independently of how the
 * CLI parses its arguments.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { run, type Io } from "../../../apps/cli-and-mcp/src/main.ts";
import { EXIT } from "../../../apps/cli-and-mcp/src/errors.ts";
import { statusArgs } from "../../../integrations/claude/src/agent-state.ts";
import { statusArgs as opencodeStatusArgs } from "../../../integrations/opencode/src/agent-state.ts";
import { relayLoop, type ExecResult } from "../../../integrations/pi/src/relay-core.ts";
import { testTempDir, startTestServer, stopTestServer, rememberEnv } from "../helpers.ts";

const CHANGE_ID = "CONTRACT-1";
const SUBAGENT_ID = "seed-1";

let tmp: string;
let server: ReturnType<typeof Bun.spawn>;
let baseUrl: string;
const restoreStateHome = rememberEnv("XDG_STATE_HOME");
const restoreSessionId = rememberEnv("CORVI_SESSION_ID");
const restoreIncarnation = rememberEnv("CORVI_SESSION_INCARNATION");

/** What an integration's pane gives the CLI: the change and the server, from the environment
 * alone, because none of the integrations passes `--change` or `--server`; and the host
 * session's identity, which a test sets on `process.env` as a pane's host would. */
const paneEnv = (): Record<string, string | undefined> => ({
  CORVI_URL: baseUrl,
  CORVI_CHANGE_ID: CHANGE_ID,
  CORVI_SESSION_ID: process.env.CORVI_SESSION_ID,
  CORVI_SESSION_INCARNATION: process.env.CORVI_SESSION_INCARNATION,
});

/** Run the CLI as an integration does: argv in; stdout, stderr and the exit code out. */
const exec = async (args: readonly string[]): Promise<ExecResult> => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await run(args, io, { env: paneEnv(), cwd: tmp });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
};

beforeAll(async () => {
  tmp = await testTempDir("cli-contract");
  process.env.XDG_STATE_HOME = join(tmp, "state");

  const changeDir = join(tmp, "changes", CHANGE_ID);
  await mkdir(changeDir, { recursive: true });
  await writeFile(
    join(changeDir, "change.json"),
    JSON.stringify({
      id: CHANGE_ID,
      branch: CHANGE_ID,
      title: "CLI contract",
      state: "Ideation",
      createdAt: "2026-01-01T00:00:00.000Z",
      formatVersion: 2,
      checkouts: [],
    }),
    "utf8",
  );
  // A seeded subagent with one inbound message: `create` would launch a real harness.
  const subagentDir = join(changeDir, "subagents", SUBAGENT_ID);
  await mkdir(subagentDir, { recursive: true });
  await writeFile(
    join(subagentDir, "session.json"),
    JSON.stringify({
      id: SUBAGENT_ID,
      changeId: CHANGE_ID,
      profile: "builtin:reviewer",
      label: "Reviewer",
      harness: "pi",
      createdBy: "orchestrator",
      createdAt: "2026-01-01T00:00:00.000Z",
      log: [{ kind: "created", at: "2026-01-01T00:00:00.000Z" }],
    }),
    "utf8",
  );
  await writeFile(
    join(subagentDir, "001-orchestrator.md"),
    "---\nfrom: orchestrator\nat: 2026-01-01T00:00:00.000Z\n---\nReview it\n",
    "utf8",
  );

  ({ server, url: baseUrl } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  restoreStateHome();
  restoreSessionId();
  restoreIncarnation();
  await rm(tmp, { recursive: true, force: true });
});

test("the relay loop's next and turn round-trip a reply through the CLI", async () => {
  // The loop exactly as pi and opencode run it (the two copies are pinned identical), with the
  // CLI in place of the agent's exec. It aborts itself once the turn has been relayed.
  const controller = new AbortController();
  const calls: (readonly string[])[] = [];
  const submitted: string[] = [];
  const failures: string[] = [];
  // A reply that looks like a flag: the loop sends it after `--`, which the CLI must honour.
  const reply = "--looks good, ship it";

  await relayLoop(SUBAGENT_ID, {
    exec: async (args) => {
      calls.push(args);
      const result = await exec(args);
      if (args[1] === "turn") {
        if (result.code !== 0) failures.push(result.stderr);
        controller.abort();
      }
      return result;
    },
    submit: (text) => {
      submitted.push(text);
    },
    settled: async () => reply,
    sleep: async () => {
      // A failed call would retry forever; stop and report it instead.
      failures.push("the loop backed off");
      controller.abort();
    },
    signal: controller.signal,
    log: (message) => failures.push(message),
  });

  expect(failures).toEqual([]);
  expect(submitted).toEqual(["Review it"]);
  expect(calls.map((args) => args.slice(0, 2))).toEqual([
    ["subagent", "next"],
    ["subagent", "turn"],
  ]);

  // The relayed turn is the reply to message 1, as the orchestrator reads it.
  const result = await exec(["subagent", "result", SUBAGENT_ID, "--turn", "1", "--json"]);
  expect(result.code).toBe(EXIT.ok);
  const message = JSON.parse(result.stdout) as { body: string; inReplyTo?: number };
  expect(message.body).toBe(reply);
  expect(message.inReplyTo).toBe(1);
});

test("next --json answers the shapes the relay loop parses, with the lost exit code when interrupted", async () => {
  // Message 1 is answered: nothing new is waiting, and with nothing in flight `next` parks
  // until its horizon, then answers `none`. A message sent now is what the next `next` returns.
  const sent = await exec(["subagent", "send", SUBAGENT_ID, "Once more", "--json"]);
  expect(sent.code).toBe(EXIT.ok);
  const sentNumber = (JSON.parse(sent.stdout) as { number: number }).number;

  const next = await exec(["subagent", "next", "--subagent", SUBAGENT_ID, "--json", "--after", "1"]);
  expect(next.code).toBe(EXIT.ok);
  expect(JSON.parse(next.stdout)).toEqual({
    status: "message",
    message: expect.objectContaining({ number: sentNumber, body: "Once more" }),
  });

  // The turn is now in flight with no live window: a second `next` is interrupted (exit 5).
  const interrupted = await exec(["subagent", "next", "--subagent", SUBAGENT_ID, "--json"]);
  expect(interrupted.code).toBe(EXIT.lost);
  expect(JSON.parse(interrupted.stdout)).toEqual({ status: "interrupted" });
});

test("turn --idempotency-key relays once, however often it is retried", async () => {
  const args = [
    "subagent",
    "turn",
    "--subagent",
    SUBAGENT_ID,
    "--idempotency-key",
    "turn-contract",
    "--in-reply-to",
    "2",
    "--json",
    "--",
    "retried reply",
  ];
  const first = await exec(args);
  const again = await exec(args);
  expect(first.code).toBe(EXIT.ok);
  expect(again.code).toBe(EXIT.ok);
  expect((JSON.parse(again.stdout) as { number: number }).number).toBe(
    (JSON.parse(first.stdout) as { number: number }).number,
  );
});

/** Every status argv an integration sends: the Claude hooks (through `statusArgs`), opencode's
 * reporter (its own `statusArgs`), and pi's (spelled inline in its agent-state module). */
const STATUS_ARGVS: readonly (readonly string[])[] = [
  statusArgs({ status: "working" }),
  statusArgs({ status: "waiting", message: "Done.", sessionName: "Fix the build" }),
  statusArgs({ status: "waiting", message: "Allow Bash?", blocked: true }),
  statusArgs({ status: "waiting", agentSession: "3f0c9a52-0d5e-4b57-9f0e-0f8b1c1f2a3b" }),
  statusArgs({ status: "clear" }),
  ["status", "working", "--name", "pi", "--session-name", "Fix login", "--message", "Reading files."],
  ["status", "waiting", "--reason", "done", "--name", "pi", "--agent-session", "0199-pi"],
  opencodeStatusArgs({ state: "waiting" }),
  opencodeStatusArgs({ state: "working", agentSession: "ses_da286ba66ffePXVNsaJv2PAJU3" }),
  opencodeStatusArgs({ state: "waiting", reason: "done", sessionName: "Fix login", message: "Done." }),
  opencodeStatusArgs({ state: "waiting", reason: "input", blocked: true, message: "Which one?" }),
  ["status", "clear"],
];

test("every status argv the integrations send parses, and reaches the server as a valid body", async () => {
  // No live host session backs this identity, so the server refuses it (4) — after the CLI
  // accepted the argv (not usage, 2) and the body passed the server's schema.
  process.env.CORVI_SESSION_ID = "no-such-session";
  process.env.CORVI_SESSION_INCARNATION = "0";
  for (const argv of STATUS_ARGVS) {
    const result = await exec(argv);
    expect({ argv, code: result.code }).toEqual({ argv, code: EXIT.refused });
    expect(result.stderr).not.toMatch(/unknown flag|needs|usage|Expected/);
  }
});

test("status outside a Corvi session is a failure (1), not a usage error", async () => {
  delete process.env.CORVI_SESSION_ID;
  delete process.env.CORVI_SESSION_INCARNATION;
  const result = await exec(["status", "working", "--name", "claude"]);
  expect(result.code).toBe(EXIT.failure);
  expect(result.stderr).toMatch(/no Corvi session/);
});
