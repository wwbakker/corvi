import { afterAll, beforeAll, expect, test } from "bun:test";
import { captureErrors } from "@corvi/test-support/console";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { serverInstructions, toolDefinitions } from "../../../apps/cli-and-mcp/src/mcp/tools.ts";
import { readChange } from "../../../apps/server/src/change/server/index.ts";
import { detachWorkflow, workflowOf } from "../../../apps/server/src/change-workflow/server/workflow.ts";
import { convertFeedback } from "../../../apps/server/src/feedback/server/convert.ts";
import {
  createFeedback,
  readFeedback,
  updateFeedback,
} from "../../../apps/server/src/feedback/server/store.ts";
import { createProject, readProject, updateProject } from "../../../apps/server/src/projects/server/store.ts";
import type { OpenHarnessWindow } from "../../../apps/server/src/harnesses/server/env.ts";
import { awaitStatusChange } from "../../../apps/server/src/orchestrator/server/await.ts";
import {
  START_GRACE_MS,
  overviewFrom,
  queueOf,
  standingOf,
  startRefusal,
  statusFrom,
  type ChangeObservation,
  type WorkspaceReading,
} from "../../../apps/server/src/orchestrator/server/model.ts";
import { problems } from "../../../apps/server/src/settings/server/settings.ts";
import { RESTART_GRACE_MS } from "../../../apps/server/src/terminals/server/restart-grace.ts";
import {
  orchestratorPrompt,
  startOrchestrator,
  submitOrchestratorPrompt,
} from "../../../apps/server/src/orchestrator/server/pane.ts";
import { startEntry } from "../../../apps/server/src/orchestrator/server/start.ts";
import { startRequestedAgent } from "../../../apps/server/src/change-workflow/server/agent.ts";
import {
  forgetChange,
  forgetSightingsExcept,
  noteWorking,
  rememberStart,
  wasSeenWorking,
} from "../../../apps/server/src/orchestrator/server/started.ts";
import {
  orchestratorOverview,
  orchestratorStatus,
} from "../../../apps/server/src/orchestrator/server/status.ts";
import {
  changeOwner,
  orchestratorOwner,
  ownerKey,
  ownerOfKey,
  storedOwnerKey,
} from "../../../apps/server/src/terminals/server/owner.ts";
import {
  records as registryRecords,
  save as saveWindows,
} from "../../../apps/server/src/terminals/server/registry.ts";
import { allWindowsAsync } from "../../../apps/server/src/terminals/server/window-reads.ts";
import { workspaceById } from "../../../apps/server/src/workspace/server/index.ts";
import {
  runEffect,
  testTempDir,
  useOwnChangeRoot,
  withRuntime,
  withRuntimeConfig,
  gitRepo,
} from "../helpers.ts";
import { runtimeConfig } from "../../../apps/server/src/capabilities/runtime.ts";

/**
 * The feedback orchestrator: which entries wait, which changes it started and what state they are
 * in, the cap, a start (and one that fails halfway), the wait, who owns a window, and the tools
 * each kind of pane is offered.
 */

const entryOf = (patch: Partial<FeedbackEntryDto> & { readonly id: string }): FeedbackEntryDto => ({
  kind: "issue",
  status: "open",
  source: "user",
  description: patch.id,
  tags: [],
  images: [],
  metadata: {
    workspace: "ws",
    repositories: [{ path: "/repo", location: "new", branch: { kind: "change" } }],
  },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...patch,
});

const pickup = { workflow: "feature" };

const observed = (list: readonly ChangeObservation[]): ReadonlyMap<string, ChangeObservation> =>
  // The project's own, unless the test says whose.
  new Map(list.map((one) => [one.changeId, { project: PROJECT.id, ...one }]));

const statusOf = (
  entries: readonly FeedbackEntryDto[],
  observations: readonly ChangeObservation[],
  maxActive = 3,
  now = 1_000_000,
  caps: {
    readonly maxOpen?: number;
    readonly cooldownSeconds?: number;
    readonly others?: readonly ChangeObservation[];
    readonly serverStartedAt?: number;
  } = {},
): OrchestratorStatusDto => statusFrom(readingOf(entries, observations, maxActive, now, caps), PROJECT);

const readingOf = (
  entries: readonly FeedbackEntryDto[],
  observations: readonly ChangeObservation[],
  maxActive: number,
  now: number,
  caps: Parameters<typeof statusOf>[4] = {},
): WorkspaceReading => ({
  workspace: "ws",
  maxActive,
  ...(caps.maxOpen === undefined ? {} : { maxOpen: caps.maxOpen }),
  cooldownSeconds: caps.cooldownSeconds ?? 0,
  entries,
  observations: observed(observations),
  others: caps.others ?? [],
  now,
  serverStartedAt: caps.serverStartedAt ?? LONG_AGO,
});

/** The project whose orchestrator is asked, with the repository the entries here are about. */
const PROJECT = { id: "notes", repositories: ["/repo"] };

/** A server start long before every `now` here: no restart grace applies. */
const LONG_AGO = -1_000_000_000;

const stateOf = (
  observation: ChangeObservation,
  now: number,
  cooldownMs = 0,
  serverStartedAt = LONG_AGO,
): string => standingOf(observation, now, cooldownMs, serverStartedAt).state;

test("the queue is the marked entries that are still open and not yet a change, oldest first", () => {
  const entries = [
    entryOf({ id: "newer", pickup, createdAt: "2026-12-03T10:00:00.000Z" }),
    entryOf({ id: "unmarked" }),
    entryOf({ id: "older", pickup, createdAt: "2026-12-02T10:00:00.000Z" }),
    entryOf({ id: "dismissed", pickup, status: "dismissed" }),
    entryOf({ id: "started", pickup, status: "done", convertedTo: "c-1" }),
    // Merged into another: done, and its mark went with the merge.
    entryOf({ id: "merged", status: "done", mergedInto: "older" }),
  ];
  expect(queueOf(entries).map((entry) => entry.id)).toEqual(["older", "newer"]);
});

