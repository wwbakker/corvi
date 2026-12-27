import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { BadRequestError } from "@corvi/contracts/errors";
import type { ProjectDto } from "@corvi/contracts/projects";
import type { ScheduleDto } from "@corvi/contracts/schedules";
import type { LoggedEventDto } from "@corvi/contracts/event-log";

import { cancelChange, readChange } from "../../../apps/server/src/change/server/index.ts";
import { changeRoutes } from "../../../apps/server/src/change/routes.ts";
import { noticeOfEvent, eventsWritten } from "../../../apps/server/src/event-log/server/record.ts";
import { eventsDirectory, readEvents } from "../../../apps/server/src/event-log/server/store.ts";
import { createProject, readProject, updateProject } from "../../../apps/server/src/projects/server/store.ts";
import { StandingAgentBusy } from "../../../apps/server/src/projects/server/standing-agent.ts";
import type { ProjectAgents } from "../../../apps/server/src/schedules/server/agents.ts";
import { lookAtSchedules } from "../../../apps/server/src/schedules/server/loop.ts";
import { schedulesRoutes } from "../../../apps/server/src/schedules/routes.ts";
import { endStandingRuns, updateState } from "../../../apps/server/src/schedules/server/state.ts";
import { listSchedules } from "../../../apps/server/src/schedules/server/store.ts";
import type { AgentPaneState } from "../../../apps/server/src/terminals/server/index.ts";
import {
  gitRepo,
  rememberEnv,
  routeFetchOf,
  runEffect,
  useOwnChangeRoot,
  withRuntimeConfig,
} from "../helpers.ts";

/**
 * What a scheduled run does: the agent it starts, the changes that agent makes, and what keeps the next run
 * back. The clock is the test's, and the agents are noted, not opened. The
 * file, the times and the routes are `apps/server/test/schedules.test.ts`.
 */

let tmp: string;
let repo: string;
const restore = rememberEnv("CORVI_PROJECTS", "CORVI_WORKSPACES_DATA");
beforeAll(async () => {
  tmp = await useOwnChangeRoot("schedules-run");
  process.env.CORVI_PROJECTS = join(tmp, "projects");
  process.env.CORVI_WORKSPACES_DATA = join(tmp, "data");
  repo = await gitRepo(tmp, "sample-repo");
});
afterAll(async () => {
  restore();
  await rm(tmp, { recursive: true, force: true });
});

/** Project agents that are only noted: what each was started on, and where a test says each stands. */
const fakeAgents = (): {
  readonly agents: ProjectAgents;
  readonly prompts: string[];
  readonly closed: string[];
  state: AgentPaneState;
  slotFree: boolean;
  standingFree: boolean;
  /** The user gives the standing agent other work just before a schedule can. */
  overtaken: boolean;
} => {
  const prompts: string[] = [];
  const closed: string[] = [];
  const fake = {
    prompts,
    closed,
    state: "done" as AgentPaneState,
    slotFree: true,
    standingFree: true,
    overtaken: false,
    agents: {
      start: (_workspace: unknown, project: ProjectDto, prompt: string) =>
        project.title === "No agents"
          ? Effect.fail(new BadRequestError({ message: "that harness is turned off" }))
          : Effect.sync(() => `w-${prompts.push(prompt)}`),
      tell: (_workspace: unknown, _project: ProjectDto, prompt: string) =>
        Effect.suspend(() => {
          if (fake.overtaken || !fake.standingFree)
            return Effect.fail(new StandingAgentBusy({ message: "the project's standing agent is busy" }));
          prompts.push(prompt);
          fake.standingFree = false;
          return Effect.succeed("w-standing");
        }),
      standingFree: () => Effect.sync(() => fake.standingFree),
      stateOf: () => Effect.sync(() => fake.state),
      close: (_project: ProjectDto, window: string) => Effect.sync(() => void closed.push(window)),
      slotFree: () => Effect.sync(() => fake.slotFree),
    },
  };
  return fake;
};

const outcomesOf = async (workspace: string, project: string): Promise<readonly string[]> =>
  (await schedulesOf(workspace, project))[0]?.runs.map((run) => run.outcome) ?? [];

const schedulesOf = async (
  workspace: string,
  project: string,
  agents: ProjectAgents = fakeAgents().agents,
): Promise<readonly ScheduleDto[]> =>
  runEffect(listSchedules(await runEffect(readProject(workspace, project)), agents));

