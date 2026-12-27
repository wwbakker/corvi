import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { ScheduleDto } from "@corvi/contracts/schedules";

import type { Role } from "../src/change-context.ts";
import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { operationNamed, perform, prepare } from "../src/operations/index.ts";

/** Schedules from the command line and the tools, and the change a scheduled agent makes: what is asked
 * of the server and how its answer reads. The server's answers are fixed here. */

const PROJECT: Role = { role: "project", workspace: "work", project: "notes" };

const schedule: ScheduleDto = {
  id: "deps",
  file: "deps.schedule.md",
  title: "Deps",
  cron: "0 9 * * 1",
  enabled: true,
  text: "Update them.",
  revision: "1",
  next: "2027-01-04T09:00:00.000Z",
  runs: [],
};

type Asked = { readonly method: string; readonly path: string; readonly body: unknown };

const run = async (
  name: string,
  raw: unknown,
  answer: unknown,
  { role = PROJECT, env = {} }: { readonly role?: Role; readonly env?: Record<string, string> } = {},
): Promise<{ readonly human: string; readonly asked: readonly Asked[] }> => {
  const asked: Asked[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input, init) => {
      const url = new URL(input);
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ method: init?.method ?? "GET", path: `${url.pathname}${url.search}`, body });
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    },
  });
  const op = operationNamed(name);
  const context = { client, role, env, cwd: "/", surface: MCP_SURFACE, rediscover: async () => {} };
  const { human } = await perform(op, context, prepare(op, raw, MCP_SURFACE));
  return { human, asked };
};

test("a project's agent lists its own project's schedules, with what each is up to", async () => {
  const { human, asked } = await run(
    "project.schedule.list",
    {},
    {
      schedules: [
        schedule,
        { ...schedule, id: "patient", waiting: "slot" },
        { ...schedule, id: "shared", waiting: "agent" },
        { ...schedule, id: "off", enabled: false },
        { ...schedule, id: "broken", problem: "title: required" },
      ],
    },
  );
  expect(asked[0]?.path).toBe("/api/projects/notes/schedules?workspace=work");
  const [deps, patient, shared, off, broken] = human.split("\n");
  expect(deps).toContain("next 2027-01-04T09:00:00.000Z\tnever ran");
  expect(patient).toContain("due, waits for a free slot");
  expect(shared).toContain("due, waits for the standing agent");
  expect(off).toContain("\toff\t");
  expect(broken).toContain("does not run: title: required");
});

test("a schedule is made with what it was given, and a run says what became of it", async () => {
  const fields = {
    title: "Deps",
    cron: "0 9 * * 1",
    text: "Update them.",
    waitForSlot: true,
    agent: "standing",
  };
  const made = await run("project.schedule.create", fields, schedule);
  expect(made.asked[0]).toEqual({
    method: "POST",
    path: "/api/projects/notes/schedules?workspace=work",
    body: fields,
  });
  expect(made.human).toContain("created deps.schedule.md");

  const at = "2026-12-28T09:00:00.000Z";
  const started = { ...schedule, runs: [{ at, outcome: "started", window: "w-1" }] };
  const ran = await run("project.schedule.run", { schedule: "deps" }, started);
  expect(ran.asked[0]?.path).toBe("/api/projects/notes/schedules/deps/run?workspace=work");
  expect(ran.human).toBe(`deps started ${at}`);
  const failed = { ...schedule, runs: [{ at, outcome: "failed", detail: "no harness" }] };
  await expect(run("project.schedule.run", { schedule: "deps" }, failed)).rejects.toThrow("no harness");
});

test("outside a project's pane a schedule needs its project named", async () => {
  await expect(
    run("project.schedule.list", {}, { schedules: [] }, { role: { role: "none" } }),
  ).rejects.toThrow("needs its project's id");
});

test("a project's agent makes a change with its plan and repositories, and says which session it is", async () => {
  const { asked, human } = await run(
    "change.create",
    { id: "bump", title: "Bump", plan: "# Bump", repositories: ["/code/app"], startAgent: true },
    {
      change: { id: "bump", title: "Bump", branch: "bump", createdAt: "2026-12-28T09:00:00.000Z" },
      provision: [],
      changeDir: "/changes/bump",
      refresh: [],
    },
    { env: { CORVI_SESSION_ID: "w-1" } },
  );
  expect(asked[0]?.body).toMatchObject({
    id: "bump",
    workspace: "work",
    project: "notes",
    plan: "# Bump",
    checkouts: [{ path: "/code/app", location: "new", branch: { kind: "change" } }],
    startAgent: true,
    session: "w-1",
  });
  expect(human).not.toContain("PLAN.md");
  expect(human).not.toContain("not checked out");
});

test("a new change says which of its repositories was not checked out, and how to add it", async () => {
  const { human } = await run(
    "change.create",
    { id: "bump", title: "Bump", plan: "# Bump", repositories: ["/wrong/path"] },
    {
      change: { id: "bump", title: "Bump", branch: "bump", createdAt: "2026-12-28T09:00:00.000Z" },
      provision: [{ integration: "git", ok: false, error: "path: not a git repository" }],
      refresh: [],
    },
  );
  expect(human).toContain("repository not checked out: path: not a git repository");
  expect(human).toContain("<path>");
});
