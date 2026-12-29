/** Jira: the wizard's issues, a change's ticket, and moving it along with the change. The Jira here is a
 * small server of the test's own. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { suite } from "../src/suite.ts";

type Asked = {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: any;
}; // eslint-disable-line @typescript-eslint/no-explicit-any
const asked: Asked[] = [];
let broken: string | undefined;
const done = new Set<string>();

const issue = (key: string): object => ({
  key,
  fields: {
    summary: `Summary of ${key}`,
    status: { name: done.has(key) ? "Done" : "To Do" },
    issuetype: { name: "Story" },
    assignee: { displayName: "Me" },
  },
});

const jira = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const { pathname: path, searchParams: query } = new URL(request.url);
    const text = await request.text();
    asked.push({ method: request.method, path, query, body: text === "" ? undefined : JSON.parse(text) });
    if (request.headers.get("authorization") !== `Basic ${btoa("me@example.com:secret")}`)
      return new Response("", { status: 401 });
    if (broken !== undefined) return Response.json({ errorMessages: [broken] }, { status: 400 });
    if (path === "/rest/api/3/myself") return Response.json({ accountId: "account-1" });
    if (path === "/rest/agile/1.0/board")
      return Response.json({
        values: [{ id: 12, name: "Shop", location: { projectKey: "SHOP" } }],
        isLast: true,
      });
    if (path === "/rest/agile/1.0/board/12/sprint")
      return Response.json({
        values: [{ id: 5, name: "Sprint 5", state: "active", startDate: "2026-12-01" }],
      });
    if (path === "/rest/api/3/search/jql" || (path.startsWith("/rest/agile/") && request.method === "GET"))
      return Response.json({ issues: [issue("SHOP-1")] });
    if (path.endsWith("/transitions") && request.method === "GET")
      return Response.json({
        transitions: [
          { id: "21", name: "Start", to: { name: "In Progress" } },
          { id: "31", name: "Done" },
        ],
      });
    if (path === "/rest/api/3/issue" && request.method === "POST")
      return Response.json({ key: "SHOP-9" }, { status: 201 });
    if (request.method === "GET" && path.startsWith("/rest/api/3/issue/"))
      return Response.json(issue(path.split("/").at(-1) ?? ""));
    return new Response(null, { status: 204 });
  },
});
afterAll(async () => {
  await jira.stop(true);
});
beforeEach(() => {
  asked.length = 0;
  broken = undefined;
});

const corvi = suite("suite-jira", {
  config: {
    extensions: ["jira"],
    extensionSettings: {
      jira: {
        server: `http://127.0.0.1:${jira.port}`,
        email: "me@example.com",
        project: "SHOP",
        tokenEnv: "SUITE_JIRA_TOKEN",
      },
    },
  },
  env: { SUITE_JIRA_TOKEN: "secret" },
});
const { api } = corvi;
const moves = (): string[] =>
  asked
    .filter(({ method, path }) => method === "POST" && path.endsWith("/transitions"))
    .map(({ path, body }) => `${path.split("/").at(-2)} ${body.transition.id}`);

test("the wizard has the board's issues, read once", async () => {
  const board = (await api.get("/api/ext/jira/issues")).body;
  expect(JSON.stringify(board)).toContain("Summary of SHOP-1");
  const requests = asked.length;
  await api.get("/api/ext/jira/issues");
  expect(asked.length).toBe(requests);
  await api.get("/api/ext/jira/issues?refresh=1");
  expect(asked.length).toBeGreaterThan(requests);
});

test("an issue is made and assigned, and one without a summary is refused", async () => {
  const made = await api.post("/api/ext/jira/issues", { summary: "New work", description: "Why" });
  expect(made.status).toBe(201);
  expect(made.body.key).toBe("SHOP-9");
  const created = asked.find(({ method, path }) => method === "POST" && path === "/rest/api/3/issue");
  expect(created?.body.fields).toMatchObject({ summary: "New work", project: { key: "SHOP" } });
  expect(asked.find(({ path }) => path === "/rest/api/3/issue/SHOP-9/assignee")?.body).toEqual({
    accountId: "account-1",
  });
  expect((await api.post("/api/ext/jira/issues", { summary: " " })).status).toBe(400);
});

test("a change's ticket is mine at once, names the change, and starts when the work does", async () => {
  const made = await api.post("/api/changes", {
    id: "SHOP-1",
    state: "Ideation",
    extensions: { jira: { key: "SHOP-1" } },
  });
  expect(made.status).toBe(201);
  expect(
    asked.some(({ method, path }) => method === "PUT" && path === "/rest/api/3/issue/SHOP-1/assignee"),
  ).toBe(true);
  expect(moves()).toEqual([]);
  await api.get("/api/titles");
  expect((await api.get("/api/changes/SHOP-1")).body.title).toBe("Summary of SHOP-1");
  expect((await api.get("/api/changes/SHOP-1/cards/jira")).body.title).toBe("Jira");
  await api.patch("/api/changes/SHOP-1", { state: "Implementation" });
  expect(moves()).toEqual(["SHOP-1 21"]);
  // Once: going back to an idea and out again is not starting.
  await api.patch("/api/changes/SHOP-1", { state: "Ideation" });
  await api.patch("/api/changes/SHOP-1", { state: "Implementation" });
  expect(moves()).toEqual(["SHOP-1 21"]);
});

test("completing the change finishes its ticket, and cancelling leaves it alone", async () => {
  expect((await api.post("/api/changes/SHOP-1/complete", { force: true })).status).toBe(200);
  expect(moves()).toEqual(["SHOP-1 31"]);
  asked.length = 0;
  await api.post("/api/changes", {
    id: "SHOP-2",
    state: "Ideation",
    extensions: { jira: { key: "SHOP-2" } },
  });
  const cancelled = await api.post("/api/changes/SHOP-2/cancel", { force: true });
  expect(cancelled.status).toBe(200);
  expect(JSON.stringify(cancelled.body)).toContain("SHOP-2 is still open");
  expect(moves()).toEqual([]);
  // One that somebody finished meanwhile is no loose end, and one that cannot be read may be.
  for (const id of ["SHOP-5", "SHOP-6"])
    await api.post("/api/changes", { id, state: "Ideation", extensions: { jira: { key: id } } });
  done.add("SHOP-5");
  const over = await api.post("/api/changes/SHOP-5/cancel", { force: true });
  expect([over.status, JSON.stringify(over.body).includes("still open")]).toEqual([200, false]);
  broken = "Jira is away";
  const unread = await api.post("/api/changes/SHOP-6/cancel", { force: true });
  broken = undefined;
  expect(JSON.stringify(unread.body)).toContain("SHOP-6 could not be read");
});

test("the ticket can be another one, but not of a finished change", async () => {
  await api.post("/api/changes", { id: "LINK", state: "Ideation" });
  expect((await api.put("/api/ext/jira/changes/LINK/link", { key: "SHOP-3" })).status).toBe(200);
  expect(await corvi.json("changes", "LINK", "change.json")).toMatchObject({
    extensions: { jira: { key: "SHOP-3" } },
  });
  expect((await api.put("/api/ext/jira/changes/LINK/link", {})).status).toBe(400);
  expect((await api.put("/api/ext/jira/changes/NONE/link", { key: "SHOP-3" })).status).toBe(404);
  expect((await api.put("/api/ext/jira/changes/SHOP-1/link", { key: "SHOP-3" })).status).toBe(400);
});

test("a Jira that fails is told, and does not stop the change", async () => {
  await api.post("/api/changes", { id: "SHOP-4", state: "Ideation" });
  await api.put("/api/ext/jira/changes/SHOP-4/link", { key: "SHOP-4" });
  broken = "the project is archived";
  const moved = await api.patch("/api/changes/SHOP-4", { state: "Implementation" });
  expect(moved.status).toBe(200);
  expect(moved.body.state).toBe("Implementation");
  expect((await api.get("/api/ext/jira/issues?refresh=1")).text).toContain("the project is archived");
});