/** Let a schedule's runs have started an hour ago: the time an agent gets to start up is the real clock's. */
const ageRuns = (project: ProjectDto, schedule: string): Promise<void> =>
  runEffect(
    updateState({ workspace: project.workspace, project: project.id, schedule }, (state) => {
      if (state === undefined) throw new Error("it has run");
      const startedAt = new Date(Date.now() - 3_600_000).toISOString();
      return {
        ...state,
        runs: state.runs.map((run) => (run.startedAt === undefined ? run : { ...run, startedAt })),
      };
    }),
  );

/** A change of the project, made as the agent in `session` makes one. Its id is the title's slug. */
const makeChange = async (project: ProjectDto, title: string, session: string): Promise<void> => {
  const made = await routeFetchOf(changeRoutes)("/api/changes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: title.toLowerCase().replaceAll(" ", "-"),
      title,
      workspace: project.workspace,
      project: project.id,
      plan: "# Plan",
      workflow: "",
      checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
      session,
    }),
  });
  expect(made.status).toBe(201);
};

const eventsOf = async (project: string): Promise<readonly LoggedEventDto[]> => {
  await eventsWritten();
  const { events } = await readEvents(eventsDirectory(), {
    matches: (event) => event.project === project && event.kind.startsWith("schedule."),
    limit: 50,
  });
  return events.toReversed();
};

const write = (folder: string, name: string, fields: string, text = "Update them."): Promise<void> =>
  writeFile(join(folder, `${name}.schedule.md`), `---\n${fields}\n---\n${text}\n`);

const SUNDAY = new Date("2026-12-27T12:00:00Z");
const MONDAY = new Date("2026-12-28T09:00:20Z");

const WEEK_MS = 7 * 24 * 3_600_000;
const weeksLater = (weeks: number): Date => new Date(MONDAY.getTime() + weeks * WEEK_MS);
const MONDAYS = "cron: 0 9 * * 1\ntimezone: UTC";

test("a due schedule starts an agent, and is skipped until that agent and its change are finished", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "runs", name: "Runs" }] }, async () => {
    const project = await runEffect(createProject("runs", { title: "Upkeep", repositories: [repo] }));
    await write(project.path, "deps", `title: Update deps\n${MONDAYS}`);
    const fake = fakeAgents();
    const look = (now: Date): Promise<void> => runEffect(lookAtSchedules({ now, agents: fake.agents }));

    // First seen: it counts from here.
    await look(SUNDAY);
    expect(fake.prompts).toEqual([]);
    await look(MONDAY);
    await look(MONDAY);
    expect(fake.prompts).toHaveLength(1);
    expect(fake.prompts[0]).toContain("Update them.");
    expect(fake.prompts[0]).toContain("PROJECT.md");
    expect((await schedulesOf("runs", project.id))[0]?.runs).toEqual([
      {
        at: "2026-12-28T09:00:00.000Z",
        outcome: "started",
        window: "w-1",
        startedAt: expect.any(String) as string,
      },
    ]);

    // The agent makes a change from its pane: the change is the run's.
    await makeChange(project, "Bump deps", "w-1");
    expect((await schedulesOf("runs", project.id))[0]?.runs[0]?.changes).toEqual(["bump-deps"]);

    // A week later that change is still open.
    await look(weeksLater(1));
    const run = await routeFetchOf(schedulesRoutes)(
      `/api/projects/${project.id}/schedules/deps/run?workspace=runs`,
      { method: "POST" },
    );
    expect(run.status).toBe(409);
    expect(((await run.json()) as { error: string }).error).toContain("Bump deps");
    expect(await outcomesOf("runs", project.id)).toEqual(["skipped", "started"]);
    expect((await eventsOf(project.id)).map((event) => event.kind)).toEqual([
      "schedule.started",
      "schedule.skipped",
    ]);

    // The change is closed, but the agent is not finished.
    const change = await runEffect(readChange("bump-deps"));
    if (change === null) throw new Error("the change is there");
    await runEffect(cancelChange(change, true));
    fake.state = "working";
    await look(weeksLater(2));
    fake.state = "input";
    await look(weeksLater(3));
    expect((await schedulesOf("runs", project.id))[0]?.runs[0]?.detail).toContain("waits for your input");
    expect(fake.prompts).toHaveLength(1);
    expect(fake.closed).toEqual([]);

    // Once it is, the next run starts, and takes the place of its window.
    fake.state = "done";
    await look(weeksLater(4));
    expect(fake.prompts).toHaveLength(2);
    expect(fake.closed).toEqual(["w-1"]);
    // One that has not been heard from is still starting, at first: a second run would start another beside it.
    fake.state = "unheard";
    await look(weeksLater(5));
    expect(fake.prompts).toHaveLength(2);
    expect((await schedulesOf("runs", project.id))[0]?.runs[0]?.detail).toContain("still starting");
    // Later it holds nothing up, and is left open.
    await ageRuns(project, "deps");
    await look(weeksLater(6));
    expect(fake.prompts).toHaveLength(3);
    expect(fake.closed).toEqual(["w-1"]);
  });
}, 60_000);

