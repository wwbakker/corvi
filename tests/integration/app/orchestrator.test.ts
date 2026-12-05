import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { serverInstructions, toolDefinitions } from "../../../apps/cli-and-mcp/src/mcp/tools.ts";
import { readChange } from "../../../apps/server/src/change/server/index.ts";
import { workflowOf } from "../../../apps/server/src/change-workflow/server/workflow.ts";
import { convertFeedback } from "../../../apps/server/src/feedback/server/convert.ts";
import {
  createFeedback,
  readFeedback,
  updateFeedback,
} from "../../../apps/server/src/feedback/server/store.ts";
import type { OpenHarnessWindow } from "../../../apps/server/src/harnesses/server/env.ts";
import { awaitStatusChange } from "../../../apps/server/src/orchestrator/server/await.ts";
import {
  START_GRACE_MS,
  queueOf,
  startRefusal,
  stateOf,
  statusFrom,
  type ChangeObservation,
} from "../../../apps/server/src/orchestrator/server/model.ts";
import { copyBuiltins } from "../../../apps/server/src/settings/server/builtinCopies.ts";
import { problems } from "../../../apps/server/src/settings/server/settings.ts";
import { startEntry } from "../../../apps/server/src/orchestrator/server/start.ts";
import { orchestratorStatus } from "../../../apps/server/src/orchestrator/server/status.ts";
import {
  changeOwner,
  orchestratorOwner,
  ownerKey,
  ownerOfKey,
} from "../../../apps/server/src/terminals/server/owner.ts";
import {
  records as registryRecords,
  save as saveWindows,
} from "../../../apps/server/src/terminals/server/registry.ts";
import { allWindowsAsync } from "../../../apps/server/src/terminals/server/window-reads.ts";
import { workspaceById } from "../../../apps/server/src/workspace/server/index.ts";
import { runEffect, runSh, useOwnChangeRoot, withRuntimeConfig } from "../helpers.ts";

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
  new Map(list.map((one) => [one.changeId, one]));

const statusOf = (
  entries: readonly FeedbackEntryDto[],
  observations: readonly ChangeObservation[],
  maxActive = 3,
  now = 1_000_000,
): OrchestratorStatusDto =>
  statusFrom({ workspace: "ws", maxActive, entries, observations: observed(observations), now });

test("the queue is the marked entries that are still open and not yet a change, oldest first", () => {
  const entries = [
    entryOf({ id: "newer", pickup, createdAt: "2026-12-03T10:00:00.000Z" }),
    entryOf({ id: "unmarked" }),
    entryOf({ id: "older", pickup, createdAt: "2026-12-02T10:00:00.000Z" }),
    entryOf({ id: "dismissed", pickup, status: "dismissed" }),
    entryOf({ id: "started", pickup, status: "done", convertedTo: "c-1" }),
  ];
  expect(queueOf(entries).map((entry) => entry.id)).toEqual(["older", "newer"]);
});

test("a started change is working while an agent says so or it was just started, else waiting, and done when closed", () => {
  const now = 5_000_000;
  const open = { changeId: "c", open: true, title: "C" };
  expect(stateOf({ ...open, agentWorking: true, agentReported: true }, now)).toBe("working");
  expect(stateOf({ ...open, agentWorking: false, agentReported: false }, now)).toBe("waiting");
  // The grace: no reporter has spoken yet, but the start is recent.
  expect(stateOf({ ...open, agentWorking: false, agentReported: false, startedAt: now - 1_000 }, now)).toBe(
    "working",
  );
  expect(
    stateOf({ ...open, agentWorking: false, agentReported: false, startedAt: now - START_GRACE_MS }, now),
  ).toBe("waiting");
  // The grace ends with the first report: an agent that asked a question is waiting already.
  expect(stateOf({ ...open, agentWorking: false, agentReported: true, startedAt: now - 1_000 }, now)).toBe(
    "waiting",
  );
  expect(
    stateOf({ changeId: "c", open: false, title: "C", agentWorking: true, agentReported: true }, now),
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
      { changeId: "c-a", open: true, title: "A", agentWorking: true, agentReported: true },
      { changeId: "c-b", open: true, title: "B", agentWorking: false, agentReported: false },
      { changeId: "c-c", open: false, title: "C", agentWorking: false, agentReported: false },
      { changeId: "c-hand", open: true, title: "Hand", agentWorking: true, agentReported: true },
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
      { changeId: "c-a", open: true, title: "A", agentWorking: true, agentReported: true },
      { changeId: "c-b", open: true, title: "B", agentWorking: true, agentReported: true },
    ],
    1,
  );
  expect(over.active).toBe(2);
  expect(over.freeSlots).toBe(0);
});

