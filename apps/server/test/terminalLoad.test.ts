import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  budget,
  checkoutsOf,
  runSh,
  testTempDir,
  startTestServer,
  stopTestServer,
  waitFor,
} from "./helpers.ts";

/**
 * What a flood costs the rest of the server. A terminal screen is parsed and serialized on the
 * server; a window that never stops painting must not make the read routes — the ones the page
 * polls for its window strip and navigation — wait behind it. Unattended screens stay warm too, so
 * the attended one is the case here: its flood still must not stall the API.
 *
 * The server runs in its own process, as the app's does. The host outlives the server by design;
 * the test stops it with the rest.
 */
const CHANGE = "LOAD-1";
const FLOOD = "yes FLOOD-0123456789ABCDEF | head -c 12000000";

let tmp: string;
let server: ReturnType<typeof Bun.spawn>;
let baseUrl: string;
let savedStateHome: string | undefined;

/** Count the painter's rows a socket's output carries, from now on. A row ends its line, which the
 * echoed command line (`yes row | head`) does not. */
const paintedRows = (socket: WebSocket): (() => number) => {
  const decoder = new TextDecoder();
  let text = "";
  socket.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data !== "string") text += decoder.decode(event.data as ArrayBuffer, { stream: true });
  });
  return () => text.split("row\r\n").length - 1;
};

/** A socket to one pane; resolves once the server's snapshot means the screen is attached. */
const attach = (pane: string): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const url = new URL(baseUrl);
    const socket = new WebSocket(
      `ws://${url.host}/api/changes/${CHANGE}/terminal/socket?cols=80&rows=24&session=${encodeURIComponent(pane)}`,
    );
    socket.binaryType = "arraybuffer";
    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      const frame = JSON.parse(event.data) as { type?: string };
      if (frame.type === "snapshot" || frame.type === "reset") resolve(socket);
    };
    socket.onerror = () => reject(new Error("the terminal socket failed"));
  });

/** Open a window and return its pane: the one pane the answer has that the list before it did not.
 * Not a position: a new window leads the row, so the last one is the oldest. */
const newPane = async (): Promise<string> => {
  const windowsUrl = `${baseUrl}/api/changes/${CHANGE}/terminal/windows`;
  const panes = async (response: Response): Promise<string[]> =>
    ((await response.json()) as { activePane: string }[]).map((window) => window.activePane);
  const before = new Set(await panes(await fetch(windowsUrl)));
  const after = await panes(
    await fetch(windowsUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "new" }),
    }),
  );
  const created = after.filter((pane) => !before.has(pane));
  expect(created).toHaveLength(1);
  return created[0]!;
};

beforeAll(async () => {
  tmp = await testTempDir("terminal-load");
  savedStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(tmp, "state");
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  ({ server, url: baseUrl } = await startTestServer(tmp, { cwd: resolve("."), stderr: "pipe" }));
  await fetch(`${baseUrl}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: CHANGE, checkouts: checkoutsOf([repo]) }),
  });
}, 120_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  if (savedStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = savedStateHome;
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

test("a flood on an attended screen leaves the read routes responsive", async () => {
  const pane = await newPane();
  const socket = await attach(pane);
  // The flood, typed as a binary frame the server treats as input.
  socket.send(Buffer.from(`${FLOOD}\n`) as unknown as ArrayBuffer);

  const latencies: number[] = [];
  const started = Date.now();
  while (Date.now() - started < 1500) {
    const at = Date.now();
    await fetch(`${baseUrl}/api/workspaces`).then((r) => r.text());
    latencies.push(Date.now() - at);
    // The sampling interval of a measurement over a fixed 1.5s, not a wait for anything.
    await Bun.sleep(20);
  }
  socket.close();

  expect(latencies.length).toBeGreaterThan(5);
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  expect(Math.max(...latencies)).toBeLessThan(1000);
  expect(p95).toBeLessThan(500);
}, 60_000);

test("switching between windows stays responsive while their screens paint", async () => {
  const first = await newPane();
  const second = await newPane();
  // Both screens paint continuously, so a switch has a full screen to serialize.
  const painting = await attach(first);
  const firstRows = paintedRows(painting);
  painting.send(
    Buffer.from(
      "while :; do printf '\\033[2J\\033[H'; yes row | head -24; sleep 0.05; done\n",
    ) as unknown as ArrayBuffer,
  );
  const other = await attach(second);
  const secondRows = paintedRows(other);
  other.send(
    Buffer.from(
      "while :; do printf '\\033[2J\\033[H'; yes row | head -24; sleep 0.05; done\n",
    ) as unknown as ArrayBuffer,
  );
  await waitFor(
    "both windows to paint a full screen of rows",
    async () => firstRows() >= 24 && secondRows() >= 24,
    budget(15_000),
  );
  painting.close();
  other.close();

  const switches: number[] = [];
  for (let round = 0; round < 4; round++) {
    const at = Date.now();
    const socket = await attach(round % 2 === 0 ? first : second);
    switches.push(Date.now() - at);
    socket.close();
  }
  expect(switches).toHaveLength(4);
  expect(Math.max(...switches)).toBeLessThan(2000);
}, 60_000);

test("a rename is refused without its window or its title, and keeps a title when it has both", async () => {
  const listed = (await (await fetch(`${baseUrl}/api/changes/${CHANGE}/terminal/windows`)).json()) as {
    id: string;
  }[];
  const window = listed[0]!.id;
  const post = (body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/changes/${CHANGE}/terminal/windows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  // An absent title is a refusal, not a silent clear: only an explicit empty string clears.
  const noTitle = await post({ action: "rename", window });
  expect(noTitle.status).toBe(400);
  expect(await noTitle.text()).toContain("rename needs a title");
  const noWindow = await post({ action: "rename", title: "x" });
  expect(noWindow.status).toBe(400);
  expect(await noWindow.text()).toContain("rename needs a window id");

  const named = await post({ action: "rename", window, title: "Load window" });
  expect(named.status).toBe(200);
  const after = (await named.json()) as { id: string; label: string; title?: string }[];
  expect(after.find((entry) => entry.id === window)).toMatchObject({
    label: "Load window",
    title: "Load window",
  });
});

test("a select is refused without a window id, and takes the id it is given", async () => {
  // Two windows of its own, so the case does not depend on an earlier test having opened one.
  await newPane();
  await newPane();
  const post = (body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/changes/${CHANGE}/terminal/windows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const listed = (await (await fetch(`${baseUrl}/api/changes/${CHANGE}/terminal/windows`)).json()) as {
    id: string;
    active: boolean;
  }[];
  // A window you open leads the row and is the one on screen, so the two just opened are first.
  const [newerWindow, olderWindow] = listed;
  expect(newerWindow?.active).toBe(true);

  // A position says nothing about which window is meant — an activated window leads the row — so
  // there is no index form to send: the refusal names what is missing rather than selecting by
  // position.
  const noWindow = await post({ action: "select" });
  expect(noWindow.status).toBe(400);
  expect(await noWindow.text()).toContain("select needs a window id");

  // A named window that is gone is a failure, not a silent no-op.
  const gone = await post({ action: "select", window: "w-not-a-window" });
  expect(gone.status).toBe(400);
  expect(await gone.text()).toContain("no window w-not-a-window");

  // By id it selects exactly that window.
  const selected = await post({ action: "select", window: olderWindow!.id });
  expect(selected.status).toBe(200);
  const after = (await selected.json()) as { id: string; active: boolean }[];
  expect(after.find((entry) => entry.id === olderWindow!.id)?.active).toBe(true);
  expect(after.find((entry) => entry.id === newerWindow!.id)?.active).toBe(false);
});
