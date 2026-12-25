import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { ensureHost } from "@corvi/terminal-host/node/host-client";
import {
  checkoutsOf,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
} from "../../../apps/server/test/helpers.ts";

/**
 * `corvi inbox next`, the long poll a pi or opencode extension parks in, against the real server
 * and terminal host: it answers with the notice only once the pane that asked sits idle at its
 * prompt with an answer it was not told about, and hands that notice out once. The loop that
 * calls it is the extensions' (`integrations/pi/test/inbox.test.ts`).
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
const id = "PROJ-INBOX";

type Pane = { readonly sessionId: string; readonly incarnation: number };

const corvi = (
  pane: Pane,
  args: readonly string[],
  stdin?: string,
): { readonly out: Promise<string>; readonly code: Promise<number> } => {
  const cli = Bun.spawn(["bun", "apps/cli-and-mcp/src/main.ts", "--json", ...args, "--server", url], {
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
  return { out: new Response(cli.stdout).text(), code: cli.exited };
};

const ran = async (pane: Pane, args: readonly string[], stdin?: string): Promise<unknown> => {
  const { out, code } = corvi(pane, args, stdin);
  const text = await out;
  expect({ args, code: await code }).toEqual({ args, code: 0 });
  return JSON.parse(text.trim());
};

const openWindow = async (): Promise<Pane> => {
  const windows = (await fetch(`${url}/api/changes/${id}/terminal/windows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "new" }),
  }).then((response) => response.json())) as { id: string; active: boolean }[];
  const sessionId = (windows.find((window) => window.active) ?? windows[windows.length - 1])?.id;
  if (sessionId === undefined) throw new Error("the new window did not appear");
  const host = await ensureHost({
    socket: join(tmp, "state", "corvi", "host.sock"),
    checkout: process.cwd(),
    buildId: "dev",
    runtime: "node",
  });
  const session = (await host.client.list()).find((entry) => entry.id === sessionId);
  if (session === undefined) throw new Error("the new window has no host session");
  return { sessionId, incarnation: session.incarnation };
};

const answer = async (answers: readonly Record<string, unknown>[]): Promise<void> => {
  const response = await fetch(`${url}/api/changes/${id}/questions/answers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answers }),
  });
  expect(response.status).toBe(200);
};

/** Whether the promise settles within `ms`. */
const settlesWithin = async (promise: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);

const QUESTIONS = JSON.stringify([
  {
    question: "Where are they stored?",
    header: "Storage",
    options: [
      { label: "A file per change", description: "", recommended: true },
      { label: "A database", description: "" },
    ],
  },
]);

beforeAll(async () => {
  tmp = await testTempDir("inbox-next");
  ({ server, url } = await startTestServer(tmp));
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

test("the long poll hands the notice to an idle pane once, and holds it from a working one", async () => {
  const pane = await openWindow();
  // The pane's agent (a harness Corvi does not type into) asks, and goes on working.
  await ran(pane, ["inbox", "ask"], QUESTIONS);
  await ran(pane, ["status", "working", "--name", "pi"]);

  // Its extension parks. The user answers otherwise while the agent works: nothing is handed out.
  const parked = corvi(pane, ["inbox", "next"]);
  await answer([{ id: 1, kind: "option", label: "A database" }]);
  expect(await settlesWithin(parked.out, 1_500)).toBe(false);

  // The agent settles: the parked call is woken with the notice.
  await ran(pane, ["status", "waiting", "--name", "pi"]);
  expect(JSON.parse((await parked.out).trim())).toEqual({
    status: "notice",
    text: "Inbox: 1 unread answer from the user. Read it with the Corvi inbox tool's read operation (`corvi inbox read`).",
  });
  expect(await parked.code).toBe(0);

  // Handed out once: the next call parks, though the answer is still unread.
  const again = corvi(pane, ["inbox", "next"]);
  expect(await settlesWithin(again.out, 1_500)).toBe(false);
  expect(await ran(pane, ["inbox", "read"])).toMatchObject({ items: [{ kind: "answer" }] });

  // A newer answer, sent while the pane sits idle, wakes the call that is already parked.
  await answer([{ id: 1, kind: "text", text: "Both, for now" }]);
  expect(JSON.parse((await again.out).trim())).toMatchObject({ status: "notice" });
}, 60_000);
