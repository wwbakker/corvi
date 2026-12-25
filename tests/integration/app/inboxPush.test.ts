import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureHost } from "@corvi/terminal-host/node/host-client";
import type { HostClient } from "@corvi/terminal-host/node/host-client";
import type { QuestionsOverviewDto } from "@corvi/contracts/questions";
import {
  checkoutsOf,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
} from "../../../apps/server/test/helpers.ts";

/**
 * A change whose questions go through Corvi, against the real server and terminal host, with a
 * stand-in `claude` on the server's PATH (a script that records its environment and every line
 * typed into it):
 *
 * - every pane of the change carries `CORVI_QUESTIONS` and `CORVI_SUBAGENTS`, a harness window and a
 *   plain shell alike, and a subagent's window neither;
 * - a Claude window that settles at its prompt with an answer it was not told about is typed the
 *   inbox notice, once (`watchWaitingAskers` → `pushUnread`), and one blocked on a prompt is not;
 * - after the setting changes, the Questions page names the agent window opened before it.
 *
 * The extensions' long poll is `inboxNext.test.ts`; the notice at the end of a tool result is
 * `mcp.test.ts`.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
let host: HostClient;
const id = "PROJ-PUSH";

type Pane = { readonly sessionId: string; readonly incarnation: number };

/** The CLI run as the pane (its change, its question channel and its session): its output. */
const said = async (pane: Pane, args: readonly string[], stdin?: string): Promise<string> => {
  const cli = Bun.spawn(["bun", "apps/cli-and-mcp/src/main.ts", ...args, "--server", url], {
    env: {
      ...process.env,
      CORVI_CHANGE_ID: id,
      CORVI_QUESTIONS: "corvi",
      CORVI_SESSION_ID: pane.sessionId,
      CORVI_SESSION_INCARNATION: String(pane.incarnation),
    },
    stdin: stdin === undefined ? "ignore" : new Response(stdin).body!,
    stdout: "pipe",
    stderr: "pipe",
  });
  const text = await new Response(cli.stdout).text();
  expect({ args, code: await cli.exited }).toEqual({ args, code: 0 });
  return text;
};

/** The same, with `--json`: the value it answered. */
const ran = async (pane: Pane, args: readonly string[], stdin?: string): Promise<unknown> =>
  JSON.parse((await said(pane, ["--json", ...args], stdin)).trim());

const post = async (path: string, body: unknown): Promise<Response> =>
  fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const paneOf = async (sessionId: string): Promise<Pane> => {
  const session = (await host.list()).find((entry) => entry.id === sessionId);
  if (session === undefined) throw new Error(`no host session ${sessionId}`);
  return { sessionId, incarnation: session.incarnation };
};

const answer = async (answers: readonly Record<string, unknown>[]): Promise<void> => {
  expect((await post(`/api/changes/${id}/questions/answers`, { answers })).status).toBe(200);
};

const textOf = async (path: string): Promise<string> => readFile(path, "utf8").catch(() => "");

