/** The server itself: starting, saying where it is, whom it answers, and stopping. */
import { expect, test } from "bun:test";
import { mkdir, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { pidAlive, testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import { startServer, suite } from "../src/suite.ts";

const corvi = suite("suite-base");

test("a record of a server that is gone is swept when one starts", async () => {
  // A process id no system hands out.
  await corvi.write("state/corvi/corvi-app-1.json", { url: "http://127.0.0.1:1/", port: 1, pid: 2 ** 30 });
  await corvi.restart();
  expect(await readdir(join(corvi.root(), "state", "corvi"))).not.toContain("corvi-app-1.json");
});

test("a path no route has is an error the client can read, and a wrong method says which are right", async () => {
  const unknown = await corvi.api.get("/api/no-such-thing");
  expect(unknown.status).toBe(404);
  // A newer `corvi` knows by these words that the server is an older one.
  expect(unknown.body.error).toBe("no such route: /api/no-such-thing");
  const wrong = await corvi.api.delete("/api/identity");
  expect(wrong.status).toBe(405);
});

test("a request another website made is refused, whatever it asks", async () => {
  const others: Record<string, string>[] = [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "https://example.com" },
    { origin: "null" },
  ];
  for (const headers of others) {
    expect((await corvi.api.get("/api/identity", { headers })).status).toBe(403);
    expect(
      (await corvi.api.post("/api/changes", { id: "NO-1", state: "Ideation" }, { headers })).status,
    ).toBe(403);
  }
  const own = { origin: corvi.server().url, "sec-fetch-site": "same-origin" };
  expect((await corvi.api.get("/api/identity", { headers: own })).status).toBe(200);
  expect((await corvi.api.get("/api/identity", { headers: { "sec-fetch-site": "none" } })).status).toBe(200);
});

test("a body that is no JSON, or lacks what it needs, is the caller's mistake", async () => {
  for (const body of ["{", "[]", '"text"', JSON.stringify({ id: 1 })]) {
    const answer = await corvi.api.post("/api/changes", body);
    expect(answer.status).toBe(400);
    expect(typeof answer.body.error).toBe("string");
  }
});

test("the identity is the ids of the changes the server has", async () => {
  expect((await corvi.api.post("/api/changes", { id: "BASE-1", state: "Ideation" })).status).toBe(201);
  expect((await corvi.api.get("/api/identity")).body.changeIds).toContain("BASE-1");
});

test("a running server has a record that says where it is, and takes it away when it stops", async () => {
  const folder = join(corvi.root(), "state", "corvi");
  const { url, pid } = corvi.server();
  const port = Number(new URL(url).port);
  expect(await corvi.json("state", "corvi", `corvi-app-${port}.json`)).toMatchObject({
    url: `${url}/`,
    port,
    pid,
  });
  expect(await corvi.server().stop()).toBe(0);
  expect((await readdir(folder)).filter((name) => name.startsWith("corvi-app-"))).toEqual([]);
  await corvi.restart();
});

test("a second server over the same files waits for the first to end, and gives up when it does not", async () => {
  const root = await realpath(await testTempDir("suite-twice"));
  try {
    const first = await startServer(root);
    const waiting = startServer(root);
    const refused = await waiting.then(
      () => "",
      (error: Error) => error.message,
    );
    expect(refused).toContain("another Corvi already works with");
    const next = startServer(root);
    await Bun.sleep(300);
    expect(await first.stop()).toBe(0);
    const second = await next;
    expect(pidAlive(second.pid)).toBe(true);
    expect(await second.stop()).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("a server also starts on a disk where no file can be locked", async () => {
  const root = await realpath(await testTempDir("suite-lockless"));
  try {
    const first = await startServer(root);
    expect(await first.stop()).toBe(0);
    const state = join(root, "state", "corvi");
    const all = await readdir(state);
    const lock = all.find((name) => /^\.serves-[0-9a-f]{12}\.lock$/.test(name));
    if (lock === undefined) throw new Error(`no lock among ${all.join(", ")}`);
    // What is a folder cannot be locked as a file either.
    await rm(join(state, lock));
    await mkdir(join(state, lock));
    const second = await startServer(root);
    expect(pidAlive(second.pid)).toBe(true);
    expect(await second.stop()).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("a server ends when the window that started it is gone", async () => {
  const window = Bun.spawn(["sleep", "60"]);
  const root = await realpath(await testTempDir("suite-window"));
  try {
    const server = await startServer(root, { CORVI_WINDOW: String(window.pid) });
    window.kill();
    await waitFor("the end of the server", async () => !pidAlive(server.pid));
    expect(await server.stop()).toBe(0);
  } finally {
    window.kill();
    await rm(root, { recursive: true, force: true });
  }
});