test("the revision names one status: it moves with a change's state, the queue and the cap, and with nothing else", () => {
  const entries = [entryOf({ id: "a", pickup, convertedTo: "c-a" }), entryOf({ id: "q", pickup })];
  const working = [{ changeId: "c-a", open: true, title: "A", agentWorking: true, agentReported: true }];
  const base = statusOf(entries, working);
  expect(statusOf(entries, working, 3, 2_000_000).revision).toBe(base.revision);
  expect(
    statusOf(entries, [
      { changeId: "c-a", open: true, title: "A", agentWorking: false, agentReported: false },
    ]).revision,
  ).not.toBe(base.revision);
  expect(statusOf(entries, working, 4).revision).not.toBe(base.revision);
  expect(statusOf([entries[0]!], working).revision).not.toBe(base.revision);
  const edited = [entries[0]!, { ...entries[1]!, updatedAt: "2026-12-02T00:00:00.000Z" }];
  expect(statusOf(edited, working).revision).not.toBe(base.revision);
});

test("a start is refused for an entry that cannot be started, and when no slot is free", () => {
  const free = statusOf([], []);
  const full = statusOf(
    [entryOf({ id: "a", pickup, convertedTo: "c-a" })],
    [{ changeId: "c-a", open: true, title: "A", agentWorking: true, agentReported: true }],
    1,
  );
  const queued = entryOf({ id: "q", pickup });
  expect(startRefusal(free, queued, "q")).toBeUndefined();
  expect(startRefusal(free, undefined, "nope")).toContain("no feedback entry nope");
  expect(startRefusal(free, entryOf({ id: "u" }), "u")).toContain("not marked");
  expect(startRefusal(free, entryOf({ id: "d", pickup, status: "dismissed" }), "d")).toContain("dismissed");
  expect(startRefusal(free, entryOf({ id: "c", pickup, convertedTo: "c-1" }), "c")).toContain("already");
  expect(
    startRefusal(free, entryOf({ id: "r", pickup, metadata: { workspace: "ws", repositories: [] } }), "r"),
  ).toContain("no repository");
  expect(startRefusal(full, queued, "q")).toBe("no free slot: 1 of 1 changes are working");
});

test("a window's owner is a change or a workspace's orchestrator, and its key reads back as the same owner", () => {
  expect(ownerKey(changeOwner("PROJ-1"))).toBe("PROJ-1");
  expect(ownerOfKey("PROJ-1")).toEqual({ role: "change", changeId: "PROJ-1" });
  const orchestrator = orchestratorOwner("personal");
  expect(ownerOfKey(ownerKey(orchestrator))).toEqual({ role: "orchestrator", workspace: "personal" });
  // No change id can be an orchestrator's key: a change id names a directory.
  expect(ownerKey(orchestrator)).toContain("/");
});