test("a schedule that waits for a slot stays due until there is one, and runs once", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "slots", name: "Slots" }] }, async () => {
    const project = await runEffect(createProject("slots", { title: "Busy", repositories: [] }));
    await write(project.path, "patient", `title: Patient\n${MONDAYS}\nwaitForSlot: true`);
    await write(project.path, "prompt", `title: Prompt\n${MONDAYS}`);
    const fake = fakeAgents();
    const look = (now: Date): Promise<void> => runEffect(lookAtSchedules({ now, agents: fake.agents }));
    await look(SUNDAY);
    fake.slotFree = false;
    await look(MONDAY);
    expect(fake.prompts).toHaveLength(1);
    expect(fake.prompts[0]).toContain('the schedule "Prompt"');
    fake.slotFree = true;
    await look(new Date(MONDAY.getTime() + 3_600_000));
    await look(new Date(MONDAY.getTime() + 7_200_000));
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toContain('the schedule "Patient"');
    expect((await schedulesOf("slots", project.id))[0]?.runs[0]?.at).toBe("2026-12-28T09:00:00.000Z");
  });
}, 60_000);

test("a schedule for the standing agent waits until that is free, and never closes it", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "shared", name: "Shared" }] }, async () => {
    const project = await runEffect(createProject("shared", { title: "One agent", repositories: [repo] }));
    await write(project.path, "a-first", `title: First\n${MONDAYS}\nagent: standing`);
    await write(project.path, "b-second", `title: Second\n${MONDAYS}\nagent: standing`);
    const fake = fakeAgents();
    const look = (now: Date): Promise<void> => runEffect(lookAtSchedules({ now, agents: fake.agents }));
    await look(SUNDAY);
    fake.standingFree = false;
    await look(MONDAY);
    expect(fake.prompts).toEqual([]);
    expect((await schedulesOf("shared", project.id)).map((one) => one.runs)).toEqual([[], []]);

    // The user is first, after the schedule was found due: it is not lost.
    fake.standingFree = true;
    fake.overtaken = true;
    await look(MONDAY);
    expect((await schedulesOf("shared", project.id)).map((one) => one.runs)).toEqual([[], []]);
    fake.overtaken = false;

    // One of them gets it; the other waits until that is done.
    await look(new Date(MONDAY.getTime() + 3_600_000));
    expect(fake.prompts).toHaveLength(1);
    await makeChange(project, "First work", "w-standing");
    const ended = { workspace: project.workspace, project: project.id };
    await runEffect(endStandingRuns(ended, "w-standing"));
    await makeChange(project, "Work for the user", "w-standing");
    fake.standingFree = true;
    await look(new Date(MONDAY.getTime() + 7_200_000));
    expect(fake.prompts).toHaveLength(2);
    await runEffect(endStandingRuns(ended, "w-standing"));
    const [first, second] = await schedulesOf("shared", project.id);
    expect(first?.runs[0]).toMatchObject({ outcome: "started", window: "w-standing", standing: true });
    expect(first?.runs[0]?.changes).toEqual(["first-work"]);
    expect(second?.runs[0]).toMatchObject({ at: "2026-12-28T09:00:00.000Z", outcome: "started" });
    expect(second?.runs[0]?.changes).toBeUndefined();

    // The second goes on, whatever the shared agent's window looks like; the first has an open change.
    fake.standingFree = true;
    await look(weeksLater(1));
    expect((await schedulesOf("shared", project.id)).map((one) => one.runs[0]?.outcome)).toEqual([
      "skipped",
      "started",
    ]);
    // A schedule that goes back to an agent of its own leaves the shared one alone.
    await write(project.path, "b-second", `title: Second\n${MONDAYS}`);
    await look(weeksLater(2));
    expect(fake.prompts).toHaveLength(4);
    expect(fake.closed).toEqual([]);
  });
}, 60_000);

