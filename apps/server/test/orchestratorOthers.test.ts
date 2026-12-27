/** The orchestrator's working count over real host windows: a change of yours whose agent works
 * takes a slot, one that waits does not, one in another workspace never does; and an agent window
 * the server has heard nothing from is marked silent, which the restart grace counts as working. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";

import type { Change } from "@corvi/changes/record";
import { closeHostClient, hostClient } from "@corvi/terminals/node/host-connection";

import { changeDir, writeChange } from "../src/change/server/index.ts";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type { OrchestratorStatusDto } from "@corvi/contracts/orchestrator";

import { eventsWritten } from "../src/event-log/server/record.ts";
import { eventsDirectory, readEvents } from "../src/event-log/server/store.ts";
import { startRefusal } from "../src/orchestrator/server/model.ts";
import { statusOfEntries } from "../src/orchestrator/server/status.ts";
import { endWorkspaceOrchestrators } from "../src/orchestrator/server/workspace-wide.ts";
import { changeOwner, orchestratorOwner } from "../src/terminals/server/owner.ts";
import { clearStatus, setStatus } from "../src/terminals/server/status.ts";
import { listWindowsAsync } from "../src/terminals/server/window-reads.ts";
import { newWindowRunningAsync } from "../src/terminals/server/windows.ts";
import { workspaceById, type Workspace } from "../src/workspace/server/index.ts";
import { testTempDir, useOwnChangeRoot, waitFor, withRuntimeConfig } from "./helpers.ts";
import { Effect } from "effect";

let tmp: string;

beforeAll(async () => {
  tmp = await testTempDir("orchestrator-others");
  await useOwnChangeRoot("orchestrator-others");
});

afterAll(async () => {
  await closeHostClient();
  await rm(tmp, { recursive: true, force: true });
});

const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromise(effect as Effect.Effect<A>);

/** A change of `workspace` made by hand, with an agent window (a `sleep` launched as pi). Answers
 * the window's active pane session and its incarnation. */
const handChange = async (
  id: string,
  workspace: string,
): Promise<{ readonly session: string; readonly incarnation: number }> => {
  const change = {
    id,
    branch: id,
    title: `Change ${id}`,
    workspace,
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-12-01T00:00:00.000Z",
  } as Change;
  await mkdir(changeDir(change), { recursive: true });
  await run(writeChange(change));
  await newWindowRunningAsync(changeOwner(id), changeDir(change), "sleep 600", { agent: "pi" });
  const [window] = await listWindowsAsync(changeOwner(id));
  const session = (await (await hostClient()).list()).find((one) => one.id === window?.activePane);
  return { session: session!.id, incarnation: session!.incarnation };
};

const PROJECT = { id: "notes", repositories: ["/repo"] };
const statusIn = (workspace: Workspace): Effect.Effect<OrchestratorStatusDto, unknown> =>
  statusOfEntries(workspace, PROJECT, []);

const at = (): string => new Date().toISOString();

