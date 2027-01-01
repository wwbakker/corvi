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
/** The board takes no ticket into a sprint. */
let withoutSprints = false;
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
    if (withoutSprints && path.includes("/sprint"))
      return Response.json({ errorMessages: ["no sprints on this board"] }, { status: 400 });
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
  withoutSprints = false;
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
  // The card starts it, for a change without a workflow that does.
  const actions = async (): Promise<unknown> =>
    (await api.get("/api/changes/SHOP-1/cards/jira")).body.items[0].actions;
  expect(await actions()).toEqual([{ id: "start", label: "Start work" }]);
  const act = (action: string): ReturnType<typeof api.post> =>
    api.post(`/api/changes/SHOP-1/cards/jira/actions/${action}`, {});
  expect((await act("dance")).status).toBe(400);
  expect((await act("start")).status).toBe(200);
  expect(moves()).toEqual(["SHOP-1 21"]);
  expect(await actions()).toBeUndefined();
  // Once.
  expect((await act("start")).status).toBe(200);
  expect((await api.post("/api/changes/SHOP-1/start")).status).toBe(200);
  expect(moves()).toEqual(["SHOP-1 21"]);
});

test("completing the change finishes its ticket, and cancelling leaves it alone", async () => {
  expect((await api.post("/api/changes/SHOP-1/complete", { force: true })).status).toBe(200);
  expect(moves()).toEqual(["SHOP-1 31"]);
  asked.length = 0;
  await api.post("/api/changes", {
    id: "SHOP-2",
    extensions: { jira: { key: "SHOP-2" } },
  });
  const cancelled = await api.post("/api/changes/SHOP-2/cancel", { force: true });
  expect(cancelled.status).toBe(200);
  expect(JSON.stringify(cancelled.body)).toContain("SHOP-2 is still open");
  expect(moves()).toEqual([]);
  // One that somebody finished meanwhile is no loose end, and one that cannot be read may be.
  for (const id of ["SHOP-5", "SHOP-6"])
    await api.post("/api/changes", { id, extensions: { jira: { key: id } } });
  done.add("SHOP-5");
  const over = await api.post("/api/changes/SHOP-5/cancel", { force: true });
  expect([over.status, JSON.stringify(over.body).includes("still open")]).toEqual([200, false]);
  broken = "Jira is away";
  const unread = await api.post("/api/changes/SHOP-6/cancel", { force: true });
  broken = undefined;
  expect(JSON.stringify(unread.body)).toContain("SHOP-6 could not be read");
});

test("the ticket can be another one, but not of a finished change", async () => {
  await api.post("/api/changes", { id: "LINK" });
  expect((await api.put("/api/ext/jira/changes/LINK/link", { key: "SHOP-3" })).status).toBe(200);
  expect(await corvi.json("changes", "LINK", "change.json")).toMatchObject({
    extensions: { jira: { key: "SHOP-3" } },
  });
  expect((await api.put("/api/ext/jira/changes/LINK/link", {})).status).toBe(400);
  expect((await api.put("/api/ext/jira/changes/NONE/link", { key: "SHOP-3" })).status).toBe(404);
  expect((await api.put("/api/ext/jira/changes/SHOP-1/link", { key: "SHOP-3" })).status).toBe(400);
});

const TICKETED = `label: Ticketed
steps:
  - { id: plan, label: Plan }
  - { id: ticket, label: Start the ticket, kind: action, run: start-ticket }
  - { id: build, label: Build }
  - { id: later, label: Later }
edges:
  - { from: plan, to: ticket }
  - { from: ticket, to: build, outcome: ok }
  - { from: ticket, to: later, outcome: failed }
  - { from: build, to: ticket }
`;

test("a step of the workflow moves the ticket, once, and can go on when that fails", async () => {
  const make = async (key: string): Promise<(operation: object) => Promise<string>> => {
    await api.post("/api/changes", { id: key, extensions: { jira: { key } } });
    await corvi.write(`changes/${key}/workflow.yaml`, TICKETED);
    return async (operation) => {
      const sent = { operation, by: "agent" };
      const { workflow } = (await api.post(`/api/changes/${key}/workflow/operations`, sent)).body;
      return `${workflow.current} ${workflow.history.at(-1).note ?? ""}`;
    };
  };
  const first = await make("SHOP-7");
  expect(moves()).toEqual([]);
  // The answer is the step after it already.
  expect(await first({ op: "done" })).toStartWith("build In Progress");
  expect(moves()).toEqual(["SHOP-7 21"]);
  expect((await api.get("/api/changes/SHOP-7")).body.startedAt).toBeString();
  expect(await first({ op: "done" })).toBe("build ");
  expect(moves()).toEqual(["SHOP-7 21"]);

  const second = await make("SHOP-8");
  broken = "the project is archived";
  expect(await second({ op: "done" })).toContain("the project is archived");
  expect((await api.get("/api/changes/SHOP-8")).body.startedAt).toBeUndefined();
  // It did not begin, so it can be tried again.
  broken = undefined;
  asked.length = 0;
  expect(await second({ op: "jump", step: "ticket" })).toStartWith("build In Progress");
  expect(moves()).toEqual(["SHOP-8 21"]);
});

test("a ticket that moved and got into no sprint is not moved again", async () => {
  await api.post("/api/changes", { id: "SHOP-10", extensions: { jira: { key: "SHOP-10" } } });
  await corvi.write("changes/SHOP-10/workflow.yaml", TICKETED);
  withoutSprints = true;
  asked.length = 0;
  const go = async (): Promise<string> => {
    const sent = { operation: { op: "done" }, by: "agent" };
    const { workflow } = (await api.post("/api/changes/SHOP-10/workflow/operations", sent)).body;
    return `${workflow.current} ${workflow.history.at(-1).note ?? ""}`;
  };
  expect(await go()).toContain("build In Progress · not in a sprint");
  expect((await api.get("/api/changes/SHOP-10")).body.startedAt).toBeString();
  expect(await go()).toBe("build ");
  expect(moves()).toEqual(["SHOP-10 21"]);
});

test("a Jira that fails is told, and the work can be begun again", async () => {
  await api.post("/api/changes", { id: "SHOP-4" });
  await api.put("/api/ext/jira/changes/SHOP-4/link", { key: "SHOP-4" });
  broken = "the project is archived";
  const begun = await api.post("/api/changes/SHOP-4/start");
  expect([begun.status === 200, begun.text.includes("the project is archived")]).toEqual([false, true]);
  expect((await api.get("/api/changes/SHOP-4")).body.startedAt).toBeUndefined();
  expect((await api.get("/api/ext/jira/issues?refresh=1")).text).toContain("the project is archived");
});