test("a run that is due says what it waits for: a slot, the standing agent, or nothing", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "held", name: "Held" }] }, async () => {
    const project = await runEffect(createProject("held", { title: "Held", repositories: [] }));
    await write(project.path, "both", "title: Both\ncron: 0 9 * * *\nwaitForSlot: true\nagent: standing");
    const fake = fakeAgents();
    const waiting = async (): Promise<ScheduleDto["waiting"]> =>
      (await schedulesOf("held", project.id, fake.agents))[0]?.waiting;
    fake.slotFree = false;
    fake.standingFree = false;
    await runEffect(lookAtSchedules({ now: new Date(), agents: fake.agents }));
    expect(await waiting()).toBeUndefined();
    // Counted from two days ago, a time has passed.
    const ref = { workspace: "held", project: project.id, schedule: "both" };
    const since = new Date(Date.now() - 48 * 3_600_000).toISOString();
    await runEffect(updateState(ref, (state) => ({ timing: "", runs: [], ...state, since })));
    expect(await waiting()).toBe("slot");
    fake.slotFree = true;
    expect(await waiting()).toBe("agent");
    fake.standingFree = true;
    expect(await waiting()).toBeUndefined();
  });
}, 60_000);

test("a run that cannot start says why and tells the user, and a bad file does not hold up the others", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "fails", name: "Fails" }] }, async () => {
    const lost = await runEffect(createProject("fails", { title: "No agents", repositories: [] }));
    const fine = await runEffect(createProject("fails", { title: "With agents", repositories: [] }));
    await write(lost.path, "a-broken", "title: Broken\ncron: whenever");
    await write(lost.path, "b-lost", `title: Lost\n${MONDAYS}`);
    await write(fine.path, "fine", `title: Fine\n${MONDAYS}`);
    const { agents, prompts } = fakeAgents();
    await runEffect(lookAtSchedules({ now: SUNDAY, agents }));
    await runEffect(lookAtSchedules({ now: MONDAY, agents }));
    expect(prompts).toHaveLength(1);
    const [broken, failed] = await schedulesOf("fails", lost.id);
    expect(broken?.problem).toContain("five fields");
    expect(failed?.runs[0]).toEqual({
      at: "2026-12-28T09:00:00.000Z",
      outcome: "failed",
      detail: "that harness is turned off",
    });
    const failure = (await eventsOf(lost.id)).find((event) => event.kind === "schedule.failed");
    if (failure === undefined) throw new Error("the failure is recorded");
    expect(noticeOfEvent(failure)).toMatchObject({ level: "silent", project: lost.id });
    // Not tried again until its next time.
    await runEffect(lookAtSchedules({ now: new Date(MONDAY.getTime() + 60_000), agents }));
    expect((await schedulesOf("fails", lost.id))[1]?.runs).toHaveLength(1);
  });
}, 60_000);

test("nothing runs in an archived project, and what passed meanwhile is not made up for", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "rest", name: "Rest" }] }, async () => {
    const project = await runEffect(createProject("rest", { title: "Resting", repositories: [] }));
    await write(project.path, "deps", `title: Resting deps\n${MONDAYS}`);
    const { agents, prompts } = fakeAgents();
    const look = (now: Date): Promise<void> => runEffect(lookAtSchedules({ now, agents }));
    const archive = async (archived: boolean): Promise<void> => {
      const { revision } = await runEffect(readProject("rest", project.id));
      await runEffect(updateProject("rest", project.id, { revision, archived }));
    };
    await look(SUNDAY);
    await archive(true);
    await look(MONDAY);
    await look(weeksLater(1));
    await archive(false);
    await look(new Date("2027-01-05T12:00:00Z"));
    expect(prompts).toEqual([]);
    await look(new Date("2027-01-11T09:00:20Z"));
    expect(prompts).toHaveLength(1);
  });
}, 60_000);