test("a started change is working while an agent says so or it was just started, else waiting, and done when closed", () => {
  const now = 5_000_000;
  const open = { changeId: "c", open: true, title: "C" };
  expect(stateOf({ ...open, agentWorking: true, agentSilent: false, agentSeenWorking: true }, now)).toBe(
    "working",
  );
  expect(stateOf({ ...open, agentWorking: false, agentSilent: false, agentSeenWorking: false }, now)).toBe(
    "waiting",
  );
  // The grace: no agent was seen working yet, but the start is recent. A report of waiting does
  // not end it: claude and pi say so as their session starts, before their first turn.
  expect(
    stateOf(
      { ...open, agentWorking: false, agentSilent: false, agentSeenWorking: false, startedAt: now - 1_000 },
      now,
    ),
  ).toBe("working");
  expect(
    stateOf(
      {
        ...open,
        agentWorking: false,
        agentSilent: false,
        agentSeenWorking: false,
        startedAt: now - START_GRACE_MS,
      },
      now,
    ),
  ).toBe("waiting");
  // The grace ends once an agent was seen working: one that worked and stopped is waiting.
  expect(
    stateOf(
      { ...open, agentWorking: false, agentSilent: false, agentSeenWorking: true, startedAt: now - 1_000 },
      now,
    ),
  ).toBe("waiting");
  expect(
    stateOf(
      {
        changeId: "c",
        open: false,
        title: "C",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
      now,
    ),
  ).toBe("done");
});

test("only working changes hold a slot: waiting ones free it, done and missing ones are left out", () => {
  const entries = [
    entryOf({ id: "a", pickup, convertedTo: "c-a", createdAt: "2026-12-01T01:00:00.000Z" }),
    entryOf({ id: "b", pickup, convertedTo: "c-b", createdAt: "2026-12-01T02:00:00.000Z" }),
    entryOf({ id: "c", pickup, convertedTo: "c-c", createdAt: "2026-12-01T03:00:00.000Z" }),
    entryOf({ id: "d", pickup, convertedTo: "c-gone", createdAt: "2026-12-01T04:00:00.000Z" }),
    // Converted by hand, never marked: not the orchestrator's.
    entryOf({ id: "e", convertedTo: "c-hand" }),
    entryOf({ id: "q", pickup }),
  ];
  const status = statusOf(
    entries,
    [
      {
        changeId: "c-a",
        open: true,
        title: "A",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
      {
        changeId: "c-b",
        open: true,
        title: "B",
        agentWorking: false,
        agentSilent: false,
        agentSeenWorking: false,
      },
      {
        changeId: "c-c",
        open: false,
        title: "C",
        agentWorking: false,
        agentSilent: false,
        agentSeenWorking: false,
      },
      {
        changeId: "c-hand",
        open: true,
        title: "Hand",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
    ],
    2,
  );
  expect(status.changes).toEqual([
    { changeId: "c-a", entryId: "a", title: "A", state: "working" },
    { changeId: "c-b", entryId: "b", title: "B", state: "waiting" },
  ]);
  expect(status.active).toBe(1);
  expect(status.freeSlots).toBe(1);
  expect(status.queue.map((entry) => entry.id)).toEqual(["q"]);

  // More working than the cap (it was lowered) never reads as negative room.
  const over = statusOf(
    entries,
    [
      {
        changeId: "c-a",
        open: true,
        title: "A",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
      {
        changeId: "c-b",
        open: true,
        title: "B",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
    ],
    1,
  );
  expect(over.active).toBe(2);
  expect(over.freeSlots).toBe(0);
});

test("a change whose agents stopped keeps its slot through the cooldown, then waits", () => {
  const now = 5_000_000;
  const stopped = {
    changeId: "c",
    open: true,
    title: "C",
    agentWorking: false,
    agentSilent: false,
    agentSeenWorking: true,
  };
  // Seen working 10 s ago, a 60 s cooldown: still holding the slot, and saying until when.
  expect(standingOf({ ...stopped, lastWorkingAt: now - 10_000 }, now, 60_000, LONG_AGO)).toEqual({
    state: "working",
    coolingUntil: now + 50_000,
  });
  expect(stateOf({ ...stopped, lastWorkingAt: now - 60_000 }, now, 60_000)).toBe("waiting");
  // No cooldown: today's behaviour, the slot frees at once.
  expect(stateOf({ ...stopped, lastWorkingAt: now - 1 }, now, 0)).toBe("waiting");
  // A working agent is just working, with no cooldown to report; a closed change is done.
  expect(standingOf({ ...stopped, agentWorking: true, lastWorkingAt: now }, now, 60_000, LONG_AGO)).toEqual({
    state: "working",
  });
  expect(stateOf({ ...stopped, open: false, lastWorkingAt: now }, now, 60_000)).toBe("done");

  const entries = [entryOf({ id: "a", pickup, convertedTo: "c-a" }), entryOf({ id: "q", pickup })];
  const cooling = statusOf(entries, [{ ...stopped, changeId: "c-a", lastWorkingAt: now - 10_000 }], 1, now, {
    cooldownSeconds: 60,
  });
  expect(cooling.changes[0]).toMatchObject({
    state: "working",
    coolingUntil: new Date(now + 50_000).toISOString(),
  });
  expect(cooling.freeSlots).toBe(0);
  expect(cooling.cooldownSeconds).toBe(60);
  expect(startRefusal(cooling, PROJECT, entries[1], "q")).toBe(
    "no free slot: 1 of 1 changes are working (1 cooling down after their agent stopped)",
  );
});

test("a change seen working is remembered through its cooldown, then forgotten; a finished one at once", () => {
  const now = 7_000_000;
  // Never seen working: nothing to cool down from.
  expect(noteWorking("cool-a", false, 60_000, now)).toBeUndefined();
  expect(noteWorking("cool-a", true, 60_000, now)).toBe(now);
  // Stopped since: the last sighting stands while it is within the cooldown…
  expect(noteWorking("cool-a", false, 60_000, now + 10_000)).toBe(now);
  // …and is forgotten after it, so a later stop does not revive it.
  expect(noteWorking("cool-a", false, 60_000, now + 60_000)).toBeUndefined();
  expect(noteWorking("cool-a", false, 60_000, now + 61_000)).toBeUndefined();

  noteWorking("cool-b", true, 60_000, now);
  forgetChange("cool-b");
  expect(noteWorking("cool-b", false, 60_000, now + 1)).toBeUndefined();
  expect(wasSeenWorking("cool-b")).toBe(false);
});

test("the sightings of a change that is gone are forgotten, so an id used again starts afresh", () => {
  const now = 7_500_000;
  noteWorking("gone-a", true, 60_000, now);
  noteWorking("kept-a", true, 60_000, now);
  forgetSightingsExcept(new Set(["kept-a"]));
  expect(wasSeenWorking("gone-a")).toBe(false);
  expect(noteWorking("gone-a", false, 60_000, now + 1)).toBeUndefined();
  expect(wasSeenWorking("kept-a")).toBe(true);
  expect(noteWorking("kept-a", false, 60_000, now + 1)).toBe(now);
  forgetChange("kept-a");
});

test("a change is seen working from its first working read until it is forgotten", () => {
  const now = 8_000_000;
  rememberStart("seen-a", now);
  expect(wasSeenWorking("seen-a")).toBe(false);
  noteWorking("seen-a", false, 60_000, now + 1_000);
  expect(wasSeenWorking("seen-a")).toBe(false);
  noteWorking("seen-a", true, 60_000, now + 2_000);
  // Still seen after the cooldown forgot when: the grace is over for good.
  noteWorking("seen-a", false, 60_000, now + 120_000);
  expect(wasSeenWorking("seen-a")).toBe(true);
  forgetChange("seen-a");
  expect(wasSeenWorking("seen-a")).toBe(false);
});

test("the open cap counts waiting changes too: a start needs room under both caps", () => {
  const entries = [
    entryOf({ id: "a", pickup, convertedTo: "c-a", createdAt: "2026-12-01T01:00:00.000Z" }),
    entryOf({ id: "b", pickup, convertedTo: "c-b", createdAt: "2026-12-01T02:00:00.000Z" }),
    entryOf({ id: "q", pickup }),
  ];
  const waiting = [
    {
      changeId: "c-a",
      open: true,
      title: "A",
      agentWorking: false,
      agentSilent: false,
      agentSeenWorking: true,
    },
    {
      changeId: "c-b",
      open: true,
      title: "B",
      agentWorking: false,
      agentSilent: false,
      agentSeenWorking: true,
    },
  ];
  const unbounded = statusOf(entries, waiting, 3);
  expect(unbounded.maxOpen).toBeUndefined();
  expect(unbounded.open).toBe(2);
  expect(unbounded.freeSlots).toBe(3);

  const capped = statusOf(entries, waiting, 3, 1_000_000, { maxOpen: 3 });
  expect(capped.freeSlots).toBe(1);
  const full = statusOf(entries, waiting, 3, 1_000_000, { maxOpen: 2 });
  expect(full.freeSlots).toBe(0);
  expect(startRefusal(full, PROJECT, entries[2], "q")).toBe(
    "no free slot: 2 of 2 changes started by orchestrators are still open — one has to be completed or cancelled first",
  );
  // The cap is part of the status's name: lowering it wakes a parked wait.
  expect(full.revision).not.toBe(capped.revision);
});

test("the revision names one status: it moves with a change's state, the queue and the cap, and with nothing else", () => {
  const entries = [entryOf({ id: "a", pickup, convertedTo: "c-a" }), entryOf({ id: "q", pickup })];
  const working = [
    {
      changeId: "c-a",
      open: true,
      title: "A",
      agentWorking: true,
      agentSilent: false,
      agentSeenWorking: true,
    },
  ];
  const base = statusOf(entries, working);
  expect(statusOf(entries, working, 3, 2_000_000).revision).toBe(base.revision);
  expect(
    statusOf(entries, [
      {
        changeId: "c-a",
        open: true,
        title: "A",
        agentWorking: false,
        agentSilent: false,
        agentSeenWorking: false,
      },
    ]).revision,
  ).not.toBe(base.revision);
  expect(statusOf(entries, working, 4).revision).not.toBe(base.revision);
  expect(statusOf([entries[0]!], working).revision).not.toBe(base.revision);
  const edited = [entries[0]!, { ...entries[1]!, updatedAt: "2026-12-02T00:00:00.000Z" }];
  expect(statusOf(edited, working).revision).not.toBe(base.revision);
});

test("the cooldown does not move the revision: entering it or sitting in it wakes no wait, ending it does", () => {
  const now = 9_000_000;
  const entries = [entryOf({ id: "a", pickup, convertedTo: "c-a" })];
  const change = { changeId: "c-a", open: true, title: "A", agentSilent: false, agentSeenWorking: true };
  const at = (observation: ChangeObservation, cooldownSeconds = 60): string =>
    statusOf(entries, [observation], 3, now, { cooldownSeconds }).revision;
  const working = at({ ...change, agentWorking: true, lastWorkingAt: now });
  // The agent stopped: it still holds its slot, and an orchestrator has nothing new to act on.
  expect(at({ ...change, agentWorking: false, lastWorkingAt: now - 1_000 })).toBe(working);
  expect(at({ ...change, agentWorking: false, lastWorkingAt: now - 30_000 })).toBe(working);
  // The cooldown ended: the slot is free, and that is news.
  expect(at({ ...change, agentWorking: false, lastWorkingAt: now - 60_000 })).not.toBe(working);
  // So is a different cooldown setting.
  expect(at({ ...change, agentWorking: true, lastWorkingAt: now }, 30)).not.toBe(working);
});

test("a change of yours holds a working slot while it works or cools down, and never an open one", () => {
  const now = 6_000_000;
  const entries = [entryOf({ id: "a", pickup, convertedTo: "c-a" }), entryOf({ id: "q", pickup })];
  const started = [
    {
      changeId: "c-a",
      open: true,
      title: "A",
      agentWorking: true,
      agentSilent: false,
      agentSeenWorking: true,
    },
  ];
  const yours = { changeId: "c-mine", open: true, title: "Mine", agentSilent: false, agentSeenWorking: true };
  const at = (other: ChangeObservation): OrchestratorStatusDto =>
    statusOf(entries, started, 2, now, { maxOpen: 1, cooldownSeconds: 60, others: [other] });

  const working = at({ ...yours, agentWorking: true });
  expect(working.others).toEqual([{ changeId: "c-mine", title: "Mine" }]);
  expect(working.active).toBe(2);
  // The open cap is the orchestrator's own: yours does not fill it.
  expect(working.open).toBe(1);
  expect(working.freeSlots).toBe(0);
  expect(startRefusal({ ...working, maxOpen: 3 }, PROJECT, entries[1], "q")).toBe(
    "no free slot: 2 of 2 changes are working (1 not started by this orchestrator)",
  );

  const waiting = at({ ...yours, agentWorking: false });
  expect(waiting.others).toEqual([]);
  expect(waiting.active).toBe(1);
  // Its working or not is news to a parked wait.
  expect(waiting.revision).not.toBe(working.revision);

  const cooling = at({ ...yours, agentWorking: false, lastWorkingAt: now - 10_000 });
  expect(cooling.others).toEqual([
    { changeId: "c-mine", title: "Mine", coolingUntil: new Date(now + 50_000).toISOString() },
  ]);
  expect(cooling.revision).toBe(working.revision);

  // A closed one, or one whose agent stopped long ago, holds nothing.
  expect(at({ ...yours, open: false, agentWorking: true }).others).toEqual([]);
});

test("after a restart, an agent window not heard from yet works for the restart grace", () => {
  const startedServer = 4_000_000;
  const silent = {
    changeId: "c",
    open: true,
    title: "C",
    agentWorking: false,
    agentSilent: true,
    agentSeenWorking: false,
  };
  expect(stateOf(silent, startedServer + 10_000, 0, startedServer)).toBe("working");
  expect(stateOf(silent, startedServer + RESTART_GRACE_MS, 0, startedServer)).toBe("waiting");
  // Heard from, and waiting: taken at its word, restart or not.
  expect(stateOf({ ...silent, agentSilent: false }, startedServer + 10_000, 0, startedServer)).toBe(
    "waiting",
  );
  // The grace counts yours too.
  const status = statusOf([], [], 2, startedServer + 10_000, {
    others: [{ ...silent, changeId: "c-mine" }],
    serverStartedAt: startedServer,
  });
  expect(status.active).toBe(1);
});

test("a start is refused for an entry that cannot be started, and when no slot is free", () => {
  const free = statusOf([], []);
  const full = statusOf(
    [entryOf({ id: "a", pickup, convertedTo: "c-a" })],
    [
      {
        changeId: "c-a",
        open: true,
        title: "A",
        agentWorking: true,
        agentSilent: false,
        agentSeenWorking: true,
      },
    ],
    1,
  );
  const queued = entryOf({ id: "q", pickup });
  expect(startRefusal(free, PROJECT, queued, "q")).toBeUndefined();
  expect(startRefusal(free, PROJECT, undefined, "nope")).toContain("no feedback entry nope");
  expect(startRefusal(free, PROJECT, entryOf({ id: "u" }), "u")).toContain("not marked");
  expect(startRefusal(free, PROJECT, entryOf({ id: "d", pickup, status: "dismissed" }), "d")).toContain(
    "dismissed",
  );
  expect(startRefusal(free, PROJECT, entryOf({ id: "c", pickup, convertedTo: "c-1" }), "c")).toContain(
    "already",
  );
  expect(
    startRefusal(
      free,
      PROJECT,
      entryOf({ id: "r", pickup, metadata: { workspace: "ws", repositories: [] } }),
      "r",
    ),
  ).toContain("no repository");
  expect(startRefusal(full, PROJECT, queued, "q")).toBe("no free slot: 1 of 1 changes are working");
});

test("a window's owner is a change or a project's orchestrator, and its key reads back as the same owner", () => {
  expect(String(ownerKey(changeOwner("PROJ-1")))).toBe("PROJ-1");
  expect(ownerOfKey(ownerKey(changeOwner("PROJ-1")))).toEqual({ role: "change", changeId: "PROJ-1" });
  // A key stored before owners existed is a change id, and reads back as that change.
  expect(ownerOfKey(storedOwnerKey("PROJ-1"))).toEqual({ role: "change", changeId: "PROJ-1" });
  const orchestrator = orchestratorOwner("personal", "notes");
  expect(ownerOfKey(ownerKey(orchestrator))).toEqual({
    role: "orchestrator",
    workspace: "personal",
    project: "notes",
  });
  // No change id can be an orchestrator's key: a change id names a directory.
  expect(ownerKey(orchestrator)).toContain("/");
});

test("the orchestrator's pane is offered its own tools, and a change's pane is not offered them", () => {
  const orchestrator = toolDefinitions({ role: "orchestrator", workspace: "personal", project: "notes" });
  expect(orchestrator.map((tool) => tool.name)).toEqual(["orchestrator", "feedback", "change"]);
  const operationsOf = (name: string): readonly string[] =>
    (
      orchestrator.find((tool) => tool.name === name)!.inputSchema.properties as {
        operation: { enum: readonly string[] };
      }
    ).operation.enum;
  expect(operationsOf("orchestrator")).toEqual(["queue", "status", "start", "await"]);
  // It reads the changes and never drives one; an entry becomes a change through `start` alone.
  expect(operationsOf("change")).toEqual(["list", "show"]);
  // It merges and comments on entries; it never converts or deletes one.
  expect(operationsOf("feedback")).toEqual([
    "create",
    "list",
    "get",
    "update",
    "comment",
    "set-status",
    "merge",
  ]);
  expect(serverInstructions({ role: "orchestrator", workspace: "personal", project: "notes" })).toContain(
    "feedback orchestrator of the Corvi project notes of the workspace personal",
  );

  for (const role of [{ role: "change", changeId: "PROJ-1" }, { role: "none" }] as const) {
    const names = toolDefinitions(role).map((tool) => tool.name);
    expect(names).not.toContain("orchestrator");
    expect(names).toEqual([
      "change",
      "workflow",
      "subagent",
      "script",
      "prompt",
      "terminal",
      "browser",
      "setup",
      "feedback",
    ]);
  }
});

test("orchestratorMaxActive is a whole number of at least one, globally and in a workspace", () => {
  expect(problems({ orchestratorMaxActive: 1 })).toEqual([]);
  for (const bad of [0, -1, 1.5]) {
    expect(problems({ orchestratorMaxActive: bad }).join("\n")).toContain(
      "orchestratorMaxActive must be a whole number, at least 1",
    );
  }
  expect(
    problems({ workspaces: [{ id: "w", name: "W", settings: { orchestratorMaxActive: 0 } }] }).join("\n"),
  ).toContain("orchestratorMaxActive must be a whole number, at least 1");
});

test("the open cap, the cooldown and the orchestrator's harness profile are checked like the other settings", () => {
  expect(
    problems({
      orchestratorMaxOpen: 2,
      orchestratorCooldownSeconds: 0,
      orchestratorHarnessProfile: "workspace:x",
    }),
  ).toEqual([]);
  for (const bad of [0, 1.5]) {
    expect(problems({ orchestratorMaxOpen: bad }).join("\n")).toContain(
      "orchestratorMaxOpen must be a whole number, at least 1",
    );
  }
  for (const bad of [-1, 2.5]) {
    expect(problems({ orchestratorCooldownSeconds: bad }).join("\n")).toContain(
      "orchestratorCooldownSeconds must be a whole number, 0 or more",
    );
  }
});

let tmp: string;
let repo: string;
const previousData = process.env.CORVI_WORKSPACES_DATA;
const previousProjects = process.env.CORVI_PROJECTS;
const previousHorizon = process.env.CORVI_ORCHESTRATOR_AWAIT_MS;
const previousRecheck = process.env.CORVI_ORCHESTRATOR_RECHECK_MS;

const restore = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

beforeAll(async () => {
  tmp = await useOwnChangeRoot("orchestrator");
  process.env.CORVI_WORKSPACES_DATA = join(tmp, "workspaces-data");
  process.env.CORVI_PROJECTS = join(tmp, "projects");
  repo = await gitRepo(tmp, "sample-repo");
});

afterAll(async () => {
  restore("CORVI_WORKSPACES_DATA", previousData);
  restore("CORVI_PROJECTS", previousProjects);
  restore("CORVI_ORCHESTRATOR_AWAIT_MS", previousHorizon);
  restore("CORVI_ORCHESTRATOR_RECHECK_MS", previousRecheck);
  await rm(tmp, { recursive: true, force: true });
});

const repositories = (): FeedbackEntryDto["metadata"]["repositories"] => [
  { path: repo, location: "new", branch: { kind: "change" } },
];

/** A new entry in `workspace` about the sample repository (or about none), written at `at`. */
const newEntry = (
  workspace: string,
  description: string,
  options: { readonly bare?: boolean; readonly at?: string } = {},
): Promise<FeedbackEntryDto> =>
  runEffect(
    createFeedback(
      {
        description,
        source: "user",
        metadata: { workspace, repositories: options.bare === true ? [] : repositories() },
      },
      options.at === undefined ? new Date() : new Date(options.at),
    ),
  );

/** A project of the workspace with these repositories, the sample one unless told otherwise: its id. */
const projectIn = async (workspace: string, title = "Notes", paths = [repo]): Promise<string> =>
  (await runEffect(createProject(workspace, { title, repositories: paths }))).id;

/** A window opener that opens nothing and records what it was asked for. */
const recordingOpener = (): { readonly open: OpenHarnessWindow; readonly commands: string[] } => {
  const commands: string[] = [];
  return {
    commands,
    open: async (_owner, _directory, command) => {
      commands.push(command);
      return "w-test";
    },
  };
};

test("the prompt is refused while the orchestrator is not running: there is no pane to type it into", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "idle", name: "Idle" }] }, async () => {
    await expect(
      runEffect(submitOrchestratorPrompt(workspaceById("idle"), await projectIn("idle"))),
    ).rejects.toThrow("the orchestrator is not running: start it first");
  });
});