test("a change of yours whose agent works takes a working slot; waiting, or in another workspace, it does not", async () => {
  await withRuntimeConfig(
    {
      workspaces: [
        { id: "mine", name: "Mine" },
        { id: "elsewhere", name: "Elsewhere" },
      ],
      orchestratorMaxActive: 1,
      orchestratorCooldownSeconds: 0,
    },
    async () => {
      const workspace = workspaceById("mine");
      const mine = await handChange("HAND-1", "mine");
      const away = await handChange("AWAY-1", "elsewhere");

      // An agent window nobody has heard from is silent; a status, or a clear, is hearing from it.
      const [silent] = await listWindowsAsync(changeOwner("HAND-1"));
      expect(silent).toMatchObject({ agent: true, silent: true });
      clearStatus(mine.session, mine.incarnation);
      expect((await listWindowsAsync(changeOwner("HAND-1")))[0]?.silent).toBeUndefined();

      setStatus(mine.session, mine.incarnation, { state: "waiting", at: at() });
      setStatus(away.session, away.incarnation, { state: "working", at: at() });
      const waiting = await run(statusIn(workspace));
      expect(waiting.others).toEqual([]);
      expect(waiting.active).toBe(0);
      expect(waiting.freeSlots).toBe(1);

      setStatus(mine.session, mine.incarnation, { state: "working", at: at() });
      const working = await run(statusIn(workspace));
      expect(working.others).toEqual([{ changeId: "HAND-1", title: "Change HAND-1" }]);
      expect(working.active).toBe(1);
      expect(working.open).toBe(0);
      expect(working.freeSlots).toBe(0);
      expect(working.revision).not.toBe(waiting.revision);
      // At the cap, a start is refused, and the refusal says whose change holds the slot.
      const queued = {
        id: "q",
        kind: "issue",
        status: "open",
        source: "user",
        description: "Queued",
        tags: [],
        images: [],
        metadata: {
          workspace: "mine",
          repositories: [{ path: "/repo", location: "new", branch: { kind: "change" } }],
        },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
        pickup: { workflow: "feature" },
      } satisfies FeedbackEntryDto;
      expect(startRefusal(working, PROJECT, queued, "q")).toBe(
        "no free slot: 1 of 1 changes are working (1 not started by this orchestrator)",
      );
    },
  );
}, 60_000);

test("an agent window not heard from starts no cooldown: once it says it waits, its slot is free", async () => {
  await withRuntimeConfig(
    {
      // The other test's changes keep workspaces of their own: one that is gone falls back to the first.
      workspaces: [
        { id: "quiet", name: "Quiet" },
        { id: "mine", name: "Mine" },
        { id: "elsewhere", name: "Elsewhere" },
      ],
      orchestratorMaxActive: 1,
      orchestratorCooldownSeconds: 600,
    },
    async () => {
      const workspace = workspaceById("quiet");
      const { session, incarnation } = await handChange("QUIET-1", "quiet");
      expect((await listWindowsAsync(changeOwner("QUIET-1")))[0]?.silent).toBe(true);
      await run(statusIn(workspace));
      setStatus(session, incarnation, { state: "waiting", at: at() });
      const status = await run(statusIn(workspace));
      expect(status.others).toEqual([]);
      expect(status.freeSlots).toBe(1);
    },
  );
}, 60_000);

test("the log has whose orchestrator a window opened for is", async () => {
  await newWindowRunningAsync(orchestratorOwner("quiet", "logged"), tmp, "sleep 600", { agent: "pi" });
  await eventsWritten();
  const { events } = await readEvents(eventsDirectory(), {
    matches: (event) => event.kind === "terminal.opened" && event.project === "logged",
    limit: 10,
  });
  expect(events).toEqual([expect.objectContaining({ workspace: "quiet", orchestrator: true })]);
}, 60_000);

test("the orchestrator of a whole workspace, from before projects had their own, is ended; the others go on", async () => {
  const client = await hostClient();
  const idle = { cwd: tmp, command: ["sleep", "600"], cols: 80, rows: 24, env: {} };
  await client.open("w-old", {
    ...idle,
    metadata: { change: "orchestrator/quiet", window: "w-old", pane: "w-old" },
  });
  await newWindowRunningAsync(orchestratorOwner("quiet", "notes"), tmp, "sleep 600", {});
  await newWindowRunningAsync(changeOwner("STARTED-BY-IT"), tmp, "sleep 600", {});
  const alive = async (): Promise<readonly (string | undefined)[]> =>
    (await client.list()).filter((session) => session.alive).map((session) => session.metadata?.change);
  expect(await alive()).toContain("orchestrator/quiet");

  await run(endWorkspaceOrchestrators);
  await waitFor("the old orchestrator to end", async () => !(await alive()).includes("orchestrator/quiet"));
  expect(await alive()).toEqual(expect.arrayContaining(["orchestrator/quiet/notes", "STARTED-BY-IT"]));
}, 60_000);
