/** The stream every client follows, the log of what happened, and the notices. */
import { expect, test } from "bun:test";
import { until } from "@corvi/test-support/wait";
import { openEvents } from "../src/events.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-events");
const { api } = corvi;

const listeners = async (): Promise<number> => (await api.get("/api/events/listeners")).body.listeners;

test("a client that stays connected hears of a change at once, and is forgotten when it leaves", async () => {
  const stream = await openEvents(corvi.server().url);
  expect(stream.headers.get("content-type")).toStartWith("text/event-stream");
  await until(listeners, 1);
  const before = stream.received.length;
  expect((await api.post("/api/changes", { id: "EV-1", title: "One", state: "Ideation" })).status).toBe(201);
  await stream.next(({ event }) => event === "changes", before);
  stream.close();
  await until(listeners, 0);
});

test("every client hears the same", async () => {
  const streams = await Promise.all(Array.from({ length: 5 }, () => corvi.events()));
  await until(listeners, 5);
  const before = streams.map((stream) => stream.received.length);
  await api.put("/api/changes/EV-1/plan", { text: "a plan" });
  await Promise.all(streams.map((stream, at) => stream.next(({ event }) => event === "changes", before[at])));
});

test("a file written by hand is heard of too", async () => {
  const stream = await corvi.events();
  const before = stream.received.length;
  await corvi.write("changes/EV-HAND/change.json", {
    id: "EV-HAND",
    branch: "EV-HAND",
    title: "By hand",
    state: "Ideation",
    createdAt: "2026-01-01T00:00:00.000Z",
    formatVersion: 2,
    checkouts: [],
  });
  await stream.next(({ event }) => event === "changes", before);
});

test("the log has the newest first, a page at a time, for one change or kind", async () => {
  await api.patch("/api/changes/EV-1", { state: "Implementation" });
  const kinds = async (query: string): Promise<string[]> =>
    (await api.get(`/api/event-log?${query}`)).body.events.map((event: { kind: string }) => event.kind);
  await until(() => kinds("change=EV-1"), ["change.phase", "change.created"]);
  expect(await kinds("change=EV-1&kind=change.created")).toEqual(["change.created"]);
  const first = (await api.get("/api/event-log?change=EV-1&limit=1")).body;
  expect(first.events).toHaveLength(1);
  expect(first.events[0]).toMatchObject({ kind: "change.phase", change: "EV-1" });
  const second = await api.get(
    `/api/event-log?change=EV-1&limit=1&before=${encodeURIComponent(first.older)}`,
  );
  expect(second.body.events[0]).toMatchObject({ kind: "change.created", change: "EV-1" });
  for (const wrong of ["kind=nothing", "limit=0", "limit=x", "before=x"])
    expect((await api.get(`/api/event-log?${wrong}`)).status).toBe(400);
});

test("the log is still there after a restart, and says when the server started", async () => {
  await corvi.restart();
  const { events } = (await api.get("/api/event-log?limit=100")).body;
  const kinds = events.map((event: { kind: string }) => event.kind);
  expect(kinds).toContain("change.created");
  await until(
    async () => (await api.get("/api/event-log?kind=server.started")).body.events.length >= 2,
    true,
  );
});

test("what happened in a project's changes is the project's too, and only its own is shown there", async () => {
  expect((await api.post("/api/projects", { title: "Shop" })).status).toBe(201);
  for (const body of [{ id: "EV-SHOP", project: "shop" }, { id: "EV-NONE" }])
    expect((await api.post("/api/changes", { ...body, state: "Ideation" })).status).toBe(201);
  const page = async (query: string): Promise<{ change?: string; project?: string }[]> =>
    (await api.get(`/api/event-log?${query}`)).body.events;
  await until(
    async () => (await page("project=shop")).map(({ change, project }) => [change, project]),
    [["EV-SHOP", "shop"]],
  );
  expect((await page("change=EV-NONE"))[0]).not.toHaveProperty("project");
  expect(await page("project=other")).toEqual([]);
});