test("marking an entry for pickup needs a workflow and a repository, and null takes the mark off", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "marks", name: "Marks" }] }, async () => {
    const bare = await newEntry("marks", "No repository", { bare: true });
    await expect(
      runEffect(updateFeedback("marks", bare.id, { pickup: { workflow: "feature" } })),
    ).rejects.toThrow("automated pickup needs a repository");
    await expect(runEffect(updateFeedback("marks", bare.id, { pickup: { workflow: "  " } }))).rejects.toThrow(
      "automated pickup needs a workflow",
    );

    // The repository may arrive in the same edit as the mark.
    const marked = await runEffect(
      updateFeedback("marks", bare.id, {
        pickup: { workflow: " feature " },
        metadata: { repositories: repositories() },
      }),
    );
    expect(marked.pickup).toEqual({ workflow: "feature" });
    // An edit that does not name the mark keeps it.
    expect((await runEffect(updateFeedback("marks", bare.id, { tags: ["x"] }))).pickup).toEqual({
      workflow: "feature",
    });
    // A marked entry keeps a repository: taking the last one off would queue what cannot start.
    await expect(
      runEffect(updateFeedback("marks", bare.id, { metadata: { repositories: [] } })),
    ).rejects.toThrow("automated pickup needs a repository");
    const cleared = await runEffect(updateFeedback("marks", bare.id, { pickup: null }));
    expect(cleared.pickup).toBeUndefined();
    expect((await runEffect(readFeedback("marks", bare.id))).pickup).toBeUndefined();
    // Unmarked, it may lose its repositories again.
    expect(
      (await runEffect(updateFeedback("marks", bare.id, { metadata: { repositories: [] } }))).metadata
        .repositories,
    ).toEqual([]);
  });
});

