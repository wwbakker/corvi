/** The screen routes over HTTP: the query each one reads, and the status a refusal answers with.
 * Which pane a read means is pinned in `./paneScreen.test.ts`. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import type { TerminalScreenDto, TerminalWindowDto } from "@corvi/contracts/api";

import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

const CHANGE = "ROUTES-screen";
const SCREEN = `/api/changes/${CHANGE}/terminal/screen`;

let tmp: string;
let server: ReturnType<typeof Bun.spawn>;
let url: string;

const post = (path: string, body: unknown): Promise<Response> =>
  fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const statusOf = async (path: string): Promise<number> => (await fetch(`${url}${path}`)).status;

beforeAll(async () => {
  tmp = await testTempDir("screen-routes");
  ({ server, url } = await startTestServer(tmp));
  expect((await post("/api/changes", { id: CHANGE, state: "Ideation" })).status).toBe(201);
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("a pane that is not there is a 404, and a bad query a 400", async () => {
  expect(await statusOf(SCREEN)).toBe(404);
  expect(await statusOf(`/api/changes/${CHANGE}/subagents/nobody/screen`)).toBe(404);
  expect(await statusOf("/api/orchestrator/pane/screen")).toBe(404);

  expect(await statusOf(`${SCREEN}?window=w-1&pane=w-2`)).toBe(400);
  expect(await statusOf(`${SCREEN}?lines=1001`)).toBe(400);
  expect(await statusOf(`/api/changes/${CHANGE}/subagents/nobody/screen?lines=x`)).toBe(400);
  expect(await statusOf("/api/orchestrator/pane/screen?lines=x")).toBe(400);
});

test("a window is read as the active one, by its id, and by its pane's", async () => {
  const opened = await post(`/api/changes/${CHANGE}/terminal/windows`, { action: "new" });
  expect(opened.status).toBe(200);
  const [window] = (await opened.json()) as TerminalWindowDto[];
  for (const query of ["", `?window=${window!.id}`, `?pane=${window!.activePane}&lines=10`]) {
    const answer = await fetch(`${url}${SCREEN}${query}`);
    expect(answer.status).toBe(200);
    expect((await answer.json()) as TerminalScreenDto).toMatchObject({
      window: window!.id,
      pane: window!.activePane,
    });
  }
  expect(await statusOf(`${SCREEN}?window=w-nothing`)).toBe(404);
}, 60_000);

test("a window that cannot run where it was asked is refused with the reason, and none is opened", async () => {
  const before = (await (await fetch(`${url}/api/changes/${CHANGE}/terminal/windows`)).json()) as unknown[];
  const refused = await post(`/api/changes/${CHANGE}/terminal/windows`, {
    action: "new",
    runner: { pool: "nowhere" },
  });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain(
    'there is no machine or pool "nowhere"',
  );
  const after = (await (await fetch(`${url}/api/changes/${CHANGE}/terminal/windows`)).json()) as unknown[];
  expect(after).toHaveLength(before.length);
}, 60_000);