test("the orchestrator's pane is offered its own tools, and a change's pane is not offered them", () => {
  const orchestrator = toolDefinitions({ role: "orchestrator", workspace: "personal" });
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
  expect(operationsOf("feedback")).not.toContain("convert");
  expect(operationsOf("feedback")).not.toContain("delete");
  expect(serverInstructions({ role: "orchestrator", workspace: "personal" })).toContain(
    "feedback orchestrator of the Corvi workspace personal",
  );

  for (const role of [{ role: "change", changeId: "PROJ-1" }, { role: "none" }] as const) {
    const names = toolDefinitions(role).map((tool) => tool.name);
    expect(names).not.toContain("orchestrator");
    expect(names).toEqual(["change", "workflow", "subagent", "action", "setup", "feedback"]);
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

let tmp: string;
let repo: string;
const previousData = process.env.CORVI_WORKSPACES_DATA;
const previousHorizon = process.env.CORVI_ORCHESTRATOR_AWAIT_MS;
const previousRecheck = process.env.CORVI_ORCHESTRATOR_RECHECK_MS;

const restore = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

beforeAll(async () => {
  tmp = await useOwnChangeRoot("orchestrator");
  process.env.CORVI_WORKSPACES_DATA = join(tmp, "workspaces-data");
  repo = join(tmp, "sample-repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await Bun.write(join(repo, "README.md"), "hello\n");
  await runSh(["git", "add", "."], repo);
  await runSh(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"], repo);
  // The shipped workflow templates and the "workflow" action run from their global copies, as the
  // server makes them on start.
  await runEffect(copyBuiltins);
});

afterAll(async () => {
  restore("CORVI_WORKSPACES_DATA", previousData);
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

test("an entry converted by hand gives its mark up, and one that is a change cannot be marked or unmarked", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "byhand", name: "By hand" }] }, async () => {
    const workspace = workspaceById("byhand");
    const marked = await newEntry("byhand", "Converted by its user").then((entry) =>
      runEffect(updateFeedback("byhand", entry.id, { pickup: { workflow: "feature" } })),
    );
    const converted = await runEffect(convertFeedback("byhand", marked.id));
    // Not the orchestrator's: the change is its user's, and counts against no cap.
    expect(converted.entry.pickup).toBeUndefined();
    expect((await runEffect(orchestratorStatus(workspace))).changes).toEqual([]);
    await expect(
      runEffect(updateFeedback("byhand", marked.id, { pickup: { workflow: "feature" } })),
    ).rejects.toThrow("is already the change");

    // One the orchestrator started keeps its mark, which is how its change is known as started
    // by it: taking the mark off would drop a working change from the cap.
    const queued = await newEntry("byhand", "Picked up").then((entry) =>
      runEffect(updateFeedback("byhand", entry.id, { pickup: { workflow: "feature" } })),
    );
    const started = await runEffect(startEntry(workspace, queued.id, recordingOpener().open));
    expect((await runEffect(readFeedback("byhand", queued.id))).pickup).toEqual({ workflow: "feature" });
    await expect(runEffect(updateFeedback("byhand", queued.id, { pickup: null }))).rejects.toThrow(
      "is already the change",
    );
    // Any other edit goes through and leaves the mark alone.
    expect((await runEffect(updateFeedback("byhand", queued.id, { tags: ["kept"] }))).pickup).toEqual({
      workflow: "feature",
    });
    expect((await runEffect(orchestratorStatus(workspace))).changes.map((one) => one.changeId)).toEqual([
      started.changeId,
    ]);
  });
});

test("the registry's sweep of gone changes leaves an orchestrator's window alone, and it is not listed as a change", async () => {
  const key = ownerKey(orchestratorOwner("sweep"));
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
  saveWindows("gone-change", [{ ...record, id: "w-gone", panes: ["w-gone"], activePane: "w-gone" }]);
  const listed = await allWindowsAsync();
  expect(registryRecords(key).map((one) => one.id)).toEqual(["w-orchestrator"]);
  expect(registryRecords("gone-change")).toEqual([]);
  expect(Object.keys(listed)).not.toContain(key);
});

test("a start turns the entry into a change on its workflow with an agent told to follow it, and the cap refuses the next", async () => {
  await withRuntimeConfig(
    { workspaces: [{ id: "starts", name: "Starts", settings: { orchestratorMaxActive: 1 } }] },
    async () => {
      const workspace = workspaceById("starts");
      const make = (description: string, at: string): Promise<FeedbackEntryDto> =>
        newEntry("starts", description, { at }).then((entry) =>
          runEffect(updateFeedback("starts", entry.id, { pickup: { workflow: "feature" } })),
        );
      const first = await make("First fix", "2026-12-01T10:00:00.000Z");
      const second = await make("Second fix", "2026-12-01T11:00:00.000Z");

      const before = await runEffect(orchestratorStatus(workspace));
      expect(before.maxActive).toBe(1);
      expect(before.freeSlots).toBe(1);
      expect(before.queue.map((entry) => entry.id)).toEqual([first.id, second.id]);

      const opener = recordingOpener();
      const started = await runEffect(startEntry(workspace, first.id, opener.open));
      expect(started).toMatchObject({ entryId: first.id, started: true });
      const change = (await runEffect(readChange(started.changeId)))!;
      expect(change.workspace).toBe("starts");
      expect((await runEffect(workflowOf(change))).workflow).not.toBeNull();
      // The agent starts on the "Follow the workflow" prompt, on its command line.
      expect(opener.commands).toHaveLength(1);
      expect(opener.commands[0]).toContain("workflow");
      expect((await runEffect(readFeedback("starts", first.id))).convertedTo).toBe(started.changeId);

      // Just started: it holds the one slot before any reporter has spoken.
      const after = await runEffect(orchestratorStatus(workspace));
      expect(after.changes).toEqual([
        { changeId: started.changeId, entryId: first.id, title: change.title ?? change.id, state: "working" },
      ]);
      expect(after.freeSlots).toBe(0);
      expect(after.queue.map((entry) => entry.id)).toEqual([second.id]);
      expect(after.revision).not.toBe(before.revision);

      await expect(runEffect(startEntry(workspace, second.id, opener.open))).rejects.toThrow(
        "no free slot: 1 of 1 changes are working",
      );
      // Refused before anything was made: the entry is still queued.
      expect((await runEffect(readFeedback("starts", second.id))).convertedTo).toBeUndefined();
      await expect(runEffect(startEntry(workspace, first.id, opener.open))).rejects.toThrow("already");
      await expect(runEffect(startEntry(workspace, "f-none", opener.open))).rejects.toThrow(
        "no feedback entry f-none",
      );
    },
  );
});

test("a start that fails after the change was made says so, keeps the change, and takes no slot", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "halfway", name: "Halfway" }] }, async () => {
    const workspace = workspaceById("halfway");
    const entry = await newEntry("halfway", "Names no such workflow").then((made) =>
      runEffect(updateFeedback("halfway", made.id, { pickup: { workflow: "no-such-workflow" } })),
    );
    const opener = recordingOpener();
    const result = await runEffect(startEntry(workspace, entry.id, opener.open));
    expect(result.started).toBe(false);
    // The answer names the step that failed, and why.
    expect(result.problem).toContain("attaching the workflow: ");
    expect(result.problem).toContain("no-such-workflow");
    expect(opener.commands).toEqual([]);
    expect(await runEffect(readChange(result.changeId))).not.toBeNull();

    // The change is the orchestrator's, with no agent and no grace: it waits, and holds no slot.
    const status = await runEffect(orchestratorStatus(workspace));
    expect(status.changes.map((change) => [change.changeId, change.state])).toEqual([
      [result.changeId, "waiting"],
    ]);
    expect(status.active).toBe(0);
    expect(status.queue).toEqual([]);
  });
});

test("await answers at once for a stale revision, when the status changes, and timeout at the horizon", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "waits", name: "Waits" }] }, async () => {
    const workspace = workspaceById("waits");
    process.env.CORVI_ORCHESTRATOR_RECHECK_MS = "20";
    process.env.CORVI_ORCHESTRATOR_AWAIT_MS = "150";
    const status = await runEffect(orchestratorStatus(workspace));

    expect((await runEffect(awaitStatusChange(workspace, "stale"))).outcome).toBe("changed");

    const quiet = await runEffect(awaitStatusChange(workspace, status.revision));
    expect(quiet.outcome).toBe("timeout");
    expect(quiet.status.revision).toBe(status.revision);

    // An entry marked while the wait is parked is what it answers with.
    process.env.CORVI_ORCHESTRATOR_AWAIT_MS = "10000";
    const parked = runEffect(awaitStatusChange(workspace, status.revision));
    const entry = await newEntry("waits", "Arrives late");
    await runEffect(updateFeedback("waits", entry.id, { pickup: { workflow: "feature" } }));
    const woken = await parked;
    expect(woken.outcome).toBe("changed");
    expect(woken.status.queue.map((one) => one.id)).toEqual([entry.id]);
  });
});