test("an entry its user converts starts on its pickup workflow, else the default, and a missing one is reported", async () => {
  using errors = captureErrors();
  const workflowOfChange = async (changeId: string): Promise<string | undefined> =>
    (await runEffect(workflowOf((await runEffect(readChange(changeId)))!))).workflow?.template;
  await withRuntimeConfig({ workspaces: [{ id: "convert", name: "Convert" }] }, async () => {
    // Unmarked, in a workspace with no default workflow: no workflow, and nothing to report.
    const plain = await runEffect(
      convertFeedback("convert", (await newEntry("convert", "No workflow to start on", { bare: true })).id),
    );
    expect(plain.workflowProblem).toBeUndefined();
    expect(await workflowOfChange(plain.changeId)).toBeUndefined();
    // A template that is not there does not undo the convert: the change exists, and says why
    // it has no workflow.
    const lost = await newEntry("convert", "Marked with a template that is gone").then((entry) =>
      runEffect(updateFeedback("convert", entry.id, { pickup: { workflow: "nope" } })),
    );
    const reported = await runEffect(convertFeedback("convert", lost.id));
    expect(reported.workflowProblem).toStartWith('no workflow template "nope"');
    expect(reported.entry.convertedTo).toBe(reported.changeId);
    expect(await workflowOfChange(reported.changeId)).toBeUndefined();
    expect(errors.lines).toEqual([`feedback ${lost.id} → ${reported.changeId}: ${reported.workflowProblem}`]);
  });
  await withRuntimeConfig(
    { workspaces: [{ id: "convert", name: "Convert" }], defaultWorkflow: "feature" },
    async () => {
      // Unmarked: the workspace's default workflow, as the wizard attaches it.
      const defaulted = await runEffect(
        convertFeedback("convert", (await newEntry("convert", "Default workflow", { bare: true })).id),
      );
      expect(defaulted.workflowProblem).toBeUndefined();
      expect(await workflowOfChange(defaulted.changeId)).toBe("feature");
    },
  );
  // Marked and with a default: the entry's own workflow wins. The default named here is no
  // template at all, so falling back to it would be reported.
  await withRuntimeConfig(
    { workspaces: [{ id: "convert", name: "Convert" }], defaultWorkflow: "nope" },
    async () => {
      const marked = await newEntry("convert", "Marked, with a default beside it").then((entry) =>
        runEffect(updateFeedback("convert", entry.id, { pickup: { workflow: "feature" } })),
      );
      const picked = await runEffect(convertFeedback("convert", marked.id));
      expect(picked.workflowProblem).toBeUndefined();
      expect(await workflowOfChange(picked.changeId)).toBe("feature");
    },
  );
});

