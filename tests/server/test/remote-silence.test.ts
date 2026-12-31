/** Another machine that says nothing more in the middle of an answer, while its events go on. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { until, waitFor } from "@corvi/test-support/wait";
import { sendLines } from "../src/machines.ts";
import { suite } from "../src/suite.ts";

/** How long the other one may be silent, and a pause that is well within that. */
const SILENCE = 1500;
const PAUSE = 500;
const corvi = suite("suite-remote-silence", { env: { CORVI_REMOTE_STALL_MS: `${SILENCE}` } });
const { api } = corvi;

const LARGE = 40_000_000;
const PARTS = ["one ", "two ", "three ", "four ", "five"];
const head = (...headers: string[]): string => ["HTTP/1.1 200 OK", ...headers, "", ""].join("\r\n");
const IN_PARTS = head("transfer-encoding: chunked");
const part = (text: string): string => `${text.length.toString(16)}\r\n${text}\r\n`;

/** When the workspace that is away was looked at. */
const lookedAt: number[] = [];

/** What it answers, by the path. A connection that is not ended stays open. */
const answers = new Map<string, (socket: Socket) => void | Promise<void>>([
  [
    "/api/events",
    (socket) => {
      socket.write(head("content-type: text/event-stream") + "event: open\ndata: \n\n");
      const pings = setInterval(() => socket.write(": ping\n\n"), 200);
      socket.on("close", () => clearInterval(pings));
    },
  ],
  ["/api/stops/in-parts", (socket) => void socket.write(IN_PARTS + part("half"))],
  ["/api/stops/with-length", (socket) => void socket.write(`${head("content-length: 10")}half`)],
  [
    "/api/quiet-events",
    async (socket) => {
      socket.write(head("content-type: text/event-stream") + "event: first\ndata: \n\n");
      await Bun.sleep(SILENCE * 2);
      socket.end("event: second\ndata: \n\n");
    },
  ],
  [
    "/away/api/events",
    (socket) => {
      lookedAt.push(performance.now());
      socket.end("HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\n\r\n");
    },
  ],
  ["/away/api/hangs-up", (socket) => void socket.end(IN_PARTS + part("half"))],
  [
    "/api/slow",
    async (socket) => {
      socket.write(IN_PARTS);
      for (const text of PARTS) {
        await Bun.sleep(PAUSE);
        socket.write(part(text));
      }
      socket.end("0\r\n\r\n");
    },
  ],
  [
    "/api/large",
    (socket) => {
      socket.write(head(`content-length: ${LARGE}`));
      socket.end(Buffer.alloc(LARGE, "x"));
    },
  ],
]);
const open = new Set<Socket>();
const other = createServer((socket) => {
  open.add(socket);
  socket.on("close", () => open.delete(socket));
  // Whoever gives up on an answer can reset the connection.
  socket.on("error", () => undefined);
  let asked = "";
  socket.on("data", (data) => {
    asked += data.toString();
    if (!asked.includes("\r\n\r\n")) return;
    const path = asked.split(" ")[1] ?? "";
    asked = "";
    const answer = answers.get(path);
    if (typeof answer === "function") void answer(socket);
  });
});

const state = async (): Promise<string | undefined> =>
  (await api.get("/api/remotes/availability")).body.availability.find(
    (one: { source: string }) => one.source === "other",
  )?.status._tag;
const raw = (path: string, source = "other"): Promise<string> =>
  sendLines(corvi.server().url, [`GET /remote/${source}${path} HTTP/1.1`, "Host: 127.0.0.1"]);

beforeAll(async () => {
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  const workspaces = [
    { id: "home", name: "Home" },
    { id: "other", name: "Other", remote: { url, workspace: "x" } },
    { id: "away", name: "Away", remote: { url: `${url}/away`, workspace: "x" } },
  ];
  expect((await api.put("/api/settings", { workspaces })).status).toBe(200);
  await until(state, "available");
});
afterAll(() => {
  for (const socket of open) socket.destroy();
  other.close();
});

// The first, since it is left alone for twice as long after each look.
test("a workspace that is away is looked at again when an answer of it breaks off", async () => {
  const third = Math.max(lookedAt.length, 2);
  await waitFor("a look", async () => lookedAt.length > third);
  // By itself the next one is four seconds later, or more.
  expect(await raw("/api/hangs-up", "away")).toEndWith("4\r\nhalf\r\n");
  await waitFor("the next look", async () => lookedAt.length > third + 1);
  expect(lookedAt[third + 1]! - lookedAt[third]!).toBeLessThan(3000);
});

test("an answer that stops halfway is broken off, and a client can tell", async () => {
  const [inParts, withLength] = await Promise.all([
    raw("/api/stops/in-parts"),
    raw("/api/stops/with-length"),
  ]);
  // The last part, which says that it is whole, is not there.
  expect(inParts).toEndWith("\r\n\r\n4\r\nhalf\r\n");
  expect(withLength.toLowerCase()).toContain("content-length: 10\r\n");
  expect(withLength).toEndWith("\r\n\r\nhalf");
  // That says nothing about the workspace, whose events go on.
  expect(await state()).toBe("available");
});

test("an answer may take longer than that, as long as something comes", async () => {
  const answer = await fetch(`${corvi.server().url}/remote/other/api/slow`);
  expect(await answer.text()).toBe(PARTS.join(""));
  expect(await state()).toBe("available");
});

test("a client that is slow itself still gets all of it", async () => {
  const answer = await fetch(`${corvi.server().url}/remote/other/api/large`);
  const reader = answer.body!.getReader();
  let size = (await reader.read()).value?.length ?? 0;
  await Bun.sleep(SILENCE * 1.5);
  for (let next = await reader.read(); !next.done; next = await reader.read()) size += next.value.length;
  expect(size).toBe(LARGE);
  expect(await state()).toBe("available");
});

test("a stream of events may be silent for longer: it says itself how often it speaks", async () => {
  const answer = await raw("/api/quiet-events");
  expect(answer).toContain("event: first\n");
  expect(answer).toContain("event: second\n");
  expect(answer).toEndWith("\r\n0\r\n\r\n");
});