/** Wait until the file holds what `done` looks for; its text then. */
const fileUntil = async (path: string, done: (text: string) => boolean, ms = 15_000): Promise<string> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const text = await textOf(path);
    if (done(text)) return text;
    if (Date.now() > deadline) throw new Error(`${path} never matched; it holds ${JSON.stringify(text)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

/** Time for a notice that must not be typed to be typed: the pane says nothing when none is. */
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const workflow = (questions: "corvi" | undefined): string =>
  [
    "label: Feature",
    ...(questions === undefined ? [] : [`questions: ${questions}`]),
    "subagents: none",
    "start: plan",
    "steps:",
    "  - id: plan",
    "    label: Plan",
    "edges:",
    "  - from: plan",
    "current: plan",
    "status: running",
    "history: []",
    "",
  ].join("\n");

const ASK = (header: string): string =>
  JSON.stringify([
    {
      question: `Which ${header}?`,
      header,
      options: [
        { label: "Recommended", description: "", recommended: true },
        { label: "Other", description: "" },
      ],
    },
  ]);

const NOTICE = "Inbox: 1 unread answer from the user.";

let stub: string;
const typed = (): string => join(stub, "typed");
const claudeEnv = (): string => join(stub, "env");
const workflowFile = (): string => join(tmp, "changes", id, "workflow.yaml");

beforeAll(async () => {
  tmp = await testTempDir("inbox-push");
  stub = join(tmp, "stub-bin");
  await mkdir(stub, { recursive: true });
  // The stand-in Claude: what its pane says about questions and subagents, then every line typed into it.
  await writeFile(
    join(stub, "claude"),
    [
      "#!/bin/sh",
      `printf '%s\\n' "\${CORVI_QUESTIONS:-unset} \${CORVI_SUBAGENTS:-unset}" > '${claudeEnv()}'"\${CORVI_SUBAGENT_ID:+-subagent}"`,
      `while IFS= read -r line; do printf '%s\\n' "$line" >> '${typed()}'; done`,
      "",
    ].join("\n"),
  );
  await chmod(join(stub, "claude"), 0o755);
  ({ server, url } = await startTestServer(tmp, { env: { PATH: `${stub}:${process.env.PATH ?? ""}` } }));
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await post("/api/changes", { id, checkouts: checkoutsOf([repo]) });
  await writeFile(workflowFile(), workflow("corvi"));
  host = (
    await ensureHost({
      socket: join(tmp, "state", "corvi", "host.sock"),
      checkout: process.cwd(),
      buildId: "dev",
      runtime: "node",
    })
  ).client;
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

test("a Claude window that settles with an unread answer is typed the notice once, and a blocked one is not", async () => {
  const opened = await post(`/api/changes/${id}/harness-window`, {
    harnessProfile: "builtin:claude",
    directory: "change",
  });
  expect(opened.status).toBe(201);
  const claude = await paneOf(((await opened.json()) as { window: string }).window);
  // The harness window's pane says its questions go through Corvi, and where it delegates.
  expect((await fileUntil(claudeEnv(), (text) => text !== "")).trim()).toBe("corvi none");

  // The agent asks and goes on working; the user answers otherwise meanwhile: nothing is typed
  // into a working pane.
  await ran(claude, ["inbox", "ask"], ASK("Storage"));
  await ran(claude, ["status", "working", "--name", "claude"]);
  await answer([{ id: 1, kind: "option", label: "Other" }]);
  await settle(1_000);
  expect(await textOf(typed())).toBe("");

  // It settles at its prompt: the notice is typed as a turn of its own.
  await ran(claude, ["status", "waiting", "--name", "claude", "--reason", "done"]);
  expect(await fileUntil(typed(), (text) => text.includes(NOTICE))).toContain(NOTICE);

  // Told once: settling again types nothing more, though the answer is still unread.
  await ran(claude, ["status", "working", "--name", "claude"]);
  await ran(claude, ["status", "waiting", "--name", "claude", "--reason", "done"]);
  await settle(1_500);
  expect((await textOf(typed())).split("\n").filter((line) => line.includes("Inbox:"))).toHaveLength(1);

  // A newer answer while the pane is blocked on a prompt: a typed return would answer that
  // prompt, so nothing is typed.
  await ran(claude, ["inbox", "ask"], ASK("Format"));
  await ran(claude, ["status", "working", "--name", "claude"]);
  await answer([{ id: 2, kind: "option", label: "Other" }]);
  await ran(claude, ["status", "waiting", "--name", "claude", "--reason", "input", "--blocked"]);
  await settle(1_500);
  expect((await textOf(typed())).split("\n").filter((line) => line.includes("Inbox:"))).toHaveLength(1);
}, 60_000);

test("a command's output ends with the notice while answers are unread, and read's does not", async () => {
  const pane = await paneOf((await host.list()).find((session) => session.metadata?.agent === "claude")!.id);
  // The two answers the test above left unread.
  const listed = await said(pane, ["inbox", "questions"]);
  expect(listed).toContain("the user's answer: Other");
  expect(listed.trimEnd().split("\n").at(-1)).toBe(
    "Inbox: 2 unread answers from the user. Read them with corvi inbox read.",
  );
  // A program's JSON stays one value.
  expect(await ran(pane, ["inbox", "questions"])).toMatchObject({ questions: expect.any(Array) });
  const read = await said(pane, ["inbox", "read"]);
  expect(read).toContain("2 answers differ");
  expect(read).not.toContain("Inbox:");
  expect(await said(pane, ["inbox", "questions"])).not.toContain("Inbox:");
}, 60_000);

test("a plain shell of the change carries the settings too", async () => {
  const windows = (await (await post(`/api/changes/${id}/terminal/windows`, { action: "new" })).json()) as {
    id: string;
    active: boolean;
  }[];
  const shell = (windows.find((window) => window.active) ?? windows[windows.length - 1])!.id;
  const out = join(stub, "shell-env");
  // Typed again until the shell has started and run it: its first keys may land before it reads.
  const deadline = Date.now() + 20_000;
  while ((await textOf(out)) === "" && Date.now() < deadline) {
    await host.write(
      shell,
      `printf '%s\\n' "\${CORVI_QUESTIONS:-unset} \${CORVI_SUBAGENTS:-unset}" > '${out}'\r`,
    );
    await settle(2_000); // the retry's step
  }
  expect((await textOf(out)).trim()).toBe("corvi none");
}, 60_000);

test("a subagent's window carries neither setting", async () => {
  const written = await fetch(`${url}/api/files/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      root: { _tag: "workspace", workspace: "default" },
      file: "subagents/helper.subagent.md",
      content: "---\nlabel: Helper\nharness: claude\n---\nHelp.\n",
    }),
  });
  expect(written.status).toBe(200);
  const created = await post(`/api/changes/${id}/subagents`, { profile: "workspace:helper", prompt: "Go" });
  expect(created.status).toBe(201);
  expect((await fileUntil(`${claudeEnv()}-subagent`, (text) => text !== "")).trim()).toBe("unset unset");
}, 60_000);

test("after the setting changes, the Questions page names the agent window opened before it", async () => {
  const before = (await (await fetch(`${url}/api/questions`)).json()) as QuestionsOverviewDto;
  expect(before.changes.find((change) => change.id === id)?.staleWindows).toBeUndefined();

  await writeFile(workflowFile(), workflow(undefined));
  const after = (await (await fetch(`${url}/api/questions`)).json()) as QuestionsOverviewDto;
  const change = after.changes.find((one) => one.id === id)!;
  expect(change.mode).toBe("harness");
  // The Claude window, and not the shell: no agent runs there.
  expect(change.staleWindows?.map((window) => window.label)).toEqual(["Claude Code"]);
}, 60_000);