test("an agent its user asks for opens in front on the workflow, holds no slot until it works, and needs a workflow", async () => {
  await withRuntimeConfig(
    { workspaces: [{ id: "asked", name: "Asked" }], defaultWorkflow: "feature" },
    async () => {
      const intents: (string | undefined)[] = [];
      const commands: string[] = [];
      const open: OpenHarnessWindow = async (_owner, _directory, command, options) => {
        commands.push(command);
        intents.push(options.intent);
        return "w-test";
      };
      const converted = await runEffect(
        convertFeedback("asked", (await newEntry("asked", "Start it for me")).id),
      );
      const change = (await runEffect(readChange(converted.changeId)))!;
      expect(await runEffect(startRequestedAgent(change, open))).toBeUndefined();
      // On the "Follow the workflow" prompt, taking the change's active tab: the user asked.
      expect(commands).toHaveLength(1);
      expect(commands[0]).toContain("workflow");
      expect(intents).toEqual(["activate"]);
      // The user's own: not one the orchestrator started, and with no agent working (the window
      // here is a fake) it holds no working slot either.
      const status = await runEffect(orchestratorStatus(workspaceById("asked"), await projectIn("asked")));
      expect(status.changes).toEqual([]);
      expect(status.others).toEqual([]);

      // Without a workflow there is nothing to follow: no window, and the reason.
      const bare = await runEffect(
        convertFeedback("asked", (await newEntry("asked", "No workflow", { bare: true })).id),
      );
      const bareChange = (await runEffect(readChange(bare.changeId)))!;
      await runEffect(detachWorkflow(bareChange));
      expect(await runEffect(startRequestedAgent(bareChange, open))).toStartWith(
        "the change has no workflow for an agent to follow",
      );
      expect(commands).toHaveLength(1);
    },
  );
});

