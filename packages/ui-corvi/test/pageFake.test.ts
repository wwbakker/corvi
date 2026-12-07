import { afterAll, afterEach, expect, test } from "bun:test";
import { CHANGE, startFakeCorvi } from "./page/server.ts";

/**
 * The fake API's own rules (`test/page/server.ts`), asked directly: which of a test's answers, its
 * handler and the defaults answers a request, and what counts as unanswered. No page is served, so
 * the bundle directory is never read.
 */
const fake = startFakeCorvi("/nonexistent");
afterEach(() => fake.reset());
afterAll(() => fake.stop());

const CARDS = `/api/changes/${CHANGE.id}/cards`;
const get = (path: string): Promise<Response> => fetch(`${fake.url}${path}`);

test("a test's answer for a path wins over its handler's", async () => {
  // A shared handler answers a family of paths from its own defaults; the path the test names is
  // the one it means to change.
  fake.override({
    answers: { [CARDS]: [{ name: "mine" }] },
    handle: (request) => (request.path.startsWith("/api/changes/") ? [] : undefined),
  });
  expect(await (await get(CARDS)).json()).toEqual([{ name: "mine" }]);
  // Every other path of the family is still the handler's.
  expect(await (await get(`/api/changes/${CHANGE.id}/anything`)).json()).toEqual([]);
  expect(fake.unanswered).toEqual([]);
});

test("the handler sees what the test did not answer by path, before the defaults", async () => {
  fake.override({ handle: (request) => (request.path === CARDS ? [{ name: "handled" }] : undefined) });
  expect(await (await get(CARDS)).json()).toEqual([{ name: "handled" }]);
  // What it leaves alone is the defaults'.
  expect((await get(`/api/changes/${CHANGE.id}`)).status).toBe(200);
  expect(fake.unanswered).toEqual([]);
});

test("a request nothing answers is a 404 and is recorded; one the handler refuses is not", async () => {
  fake.override({
    handle: (request) =>
      request.path === "/api/refused" ? Response.json({ error: "gone" }, { status: 404 }) : undefined,
  });
  expect((await get("/api/refused")).status).toBe(404);
  expect(fake.unanswered).toEqual([]);
  expect((await get("/api/nothing")).status).toBe(404);
  expect(fake.unanswered).toEqual(["GET /api/nothing"]);
});

test("naming a path with undefined takes its default away", async () => {
  expect((await get(`/api/changes/${CHANGE.id}`)).status).toBe(200);
  fake.override({ answers: { [`/api/changes/${CHANGE.id}`]: undefined } });
  expect((await get(`/api/changes/${CHANGE.id}`)).status).toBe(404);
  expect(fake.unanswered).toEqual([`GET /api/changes/${CHANGE.id}`]);
});
