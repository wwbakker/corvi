import { afterAll, afterEach, expect, test } from "bun:test";
import { fakeChanges } from "./page/changes.ts";
import { fakeNotes } from "./page/notes.ts";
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

test("a handler may hold a request: it is answered when its promise settles", async () => {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fake.override({
    handle: async (request) => {
      if (request.path !== CARDS) return undefined;
      await held;
      return [{ name: "late" }];
    },
  });
  let answered = false;
  const late = get(CARDS).then((response) => {
    answered = true;
    return response.json();
  });
  // Another request goes through meanwhile, and a promise of `undefined` leaves it to the defaults.
  expect((await get(`/api/changes/${CHANGE.id}`)).status).toBe(200);
  expect(answered).toBe(false);
  release();
  expect(await late).toEqual([{ name: "late" }]);
});

test("the changes refuse an id that is taken, and keep a rename", async () => {
  const changes = fakeChanges([{ id: "PROJ-1", title: "First", state: "Ideation" }]);
  fake.override({ handle: changes.handle });
  const send = (method: string, path: string, body: unknown): Promise<Response> =>
    fetch(`${fake.url}${path}`, { method, body: JSON.stringify(body) });
  const taken = await send("POST", "/api/changes", { id: "PROJ-1", title: "Second" });
  expect(taken.status).toBe(409);
  expect(await taken.json()).toEqual({ error: "change already exists: PROJ-1" });
  expect(changes.get("PROJ-1")?.title).toBe("First");

  expect((await send("PATCH", "/api/changes/PROJ-1", { title: "Renamed" })).status).toBe(200);
  expect(await (await get("/api/changes/PROJ-1")).json()).toMatchObject({ title: "Renamed" });
});

test("the notes are each change's own, and a change without any has no widget", async () => {
  const notes = fakeNotes({ one: "first", two: "second" });
  fake.override({ handle: notes.handle });
  const path = (id: string): string => `/api/ext/notes/changes/${id}/notes`;
  await fetch(`${fake.url}${path("one")}`, { method: "PUT", body: JSON.stringify({ text: "edited" }) });
  expect(await (await get(path("one"))).json()).toEqual({ text: "edited" });
  expect(notes.text("two")).toBe("second");
  // A save without a text empties the notes, as the server's route has it.
  const emptied = await fetch(`${fake.url}${path("one")}`, { method: "PUT", body: JSON.stringify({}) });
  expect(await emptied.json()).toEqual({ text: "" });
  expect(await (await get("/api/changes/one/widgets")).json()).toMatchObject({
    widgets: [{ id: "notes" }],
  });
  // The default's: the fake's own change has none.
  expect(await (await get(`/api/changes/${CHANGE.id}/widgets`)).json()).toEqual({ widgets: [] });
});