test("an entry converted by hand gives its mark up, and one that is a change cannot be marked or unmarked", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "byhand", name: "By hand" }] }, async () => {
    const workspace = workspaceById("byhand");
    const project = await projectIn("byhand");
    const marked = await newEntry("byhand", "Converted by its user").then((entry) =>
      runEffect(updateFeedback("byhand", entry.id, { pickup: { workflow: "feature" } })),
    );
    const converted = await runEffect(convertFeedback("byhand", marked.id));
    // Not the orchestrator's: the change is its user's, and counts against no cap.
    expect(converted.entry.pickup).toBeUndefined();
    // It starts on the workflow the entry was marked with, as a change made in the wizard starts
    // on the one chosen there: attached by its user, at the start.
    expect(converted.workflowProblem).toBeUndefined();
    const byHand = (await runEffect(readChange(converted.changeId)))!;
    const attached = (await runEffect(workflowOf(byHand))).workflow;
    expect(attached?.template).toBe("feature");
    expect(attached?.history.map((entry) => [entry.event, entry.by])).toEqual([["start", "user"]]);
    expect((await runEffect(orchestratorStatus(workspace, project))).changes).toEqual([]);
    await expect(
      runEffect(updateFeedback("byhand", marked.id, { pickup: { workflow: "feature" } })),
    ).rejects.toThrow("is already the change");

    // One the orchestrator started keeps its mark, which is how its change is known as started
    // by it: taking the mark off would drop a working change from the cap.
    const queued = await newEntry("byhand", "Picked up").then((entry) =>
      runEffect(updateFeedback("byhand", entry.id, { pickup: { workflow: "feature" } })),
    );
    const started = await runEffect(startEntry(workspace, project, queued.id, recordingOpener().open));
    expect((await runEffect(readFeedback("byhand", queued.id))).pickup).toEqual({ workflow: "feature" });
    await expect(runEffect(updateFeedback("byhand", queued.id, { pickup: null }))).rejects.toThrow(
      "is already the change",
    );
    // Any other edit goes through and leaves the mark alone.
    expect((await runEffect(updateFeedback("byhand", queued.id, { tags: ["kept"] }))).pickup).toEqual({
      workflow: "feature",
    });
    expect(
      (await runEffect(orchestratorStatus(workspace, project))).changes.map((one) => one.changeId),
    ).toEqual([started.changeId]);
  });
});

test("the registry's sweep of gone changes leaves an orchestrator's window alone, and it is not listed as a change", async () => {
  const key = ownerKey(orchestratorOwner("sweep", "notes"));
  const record = {
    id: "w-orchestrator",
    kind: "host" as const,
    panes: ["w-orchestrator"],
    activePane: "w-orchestrator",
    active: true,
    activity: false,
    createdAt: new Date().toISOString(),
  };
  saveWindows(key, [record]);
  saveWindows(ownerKey(changeOwner("gone-change")), [
    { ...record, id: "w-gone", panes: ["w-gone"], activePane: "w-gone" },
  ]);
  const listed = await allWindowsAsync();
  expect(registryRecords(key).map((one) => one.id)).toEqual(["w-orchestrator"]);
  expect(registryRecords(ownerKey(changeOwner("gone-change")))).toEqual([]);
  expect(Object.keys(listed)).not.toContain(key);
});

test("a start turns the entry into a change on its workflow with an agent told to follow it, and the cap refuses the next", async () => {
  await withRuntimeConfig(
    { workspaces: [{ id: "starts", name: "Starts", settings: { orchestratorMaxActive: 1 } }] },
    async () => {
      const workspace = workspaceById("starts");
      const project = await projectIn("starts");
      const make = (description: string, at: string): Promise<FeedbackEntryDto> =>
        newEntry("starts", description, { at }).then((entry) =>
          runEffect(updateFeedback("starts", entry.id, { pickup: { workflow: "feature" } })),
        );
      const first = await make("First fix", "2026-12-01T10:00:00.000Z");
      const second = await make("Second fix", "2026-12-01T11:00:00.000Z");

      const before = await runEffect(orchestratorStatus(workspace, project));
      expect(before.maxActive).toBe(1);
      expect(before.freeSlots).toBe(1);
      expect(before.queue.map((entry) => entry.id)).toEqual([first.id, second.id]);

      const opener = recordingOpener();
      const started = await runEffect(startEntry(workspace, project, first.id, opener.open));
      expect(started).toMatchObject({ entryId: first.id, started: true });
      const change = (await runEffect(readChange(started.changeId)))!;
      expect(change.workspace).toBe("starts");
      expect(change.project).toBe(project);
      // Attached once, by the start: the convert it ran attaches nothing of its own.
      expect(
        (await runEffect(workflowOf(change))).workflow?.history.map((entry) => [entry.event, entry.by]),
      ).toEqual([["start", "agent"]]);
      // The agent starts on the "Follow the workflow" prompt, on its command line.
      expect(opener.commands).toHaveLength(1);
      expect(opener.commands[0]).toContain("workflow");
      expect((await runEffect(readFeedback("starts", first.id))).convertedTo).toBe(started.changeId);

      // Just started: it holds the one slot before any reporter has spoken.
      const after = await runEffect(orchestratorStatus(workspace, project));
      expect(after.changes).toEqual([
        { changeId: started.changeId, entryId: first.id, title: change.title ?? change.id, state: "working" },
      ]);
      expect(after.freeSlots).toBe(0);
      expect(after.queue.map((entry) => entry.id)).toEqual([second.id]);
      expect(after.revision).not.toBe(before.revision);

      await expect(runEffect(startEntry(workspace, project, second.id, opener.open))).rejects.toThrow(
        "no free slot: 1 of 1 changes are working",
      );
      // Refused before anything was made: the entry is still queued.
      expect((await runEffect(readFeedback("starts", second.id))).convertedTo).toBeUndefined();
      await expect(runEffect(startEntry(workspace, project, first.id, opener.open))).rejects.toThrow(
        "already",
      );
      await expect(runEffect(startEntry(workspace, project, "f-none", opener.open))).rejects.toThrow(
        "no feedback entry f-none",
      );
    },
  );
});

test("a start that fails after the change was made says so, keeps the change, and takes no slot", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "halfway", name: "Halfway" }] }, async () => {
    const workspace = workspaceById("halfway");
    const project = await projectIn("halfway");
    const entry = await newEntry("halfway", "Names no such workflow").then((made) =>
      runEffect(updateFeedback("halfway", made.id, { pickup: { workflow: "no-such-workflow" } })),
    );
    const opener = recordingOpener();
    const result = await runEffect(startEntry(workspace, project, entry.id, opener.open));
    expect(result.started).toBe(false);
    // The answer names the step that failed, and why.
    expect(result.problem).toContain("attaching the workflow: ");
    expect(result.problem).toContain("no-such-workflow");
    expect(opener.commands).toEqual([]);
    expect(await runEffect(readChange(result.changeId))).not.toBeNull();

    // The change is the orchestrator's, with no agent and no grace: it waits, and holds no slot.
    const status = await runEffect(orchestratorStatus(workspace, project));
    expect(status.changes.map((change) => [change.changeId, change.state])).toEqual([
      [result.changeId, "waiting"],
    ]);
    expect(status.active).toBe(0);
    expect(status.queue).toEqual([]);
  });
});

test("a start on agy without Corvi's plugin opens no window: started false, with the fix, and no slot", async () => {
  const root = await testTempDir("orchestrator-reporter");
  const dirs = { opencode: join(root, "opencode"), antigravity: join(root, "agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  const config = {
    ...runtimeConfig(),
    workspaces: [{ id: "unreported", name: "Unreported" }],
    harnessProfileDefaults: { user: "builtin:antigravity" },
  };
  try {
    await withRuntime({ config, agentExtensions: { dirs, appRoot: root, repoint: false } }, async () => {
      const workspace = workspaceById("unreported");
      const project = await projectIn("unreported");
      const entry = await newEntry("unreported", "Would never report").then((made) =>
        runEffect(updateFeedback("unreported", made.id, { pickup: { workflow: "feature" } })),
      );
      const opener = recordingOpener();
      const result = await runEffect(startEntry(workspace, project, entry.id, opener.open));
      expect(result.started).toBe(false);
      expect(result.problem).toContain("opening the agent's window: ");
      expect(result.problem).toContain("bun run extension:install:antigravity");
      expect(opener.commands).toEqual([]);
      const status = await runEffect(orchestratorStatus(workspace, project));
      expect(status.active).toBe(0);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("await answers at once for a stale revision, when the status changes, and timeout at the horizon", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "waits", name: "Waits" }] }, async () => {
    const workspace = workspaceById("waits");
    const project = await projectIn("waits");
    process.env.CORVI_ORCHESTRATOR_RECHECK_MS = "20";
    process.env.CORVI_ORCHESTRATOR_AWAIT_MS = "150";
    const status = await runEffect(orchestratorStatus(workspace, project));

    expect((await runEffect(awaitStatusChange(workspace, project, "stale"))).outcome).toBe("changed");

    const quiet = await runEffect(awaitStatusChange(workspace, project, status.revision));
    expect(quiet.outcome).toBe("timeout");
    expect(quiet.status.revision).toBe(status.revision);

    // An entry marked while the wait is parked is what it answers with.
    process.env.CORVI_ORCHESTRATOR_AWAIT_MS = "10000";
    const parked = runEffect(awaitStatusChange(workspace, project, status.revision));
    const entry = await newEntry("waits", "Arrives late");
    await runEffect(updateFeedback("waits", entry.id, { pickup: { workflow: "feature" } }));
    const woken = await parked;
    expect(woken.outcome).toBe("changed");
    expect(woken.status.queue.map((one) => one.id)).toEqual([entry.id]);
  });
});

test("a project's queue holds the entries about its repositories only, and what no project covers is said", () => {
  const about = (id: string, ...paths: readonly string[]): FeedbackEntryDto =>
    entryOf({
      id,
      pickup,
      metadata: {
        workspace: "ws",
        repositories: paths.map((path) => ({ path, location: "new", branch: { kind: "change" } })),
      },
    });
  const entries = [
    about("a", "/one"),
    about("b", "/one", "/two/"),
    about("c", "/two"),
    about("d", "/one", "/three"),
  ];
  const reading = readingOf(entries, [], 3, 1_000_000);
  const both = { id: "both", repositories: ["/one", "/two"] };
  const one = { id: "one", repositories: ["/one"] };
  const queued = (project: typeof both): readonly string[] =>
    statusFrom(reading, project).queue.map(({ id }) => id);
  expect(queued(both)).toEqual(["a", "b", "c"]);
  // An entry in two projects waits for both.
  expect(queued(one)).toEqual(["a"]);
  expect(queued({ id: "none", repositories: [] })).toEqual([]);

  const free = statusFrom(reading, one);
  expect(startRefusal(free, one, entries[1], "b")).toBe(
    "feedback b is also about /two/, which the project one does not have",
  );
  expect(overviewFrom(reading, [both, one])).toMatchObject({
    projects: [
      { project: "both", queued: 3, open: 0 },
      { project: "one", queued: 1, open: 0 },
    ],
    uncovered: ["d"],
  });
  expect(overviewFrom(reading, []).uncovered).toEqual(["a", "b", "c", "d"]);
});

test("the workspace's orchestrators share its caps, and each sees its own changes", () => {
  const entries = [
    entryOf({ id: "a", pickup, convertedTo: "c-a" }),
    entryOf({ id: "b", pickup, convertedTo: "c-b", createdAt: "2026-12-01T11:00:00.000Z" }),
    entryOf({ id: "q", pickup }),
  ];
  const change = { open: true, agentSilent: false, agentSeenWorking: true };
  const at = (otherWorks: boolean, maxOpen?: number): WorkspaceReading =>
    readingOf(
      entries,
      [
        { ...change, changeId: "c-a", title: "A", agentWorking: true },
        { ...change, changeId: "c-b", title: "B", agentWorking: otherWorks, project: "other" },
      ],
      2,
      1_000_000,
      maxOpen === undefined ? {} : { maxOpen },
    );
  const mine = statusFrom(at(true), PROJECT);
  expect(mine.changes.map((one) => one.changeId)).toEqual(["c-a"]);
  expect(mine.others).toEqual([{ changeId: "c-b", title: "B" }]);
  expect([mine.active, mine.open, mine.freeSlots]).toEqual([2, 2, 0]);
  // From the other project it is the other way round, under the same count.
  const theirs = statusFrom(at(true), { id: "other", repositories: ["/repo"] });
  expect(theirs.changes.map((one) => one.changeId)).toEqual(["c-b"]);
  expect([theirs.active, theirs.open, theirs.freeSlots]).toEqual([2, 2, 0]);

  // One that waits holds no working slot, but counts as open for every project.
  const waiting = statusFrom(at(false), PROJECT);
  expect([waiting.others, waiting.active, waiting.freeSlots]).toEqual([[], 1, 1]);
  const capped = statusFrom(at(false, 2), PROJECT);
  expect(capped.freeSlots).toBe(0);
  expect(overviewFrom(at(false, 2), [PROJECT])).toMatchObject({
    active: 1,
    open: 2,
    maxOpen: 2,
    freeSlots: 0,
  });
});

test("an entry two projects cover starts once, in the first that asks; an archived or missing project starts none", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "shared", name: "Shared" }] }, async () => {
    const workspace = workspaceById("shared");
    const [first, second] = [await projectIn("shared", "First"), await projectIn("shared", "Second")];
    const mark = async (description: string): Promise<string> => {
      const { id } = await newEntry("shared", description);
      await runEffect(updateFeedback("shared", id, { pickup: { workflow: "feature" } }));
      return id;
    };
    const entry = await mark("Wanted by both");
    const { open } = recordingOpener();
    const answers = await Promise.allSettled(
      [first, second].map((project) => runEffect(startEntry(workspace, project, entry, open))),
    );
    const started = answers.filter((one) => one.status === "fulfilled");
    expect(started).toHaveLength(1);
    expect(String(answers.find((one) => one.status === "rejected")?.reason)).toContain(
      "is already the change",
    );
    const owner = answers[0]?.status === "fulfilled" ? first : second;
    expect((await runEffect(readChange(started[0]!.value.changeId)))?.project).toBe(owner);

    const waiting = await mark("Left alone");
    const { revision } = await runEffect(readProject("shared", first));
    await runEffect(updateProject("shared", first, { revision, archived: true }));
    await expect(runEffect(startEntry(workspace, first, waiting, open))).rejects.toThrow("is archived");
    await expect(runEffect(startEntry(workspace, "nope", waiting, open))).rejects.toThrow("no project nope");
    await expect(runEffect(startOrchestrator(workspace, first))).rejects.toThrow("is archived");
    expect((await runEffect(readFeedback("shared", waiting))).convertedTo).toBeUndefined();

    const overview = await runEffect(orchestratorOverview(workspace));
    expect(overview.projects).toEqual([
      { project: second, title: "Second", running: false, queued: 1, open: owner === second ? 1 : 0 },
    ]);
    expect(overview.uncovered).toEqual([]);
  });
});

test("the orchestrator's prompt says whose it is, and to keep what must be remembered in the project", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "told", name: "Told" }] }, async () => {
    const project = await runEffect(readProject("told", await projectIn("told", "Long lived")));
    const prompt = orchestratorPrompt(workspaceById("told"), project);
    expect(prompt).toContain('the Corvi project "Long lived" (long-lived), in the workspace "Told" (told)');
    expect(prompt).toContain("Read PROJECT.md");
    expect(prompt).toContain("must remember goes in a file there");
  });
});
