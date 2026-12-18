/** The subagent instance composition: create, message flow, the delivery cursor, and the waiter
 * registry. The default launcher is a fake — the only part that touches the terminal substrate —
 * so most of these run without a host or a harness; one test opens a real host session to pin
 * discovery, presentation and close. */
import { beforeAll, afterAll, expect, test } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { join } from "node:path";
import { Effect, Exit, Scope } from "effect";

import {
  closeSubagent,
  createSubagent,
  launchPrompt,
  listSubagents,
  showSubagent,
  openSubagent,
  subagentLaunch,
  type SubagentLauncher,
} from "../src/subagents/server/instances.ts";
import {
  nextForSubagent,
  recordTurn,
  resultOfSubagent,
  sendToSubagent,
  awaitReady,
} from "../src/subagents/server/turns.ts";
import { closeHostClient, hostClient } from "@corvi/terminals/node/host-connection";
import { liveSubagents, newSubagentWindow } from "../src/terminals/server/index.ts";
import { applyStatus, setStatus } from "../src/terminals/server/status.ts";
import { listWindowsAsync } from "../src/terminals/server/window-reads.ts";
import { newWindowAsync, writeToHostWindow } from "../src/terminals/server/windows.ts";
import {
  createInstance,
  claimInbound,
  readInstance,
  instanceDir,
  appendMessageAndPatch,
  releaseClaim,
  writeRecord,
} from "@corvi/agents/node";
import { pendingInbound, type SubagentRecord } from "@corvi/agents/instance";
import { typedTurn } from "@corvi/agents/harness";
import { BadRequestError } from "@corvi/contracts/errors";
import { waiterCount } from "../src/subagents/server/waiters.ts";
import { subagentsRoutes } from "../src/subagents/routes.ts";
import {
  claimIsStale,
  LAUNCHING,
  startingFor,
  watchWaitingSubagents,
} from "../src/subagents/server/typed.ts";
import { AWAIT_INSTRUCTIONS } from "../src/subagents/server/prompt.ts";
import { changeDir, writeChange } from "../src/change/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { budget, captureErrors, testTempDir, until, waitFor, withEnv, withRuntime } from "./helpers.ts";
import { configPath, reloadConfigSync } from "../src/workspace/server/index.ts";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { changeOwner } from "../src/terminals/server/owner.ts";

/** A launcher that returns a fake window id, so create/open work without a host or a harness. The
 * caller persists the id and the `opened` entry under the lock. */
/** The change's workspace's folder (the default workspace's): where these tests' profiles live. */
const workspaceDir = (): string => join(dirname(configPath()), "workspaces", "default");

const fakeLauncher: SubagentLauncher = () => Effect.succeed("@fake");

/** A launcher that opens a real host session running `sleep` in the subagent's directory, with
 * the metadata and env the server's own subagent launcher sets. */
const hostLauncher: SubagentLauncher = (change, record: SubagentRecord) =>
  newSubagentWindow(changeOwner(change.id), {
    changeDir: changeDir(change),
    cwd: instanceDir(changeDir(change), record.id),
    subagentId: record.id,
    label: record.label,
    command: ["sh", "-c", "sleep 30"],
  }).pipe(Effect.mapError((failure) => new BadRequestError({ message: failure.message })));

// The env this file mutates, saved so a co-located test file does not inherit it (bun runs the
// files of a run in one process).
const savedHostRuntime = process.env.CORVI_HOST_RUNTIME;
const restoreEnv = (): void => {
  if (savedHostRuntime === undefined) delete process.env.CORVI_HOST_RUNTIME;
  else process.env.CORVI_HOST_RUNTIME = savedHostRuntime;
};

let tmp: string;
let change: Change;

beforeAll(async () => {
  // The host owns the pty outside Bun; the tests point the server's host client at Node.
  process.env.CORVI_HOST_RUNTIME = "node";
  tmp = await testTempDir("subagents-instances");
  change = {
    id: "PROJ-sub",
    branch: "PROJ-sub",
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  await mkdir(changeDir(change), { recursive: true });
  // The shipped reviewer is turned off; these tests run a workspace copy of it switched on, as a
  // user does before an agent may use it.
  await mkdir(join(workspaceDir(), "subagents"), { recursive: true });
  await writeFile(
    join(workspaceDir(), "subagents", "reviewer.subagent.md"),
    (await readFile(join(builtinSubagentProfilesDir(), "reviewer.subagent.md"), "utf8")).replace(
      "enabled: false\n",
      "",
    ),
  );
});

afterAll(async () => {
  // The host is the test file's only one; shutting it down kills every subagent session it owns
  // and leaves no process behind.
  await closeHostClient();
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromise(effect as Effect.Effect<A>);

/** A fresh instance with the (switched on) shipped reviewer profile and one orchestrator message. */
const fresh = async (): Promise<string> => {
  const created = await run(
    createSubagent(change, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
  );
  return created.id;
};

/** A subagent with a live window — a host session running `sleep` — whose first message no relay
 * picks up: busy, with nothing to settle it. A window the host does not have (`fakeLauncher`) is
 * gone, as after a reboot, and its pending message answers lost. Close it with `closeAndWait`. */
const liveBusy = async (own: Change, prompt = "Review it"): Promise<string> =>
  (await run(createSubagent(own, { profile: "workspace:subagents/reviewer", prompt }, hostLauncher))).id;

/** Mark an instance's inbound messages through `through` as delivered without claiming a turn:
 * the durable state a settled run leaves behind, so a reply can be attributed to a turn the relay
 * handed over without an open `inFlight` or a live window. */
const deliveredThrough = async (own: Change, id: string, through: number): Promise<void> => {
  const record = (await run(readInstance(changeDir(own), id)))!;
  const next: SubagentRecord & { readonly messages?: unknown } = { ...record, deliveredThrough: through };
  await run(writeRecord(changeDir(own), next));
};

/** Close a host-backed subagent and wait for its session to disappear. */
const closeAndWait = async (own: Change, id: string): Promise<void> => {
  await run(closeSubagent(own, id));
  await waitFor(
    "the subagent's host session to die",
    async () => !(await Effect.runPromise(liveSubagents(changeOwner(own.id)))).has(id),
    budget(15_000),
  );
};

/** Run `event` once `count` waiters are registered. An await registers before it reads the state, so
 * from then on it sees the event either way: as a wake, or in that read. */
const onceParked = <A, E>(count: number, event: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.andThen(
    Effect.promise(() => until(async () => waiterCount(), count, budget(5_000), 10)),
    event,
  );

test("create writes the record and the initial message, closed by a fake launcher", async () => {
  const created = await run(
    createSubagent(change, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
  );
  expect(created.profile).toBe("workspace:subagents/reviewer");
  // The shipped reviewer names no base and nothing else is configured, so the default answers and
  // is not pinned: a later settings change reaches this subagent on its next start.
  expect(created.harnessProfileKey).toBeUndefined();
  expect(created.harnessProfileFrom).toBeUndefined();
  expect(created.harness).toBe("pi");
  expect(created.label).toBe("Reviewer");
  expect(created.presence).toBe("detached"); // no live window with the private socket
  expect(created.messages.map((message) => message.role)).toEqual(["orchestrator"]);
  // The first message is the shipped reviewer body with the task filled into `{prompt}`.
  expect(created.messages[0]?.body).toContain("Review the change `PROJ-sub` — PROJ-sub.");
  expect(created.messages[0]?.body).toContain("Look for correctness bugs, missing tests");
  expect(created.messages[0]?.body).toContain("Review it");
  expect(created.log.map((event) => event.kind)).toEqual(["created", "opened"]);
});

test("create pins the harness key and the model its harness resolves to", async () => {
  const base = workspaceDir();
  await mkdir(join(base, "harnesses"), { recursive: true });
  await mkdir(join(base, "subagents"), { recursive: true });
  await writeFile(
    join(base, "harnesses", "oc-env.harness.md"),
    "---\nlabel: Open environment\nbasedOnHarnessProfile: opencode\nmodel: zai/glm-5.3\n---\n",
  );
  await writeFile(
    join(base, "subagents", "oc-profile.subagent.md"),
    "---\nlabel: Open profile\nbasedOnHarnessProfile: oc-env\n---\nDo it.\n",
  );
  const created = await run(createSubagent(change, { profile: "workspace:oc-profile" }, fakeLauncher));
  expect(created.harnessProfileKey).toBe("workspace:harnesses/oc-env");
  expect(created.harnessProfileFrom).toBe("profile");
  expect(created.harness).toBe("opencode");
  expect(created.model).toBe("zai/glm-5.3");
});

test("create pins the harness profile the change selects, and records where it came from", async () => {
  const selected = { ...change, subagentHarnessProfile: "builtin:pi-bare" } as Change;
  const created = await run(
    createSubagent(selected, { profile: "workspace:subagents/reviewer" }, fakeLauncher),
  );
  expect(created.harnessProfileKey).toBe("builtin:pi-bare");
  expect(created.harnessProfileFrom).toBe("change");
  expect(created.harness).toBe("pi");
});

test("create runs Claude Code when the change selects it", async () => {
  // A profile that names no program takes the change's selection, here Claude Code.
  await mkdir(join(workspaceDir(), "subagents"), { recursive: true });
  await writeFile(
    join(workspaceDir(), "subagents", "any-harness.subagent.md"),
    "---\nlabel: Any harness\neffort: high\n---\nDo it.\n",
  );
  const selected = { ...change, subagentHarnessProfile: "builtin:claude" } as Change;
  const created = await run(createSubagent(selected, { profile: "workspace:any-harness" }, fakeLauncher));
  expect(created.harness).toBe("claude");
  expect(created.harnessProfileKey).toBe("builtin:claude");
  expect(created.effort).toBe("high");
});

test("create refuses a profile that is not offered in the change's phase", async () => {
  await mkdir(join(workspaceDir(), "subagents"), { recursive: true });
  await writeFile(
    join(workspaceDir(), "subagents", "phase-only.subagent.md"),
    "---\nlabel: Phase only\nharness: pi\nphases: [Verification]\n---\nDo it.\n",
  );
  await expect(
    run(createSubagent(change, { profile: "workspace:phase-only" }, fakeLauncher)),
  ).rejects.toThrow(/not offered in Implementation/);
});

test("create refuses a profile that is turned off", async () => {
  await mkdir(join(workspaceDir(), "subagents"), { recursive: true });
  await writeFile(
    join(workspaceDir(), "subagents", "turned-off.subagent.md"),
    "---\nlabel: Turned off\nharness: pi\nenabled: false\n---\nDo it.\n",
  );
  await expect(
    run(createSubagent(change, { profile: "workspace:turned-off" }, fakeLauncher)),
  ).rejects.toThrow(/"Turned off" is turned off/);
});

test("builtin:reviewer names the shipped profile, which is off: refused; the workspace's copy runs", async () => {
  await expect(run(createSubagent(change, { profile: "builtin:reviewer" }, fakeLauncher))).rejects.toThrow(
    /"Reviewer" is turned off/,
  );
  // A bare name reads the workspace's copy first, switched on.
  const created = await run(
    createSubagent(change, { profile: "reviewer", prompt: "Review it" }, fakeLauncher),
  );
  expect(created.profile).toBe("workspace:subagents/reviewer");
  expect(created.label).toBe("Reviewer");
});

test("create refuses an unknown profile, naming the ones there are", async () => {
  await expect(
    run(createSubagent(change, { profile: "workspace:subagents/nope" }, fakeLauncher)),
  ).rejects.toThrow(
    /^no such profile: workspace:subagents\/nope\. The profiles here: .*workspace:subagents\/reviewer/,
  );
  // A bare id is not a key of another scope: it fits a profile's id or nothing.
  await expect(run(createSubagent(change, { profile: "nope" }, fakeLauncher))).rejects.toThrow(
    /^no such profile: nope\. The profiles here: /,
  );
});

test("create takes a profile's bare id when one profile has it", async () => {
  const created = await run(
    createSubagent(change, { profile: "reviewer", prompt: "Review it" }, fakeLauncher),
  );
  expect(created.profile).toBe("workspace:subagents/reviewer");
});

test("a profile in a workspace folder of the user's is named by its name, its path or its key", async () => {
  const folder = join(dirname(configPath()), "workspaces", "default", "team");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "helper.subagent.md"),
    (await readFile(join(builtinSubagentProfilesDir(), "reviewer.subagent.md"), "utf8"))
      .replace("enabled: false\n", "")
      .replace(/^label: .*$/m, "label: Helper"),
  );
  try {
    for (const profile of ["helper", "team/helper", "workspace:team/helper"]) {
      const created = await run(createSubagent(change, { profile, prompt: "Help" }, fakeLauncher));
      expect(created.profile).toBe("workspace:team/helper");
      expect(created.label).toBe("Helper");
    }
  } finally {
    await rm(join(folder, "helper.subagent.md"));
  }
});

test("create with no task still sends exactly one first message with the await instruction", async () => {
  const created = await run(
    createSubagent(change, { profile: "workspace:subagents/reviewer" }, fakeLauncher),
  );
  expect(created.messages).toHaveLength(1);
  expect(created.messages[0]?.role).toBe("orchestrator");
  expect(created.messages[0]?.body).toContain(AWAIT_INSTRUCTIONS);
  expect(created.messages[0]?.body).not.toContain("{prompt}");
});

test("next hands over the inbound message once, then reports the open turn as interrupted", async () => {
  const id = await fresh();
  const first = await run(nextForSubagent(change, id));
  expect(first.status).toBe("message");
  expect(first.message?.number).toBe(1);
  expect(first.message?.body).toContain("Review the change `PROJ-sub`");
  expect(first.message?.body).toContain("Review it");
  // The cursor and the in-flight marker advanced together: a restarted extension is not handed
  // the same message again.
  const second = await run(nextForSubagent(change, id));
  expect(second.status).toBe("interrupted");
});

test("a new send sets an interrupted turn aside so next delivers the new message", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // consume #1, leaves inFlight=1
  const sent = await run(
    sendToSubagent(change, id, "Actually, focus on tests", "orchestrator", undefined, fakeLauncher),
  );
  expect(sent.number).toBe(2);
  const next = await run(nextForSubagent(change, id));
  expect(next.status).toBe("message");
  expect(next.message?.number).toBe(2);
});

test("a settled turn is appended, clears the open turn, and becomes the result", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id));
  const reply = await run(recordTurn(change, id, { text: "Looks good" }));
  expect(reply.role).toBe("subagent");
  expect(reply.number).toBe(2);
  const result = await run(resultOfSubagent(change, id));
  expect(result?.body).toBe("Looks good");
  // The turn settled: no longer in flight, so `next` has nothing to hand over.
  await withEnv({ CORVI_SUBAGENT_POLL_MS: "40" }, async () => {
    const next = await run(nextForSubagent(change, id));
    expect(next.status).toBe("none");
  });
});

test("await wakes on a relayed reply and reports it parked", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    // The live turn is working, so the await is not ready until its reply lands; the relayed
    // reply names turn 1 and is what wakes the await.
    await run(nextForSubagent(own, created.id));
    const [awaited] = await Effect.runPromise(
      Effect.all(
        [
          awaitReady(own, { ids: [created.id], mode: "any" }),
          onceParked(1, recordTurn(own, created.id, { text: "Here is my answer", inReplyTo: 1 })),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(awaited.status).toBe("ready");
    expect(awaited.outcomes).toEqual([
      { id: created.id, status: "ready", reason: "replied", turn: 1, reply: 2 },
    ]);
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

test("await reports an in-flight turn with no live window as interrupted", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // claims #1, leaves inFlight with no live window
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("interrupted");
  expect(awaited.outcomes).toEqual([{ id, status: "interrupted", turn: 1 }]);
});

test("an interrupted turn says how its window ended, in await and the view", async () => {
  const own = await isolatedChange();
  // A program that ends on its own mid-turn, as an agent that crashes does.
  const crashing: SubagentLauncher = (inChange, record: SubagentRecord) =>
    newSubagentWindow(changeOwner(inChange.id), {
      changeDir: changeDir(inChange),
      cwd: instanceDir(changeDir(inChange), record.id),
      subagentId: record.id,
      label: record.label,
      command: ["sh", "-c", "sleep 1; exit 3"],
    }).pipe(Effect.mapError((failure) => new BadRequestError({ message: failure.message })));
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, crashing),
  );
  await run(nextForSubagent(own, created.id)); // claim #1
  // While its window lives there is no end to speak of.
  expect((await run(showSubagent(own, created.id))).windowEnded).toBeUndefined();
  await waitFor(
    "the subagent's host session to end",
    async () => !(await Effect.runPromise(liveSubagents(changeOwner(own.id)))).has(created.id),
    budget(15_000),
  );
  const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any" }));
  expect(awaited.outcomes).toEqual([{ id: created.id, status: "interrupted", turn: 1 }]);
  expect(awaited.subagents?.[0]?.windowEnded).toMatchObject({ exitCode: 3 });
  expect(Date.parse(awaited.subagents?.[0]?.windowEnded?.at ?? "")).toBeGreaterThan(0);
  const view = await run(showSubagent(own, created.id));
  expect(view.interrupted).toBe(true);
  expect(view.windowEnded).toMatchObject({ exitCode: 3 });
  // Settled, it is no longer interrupted, and the old window's end is not its news.
  await run(recordTurn(own, created.id, { text: "late answer", inReplyTo: 1 }));
  expect((await run(showSubagent(own, created.id))).windowEnded).toBeUndefined();
}, 30_000);

test("an await with no wait answers from state at once, with how the subagent stands", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // claims #1, leaves inFlight with no live window
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any", waitMs: 0 }));
  expect(awaited.status).toBe("interrupted");
  expect(awaited.outcomes).toEqual([{ id, status: "interrupted", turn: 1 }]);
  expect(awaited.subagents).toEqual([
    expect.objectContaining({ id, presence: "detached", interrupted: true, turn: 1 }),
  ]);
  // A wait that is not a whole, non-negative number of milliseconds is refused.
  await expect(run(awaitReady(change, { ids: [id], mode: "any", waitMs: -1 }))).rejects.toThrow(
    "wait needs a whole, non-negative number",
  );
});

test("a check-in answers timeout with how a busy target stands, and all waits for every target", async () => {
  const own = await isolatedChange();
  // Its first message is not picked up while its window lives: nothing settles it.
  const busy = await liveBusy(own);
  const settled = (
    await run(createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "b" }, fakeLauncher))
  ).id;
  await run(nextForSubagent(own, settled)); // claimed with no live window: interrupted
  try {
    const checked = await run(awaitReady(own, { ids: [busy], mode: "any", waitMs: 0 }));
    expect(checked.status).toBe("timeout");
    expect(checked.subagents).toEqual([
      expect.objectContaining({
        id: busy,
        presence: "attached",
        interrupted: false,
        turn: 1,
      }),
    ]);
    // `all` with one of two settled is still a timeout; `any` answers for the settled one.
    const all = await run(awaitReady(own, { ids: [busy, settled], mode: "all", waitMs: 0 }));
    expect(all.status).toBe("timeout");
    expect(all.subagents?.map((one) => one.id)).toEqual([busy, settled]);
    const any = await run(awaitReady(own, { ids: [busy, settled], mode: "any", waitMs: 0 }));
    expect(any.status).toBe("interrupted");
    expect(any.outcomes).toEqual([{ id: settled, status: "interrupted", turn: 1 }]);
  } finally {
    await closeAndWait(own, busy);
  }
}, 30_000);

test("a wait is cut to the long poll's park, and a shorter one is honoured", async () => {
  const own = await isolatedChange();
  const busy = await liveBusy(own);
  try {
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
      let started = performance.now();
      const cut = await run(awaitReady(own, { ids: [busy], mode: "any", waitMs: 60_000 }));
      expect(cut.status).toBe("timeout");
      expect(performance.now() - started).toBeLessThan(5_000);
      process.env.CORVI_SUBAGENT_POLL_MS = "60000";
      started = performance.now();
      const short = await run(awaitReady(own, { ids: [busy], mode: "any", waitMs: 100 }));
      expect(short.status).toBe("timeout");
      expect(performance.now() - started).toBeLessThan(5_000);
    });
  } finally {
    await closeAndWait(own, busy);
  }
}, 30_000);

test("await on a closed subagent resolves lost rather than blocking", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  try {
    const [awaited] = await Effect.runPromise(
      Effect.all([awaitReady(own, { ids: [id], mode: "any" }), onceParked(1, closeSubagent(own, id))], {
        concurrency: "unbounded",
      }),
    );
    expect(awaited.status).toBe("lost");
    expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
  } finally {
    await closeAndWait(own, id);
  }
}, 30_000);

test("await answers lost from the state when the window closed before the call", async () => {
  await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
    const id = await fresh();
    // The close lands before the await subscribes, so no event can wake it: the state read — a
    // cleared window with the prompt still undelivered — is what answers, never the horizon.
    await run(closeSubagent(change, id));
    const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
    expect(awaited.status).toBe("lost");
    expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
  });
});

test("await answers idle, naming the turn, for a delivered turn with no window and no reply", async () => {
  const own = await isolatedChange();
  const { id } = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
  );
  await deliveredThrough(own, id, 1);
  const awaited = await run(awaitReady(own, { ids: [id], mode: "any", waitMs: 0 }));
  expect(awaited.outcomes).toEqual([{ id, status: "ready", reason: "idle", turn: 1 }]);
});

test("await --all reports a lost subagent even though another becomes ready", async () => {
  const own = await isolatedChange();
  const a = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "a" }, fakeLauncher),
  );
  const b = { id: await liveBusy(own, "b") };
  try {
    await run(closeSubagent(own, a.id));
    await run(nextForSubagent(own, b.id));
    // a is lost from the start, so only b parks, until its reply.
    const [awaited] = await Effect.runPromise(
      Effect.all(
        [
          awaitReady(own, { ids: [a.id, b.id], mode: "all" }),
          onceParked(1, recordTurn(own, b.id, { text: "b", inReplyTo: 1 })),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(awaited.status).toBe("lost");
    expect(awaited.outcomes).toEqual([
      { id: a.id, status: "lost", turn: 1 },
      { id: b.id, status: "ready", reason: "replied", turn: 1, reply: 2 },
    ]);
  } finally {
    await closeAndWait(own, b.id);
  }
}, 30_000);

test("a parked reply is held back while a newer message of yours is queued", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  try {
    // Turn 1 is settled by an attributed reply; the queued message is a newer turn, so the parked
    // reply is not the current completion and the await is held to the horizon.
    await deliveredThrough(own, id, 1);
    await run(recordTurn(own, id, { text: "the answer", inReplyTo: 1 }));
    await run(sendToSubagent(own, id, "More work", "orchestrator", undefined, fakeLauncher));
    const record = (await run(readInstance(changeDir(own), id)))!;
    expect(pendingInbound(record)).toBeDefined();
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
      const awaited = await run(awaitReady(own, { ids: [id], mode: "any" }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
    });
  } finally {
    await closeAndWait(own, id);
  }
}, 30_000);

test("recordTurn persists the inbound number a reply answers", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // claim #1
  const reply = await run(recordTurn(change, id, { text: "the answer", inReplyTo: 1 }));
  expect(reply.inReplyTo).toBe(1);
  const record = (await run(readInstance(changeDir(change), id)))!;
  expect(record.messages.find((message) => message.number === reply.number)?.inReplyTo).toBe(1);
});

test("a reply for a superseded turn does not clear a newer claim", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // claim #1
  await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, fakeLauncher)); // inbound #2
  await run(nextForSubagent(change, id)); // claim #2
  // A late reply for turn 1 arrives while turn 2 is in flight: it appends, but the claim stays
  // and the log records the mismatch.
  await run(recordTurn(change, id, { text: "the late turn-1 answer", inReplyTo: 1 }));
  const record = (await run(readInstance(changeDir(change), id)))!;
  expect(record.inFlight).toBe(2);
  expect(record.log.at(-1)?.kind).toBe("turn_settled");
  expect(record.log.at(-1)?.note).toContain("does not settle the turn in flight (2)");
  // With no live window the open claim reads as interrupted, never ready.
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("interrupted");
  expect(awaited.outcomes).toEqual([{ id, status: "interrupted", turn: 2 }]);
});

test("await holds back while a message is still undelivered, and answers timeout", async () => {
  await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
    const own = await isolatedChange();
    const id = await liveBusy(own);
    try {
      // The prompt was appended but the relay has not picked it up: not "idle with nothing
      // pending", so the answer is the horizon — never a false ready on the pre-claim gap.
      const awaited = await run(awaitReady(own, { ids: [id], mode: "any" }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
    } finally {
      await closeAndWait(own, id);
    }
  });
  // The parked requests were cleaned up when they timed out.
  expect(waiterCount()).toBe(0);
}, 30_000);

test("await answers lost at once when the host no longer has the window the record names (a reboot)", async () => {
  // The record still names a window (`@fake`), as one does after a reboot or a host restart, but
  // the host has no such session: the pending message has nothing to deliver it.
  const id = await fresh();
  expect((await run(readInstance(changeDir(change), id)))!.window).toBe("@fake");
  const started = performance.now();
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("lost");
  expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
  expect(performance.now() - started).toBeLessThan(5_000);
  // A check-in says the same.
  const checked = await run(awaitReady(change, { ids: [id], mode: "any", waitMs: 0 }));
  expect(checked.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
  expect(checked.subagents).toEqual([expect.objectContaining({ id, presence: "detached" })]);
});

test("a message sent to a subagent whose window is gone reopens it, which starts on that message", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  await run(nextForSubagent(own, id)); // the relay took #1
  await run(recordTurn(own, id, { text: "first answer", inReplyTo: 1 })); // reply #2
  // The machine reboots: the window is gone, and the record still names it.
  const window = (await run(readInstance(changeDir(own), id)))!.window;
  await closeAndWait(own, id);
  const record = (await run(readInstance(changeDir(own), id)))!;
  // agy, whose turns are typed: its launch starts on the message from its command line.
  await run(writeRecord(changeDir(own), { ...record, window, harness: "antigravity" }));
  // Sent as the orchestrator does: the window is reopened and its launch claims the message.
  const typed = join(tmp, `${id}.resent`);
  const sent = await run(
    sendToSubagent(own, id, "More work", "orchestrator", undefined, typingRecorder(typed)),
  );
  try {
    expect(await Bun.file(`${typed}.prompt`).text()).toBe("More work");
    const after = (await run(readInstance(changeDir(own), id)))!;
    expect(after.log.at(-1)?.kind).toBe("opened");
    expect(after.inFlight).toBe(3);
    expect((await Effect.runPromise(liveSubagents(changeOwner(own.id)))).has(id)).toBe(true);
    // Live and busy on the message: the await parks rather than answering lost.
    const checked = await run(awaitReady(own, { ids: [id], mode: "any", waitMs: 0 }));
    expect(checked.status).toBe("timeout");
    expect(checked.outcomes).toEqual([]);
    expect(sent.number).toBe(3);
  } finally {
    await closeAndWait(own, id);
  }
}, 30_000);

/** A launcher that counts its launches and opens nothing. */
const countingLauncher = (): { readonly launcher: SubagentLauncher; readonly launches: () => number } => {
  let launches = 0;
  return {
    launcher: () =>
      Effect.sync(() => {
        launches += 1;
        return "@fake";
      }),
    launches: () => launches,
  };
};

test("a retried send changes nothing, and opens nothing", async () => {
  const id = await fresh();
  const counting = countingLauncher();
  const sent = await run(sendToSubagent(change, id, "once", "orchestrator", "retry-1", counting.launcher));
  expect(counting.launches()).toBe(1);
  const again = await run(sendToSubagent(change, id, "once", "orchestrator", "retry-1", counting.launcher));
  expect(again.number).toBe(sent.number);
  expect(counting.launches()).toBe(1);
});

test("a message to a subagent of a finished change opens nothing", async () => {
  const own = await isolatedChange();
  const id = (
    await run(createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "x" }, fakeLauncher))
  ).id;
  const finished = { ...own, completedAt: "2026-01-02T00:00:00.000Z" } as Change;
  const counting = countingLauncher();
  await run(sendToSubagent(finished, id, "More work", "orchestrator", undefined, counting.launcher));
  expect(counting.launches()).toBe(0);
});

test("a message whose reopen fails is kept, and the await answers lost", async () => {
  const id = await fresh();
  const failing: SubagentLauncher = () => Effect.fail(new BadRequestError({ message: "no harness" }));
  using errors = captureErrors();
  const sent = await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, failing));
  expect(errors.lines).toEqual([
    `subagent ${id}: reopening to deliver message ${sent.number} failed: no harness`,
  ]);
  const record = (await run(readInstance(changeDir(change), id)))!;
  expect(record.messages.some((message) => message.number === sent.number)).toBe(true);
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any", waitMs: 0 }));
  expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
});

test("list answers every instance with its conversation", async () => {
  const instances = await run(listSubagents(change));
  expect(instances.length).toBeGreaterThan(0);
  expect(instances.every((instance) => Array.isArray(instance.messages))).toBe(true);
});

test("two concurrent next calls claim the pending message once", async () => {
  const id = await fresh();
  const [a, b] = await Effect.runPromise(
    Effect.all([nextForSubagent(change, id), nextForSubagent(change, id)], { concurrency: "unbounded" }),
  );
  expect([a.status, b.status].sort()).toEqual(["interrupted", "message"]);
});

test("a send and a turn with the same idempotency key append once", async () => {
  const id = await fresh();
  const sent = await run(sendToSubagent(change, id, "one", "orchestrator", "k1", fakeLauncher));
  const sentAgain = await run(sendToSubagent(change, id, "one", "orchestrator", "k1", fakeLauncher));
  expect(sentAgain.number).toBe(sent.number);
  const reply = await run(recordTurn(change, id, { text: "r", key: "k2" }));
  const replyAgain = await run(recordTurn(change, id, { text: "r", key: "k2" }));
  expect(replyAgain.number).toBe(reply.number);
  const record = await run(readInstance(changeDir(change), id));
  expect(record?.messages.map((message) => message.number)).toEqual([1, sent.number, reply.number]);
});

test("a create with the same idempotency key returns the same instance", async () => {
  const a = await run(
    createSubagent(
      change,
      { profile: "workspace:subagents/reviewer", prompt: "x" },
      fakeLauncher,
      "create-key-1",
    ),
  );
  const b = await run(
    createSubagent(
      change,
      { profile: "workspace:subagents/reviewer", prompt: "x" },
      fakeLauncher,
      "create-key-1",
    ),
  );
  expect(b.id).toBe(a.id);
});

/** A change of its own, so `--any`/`--all` do not see every other test's instances. */
const isolatedChange = async (): Promise<Change> => {
  const isolated = {
    ...change,
    id: `PROJ-${Math.random().toString(36).slice(2, 8)}`,
  } as Change;
  await mkdir(changeDir(isolated), { recursive: true });
  return isolated;
};

test("await returns immediately when a reply is already parked", async () => {
  const id = await fresh();
  await deliveredThrough(change, id, 1);
  await run(recordTurn(change, id, { text: "answer", inReplyTo: 1 }));
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("ready");
  expect(awaited.outcomes).toEqual([{ id, status: "ready", reason: "replied", turn: 1, reply: 2 }]);
});

test("await returns immediately when a subagent is already idle", async () => {
  const own = await isolatedChange();
  // A message-less instance: nothing of the orchestrator's is pending, so it can be processed at
  // once — the state contract, not a turn that has not happened yet. Create always sends a first
  // message, so the record is written directly.
  const id = `idle-${Math.random().toString(36).slice(2, 8)}`;
  const record: SubagentRecord = {
    id,
    changeId: own.id,
    profile: "workspace:subagents/reviewer",
    label: "Reviewer",
    harness: "pi",
    createdBy: "orchestrator",
    createdAt: new Date().toISOString(),
    log: [],
  };
  await run(createInstance(changeDir(own), record));
  const awaited = await run(awaitReady(own, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("ready");
  expect(awaited.outcomes).toEqual([{ id, status: "ready", reason: "idle" }]);
});

test("await --any resolves on whichever subagent becomes ready first", async () => {
  const own = await isolatedChange();
  const a = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "a" }, hostLauncher),
  );
  const b = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "b" }, hostLauncher),
  );
  try {
    await run(nextForSubagent(own, a.id));
    await run(nextForSubagent(own, b.id));
    const [awaited] = await Effect.runPromise(
      Effect.all(
        [
          awaitReady(own, { ids: [a.id, b.id], mode: "any" }),
          onceParked(2, recordTurn(own, b.id, { text: "from b", inReplyTo: 1 })),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(awaited.status).toBe("ready");
    expect(awaited.outcomes).toHaveLength(1);
    expect(awaited.outcomes[0]).toMatchObject({
      id: b.id,
      status: "ready",
      reason: "replied",
      turn: 1,
      reply: 2,
    });
    expect(a.id).not.toBe(b.id);
  } finally {
    await closeAndWait(own, a.id);
    await closeAndWait(own, b.id);
  }
}, 30_000);

test("await --all waits for every subagent to be ready", async () => {
  const own = await isolatedChange();
  const a = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "a" }, hostLauncher),
  );
  const b = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "b" }, hostLauncher),
  );
  try {
    await run(nextForSubagent(own, a.id));
    await run(nextForSubagent(own, b.id));
    const [awaited] = await Effect.runPromise(
      Effect.all(
        [
          awaitReady(own, { ids: [a.id, b.id], mode: "all" }),
          // b replies only after a has settled, when b is the one target still waited for.
          onceParked(2, recordTurn(own, a.id, { text: "a", inReplyTo: 1 })).pipe(
            Effect.andThen(onceParked(1, recordTurn(own, b.id, { text: "b", inReplyTo: 1 }))),
          ),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(awaited.status).toBe("ready");
    expect(awaited.outcomes.map((outcome) => outcome.id)).toEqual([a.id, b.id]);
    expect(awaited.outcomes.every((outcome) => outcome.status === "ready")).toBe(true);
  } finally {
    await closeAndWait(own, a.id);
    await closeAndWait(own, b.id);
  }
}, 30_000);

test("await --turn returns an earlier reply while a newer turn is in flight", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    await run(nextForSubagent(own, created.id)); // claim #1
    await run(recordTurn(own, created.id, { text: "first answer", inReplyTo: 1 })); // reply #2
    await run(sendToSubagent(own, created.id, "More detail", "orchestrator", undefined, fakeLauncher)); // inbound #3
    await run(nextForSubagent(own, created.id)); // claim #3, live window attached
    const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any", turn: 1 }));
    expect(awaited.status).toBe("ready");
    expect(awaited.outcomes).toEqual([
      { id: created.id, status: "ready", reason: "replied", turn: 1, reply: 2 },
    ]);
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

test("await --turn waits for an unsettled turn and wakes on its reply", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    await run(nextForSubagent(own, created.id)); // claim #1
    await run(recordTurn(own, created.id, { text: "first answer", inReplyTo: 1 })); // reply #2
    await run(sendToSubagent(own, created.id, "More detail", "orchestrator", undefined, fakeLauncher)); // inbound #3
    await run(nextForSubagent(own, created.id)); // claim #3, live window attached
    // The horizon has to outlast the write below by a wide margin, not by a factor of two: both
    // tests using it park an await while a concurrent append is in flight, and a loaded machine
    // can take a hundred milliseconds to get to it.
    await withEnv({ CORVI_SUBAGENT_POLL_MS: String(budget(1_000)) }, async () => {
      // Turn 3 has not settled: the explicit target waits to the horizon, then wakes on its reply.
      const held = await run(awaitReady(own, { ids: [created.id], mode: "any", turn: 3 }));
      expect(held.status).toBe("timeout");
      expect(held.outcomes).toEqual([]);
      const [awaited] = await Effect.runPromise(
        Effect.all(
          [
            awaitReady(own, { ids: [created.id], mode: "any", turn: 3 }),
            onceParked(1, recordTurn(own, created.id, { text: "second answer", inReplyTo: 3 })),
          ],
          { concurrency: "unbounded" },
        ),
      );
      expect(awaited.status).toBe("ready");
      expect(awaited.outcomes).toEqual([
        { id: created.id, status: "ready", reason: "replied", turn: 3, reply: 4 },
      ]);
    });
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

test("await --turn refuses several targets or an unknown inbound", async () => {
  const own = await isolatedChange();
  const id = await fresh();
  // The explicit turn names one subagent: none (or `--all`) and several ids are bad requests.
  await expect(run(awaitReady(own, { ids: [], mode: "all", turn: 1 }))).rejects.toThrow(
    /turn awaits one named subagent/,
  );
  await expect(run(awaitReady(own, { ids: ["a", "b"], mode: "any", turn: 1 }))).rejects.toThrow(
    /turn awaits one named subagent/,
  );
  // One id but `all` is still `--all`, not a single named target.
  await expect(run(awaitReady(own, { ids: ["a"], mode: "all", turn: 1 }))).rejects.toThrow(
    /turn awaits one named subagent/,
  );
  // An inbound turn that does not exist would otherwise park to the horizon for nothing.
  await expect(run(awaitReady(change, { ids: [id], mode: "any", turn: 99 }))).rejects.toThrow(
    /no inbound message 99/,
  );
  // ...and it names the numbers that do: the one create printed.
  await expect(run(awaitReady(change, { ids: [id], mode: "any", turn: 99 }))).rejects.toThrow(
    `subagent ${id} has no inbound message 99 — a turn is the message number create or send printed: 1`,
  );
});

test("await --turn keeps waiting for an earlier turn while the default answers the latest", async () => {
  const id = await fresh(); // #1 orchestrator
  await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, fakeLauncher)); // #2 orchestrator
  await deliveredThrough(change, id, 2); // the relay handed over both turns
  await run(recordTurn(change, id, { text: "the answer", inReplyTo: 2 })); // #3 reply
  await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
    // Turn 1 was never answered, so the explicit target keeps waiting.
    const held = await run(awaitReady(change, { ids: [id], mode: "any", turn: 1 }));
    expect(held.status).toBe("timeout");
    expect(held.outcomes).toEqual([]);
    // The default target is the latest inbound turn, 2, whose reply is parked.
    const latest = await run(awaitReady(change, { ids: [id], mode: "any" }));
    expect(latest.outcomes).toEqual([{ id, status: "ready", reason: "replied", turn: 2, reply: 3 }]);
  });
});

test("await --turn returns a parked earlier reply even while a newer claim is detached", async () => {
  const id = await fresh(); // #1 orchestrator
  await run(nextForSubagent(change, id)); // claim #1
  await run(recordTurn(change, id, { text: "first answer", inReplyTo: 1 })); // reply #2
  await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, fakeLauncher)); // inbound #3
  await run(nextForSubagent(change, id)); // claim #3, no live window
  const record = (await run(readInstance(changeDir(change), id)))!;
  expect(record.inFlight).toBe(3);
  // A reply on disk is a fact: it wins over the detached claim on the newer turn.
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any", turn: 1 }));
  expect(awaited.status).toBe("ready");
  expect(awaited.outcomes).toEqual([{ id, status: "ready", reason: "replied", turn: 1, reply: 2 }]);
});

test("an interrupted wait names the in-flight turn, never a newer pending message", async () => {
  const id = await fresh(); // #1 orchestrator
  await run(nextForSubagent(change, id)); // claim #1
  await run(recordTurn(change, id, { text: "first answer", inReplyTo: 1 })); // reply #2
  await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, fakeLauncher)); // inbound #3
  await run(nextForSubagent(change, id)); // claim #3
  // A newer inbound (#4) is queued while the claim on #3 stands. `send` itself clears the claim
  // (D8 is deferred), so append it through the store patch that keeps the in-flight marker: the
  // queue-behind state whose label must report turn 3, not 4.
  await run(
    appendMessageAndPatch(
      changeDir(change),
      id,
      { role: "orchestrator", body: "Even more", at: new Date().toISOString() },
      (record) => ({ ...record }),
    ),
  );
  const record = (await run(readInstance(changeDir(change), id)))!;
  expect(record.inFlight).toBe(3);
  expect(record.messages.at(-1)?.number).toBe(4);
  const awaited = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(awaited.status).toBe("interrupted");
  expect(awaited.outcomes).toEqual([{ id, status: "interrupted", turn: 3 }]);
});

test("a reply cannot credit a turn the relay never delivered", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own); // #1 orchestrator
  try {
    await run(sendToSubagent(own, id, "More work", "orchestrator", undefined, fakeLauncher)); // inbound #2
    await deliveredThrough(own, id, 1); // but the relay delivered only turn 1
    await run(recordTurn(own, id, { text: "stray", inReplyTo: 2 })); // reply #3 names turn 2
    // The gated reply is invisible to both reads.
    expect(await run(resultOfSubagent(own, id, 2))).toBeNull();
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
      const awaited = await run(awaitReady(own, { ids: [id], mode: "any", turn: 2 }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
    });
  } finally {
    await closeAndWait(own, id);
  }
}, 30_000);

test("await --all returns one outcome per target with lost over interrupted over ready", async () => {
  const own = await isolatedChange();
  const a = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "a" }, fakeLauncher),
  );
  const b = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "b" }, fakeLauncher),
  );
  const c = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "c" }, fakeLauncher),
  );
  await run(closeSubagent(own, a.id));
  await run(nextForSubagent(own, b.id)); // claimed with no live window: interrupted
  await deliveredThrough(own, c.id, 1);
  await run(recordTurn(own, c.id, { text: "c", inReplyTo: 1 })); // settled: ready

  const awaited = await run(awaitReady(own, { ids: [a.id, b.id, c.id], mode: "all" }));
  expect(awaited.status).toBe("lost");
  expect(awaited.outcomes.map((outcome) => outcome.id)).toEqual([a.id, b.id, c.id]);
  expect(awaited.outcomes.map((outcome) => outcome.status)).toEqual(["lost", "interrupted", "ready"]);

  // Without the lost target, interrupted outranks ready.
  const withoutLost = await run(awaitReady(own, { ids: [b.id, c.id], mode: "all" }));
  expect(withoutLost.status).toBe("interrupted");
  expect(withoutLost.outcomes.map((outcome) => outcome.status)).toEqual(["interrupted", "ready"]);
});

test("await --all discards a settled sibling when the horizon expires", async () => {
  const own = await isolatedChange();
  const settled = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "a" }, fakeLauncher),
  );
  const waiting = { id: await liveBusy(own, "b") };
  try {
    await deliveredThrough(own, settled.id, 1);
    await run(recordTurn(own, settled.id, { text: "a", inReplyTo: 1 })); // ready
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
      // One target is ready, the other still holds: `--all` times out and discards the settled one.
      const awaited = await run(awaitReady(own, { ids: [settled.id, waiting.id], mode: "all" }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
      // Re-issuing for the settled target re-derives its answer at once.
      const reissued = await run(awaitReady(own, { ids: [settled.id], mode: "any" }));
      expect(reissued.outcomes).toEqual([
        { id: settled.id, status: "ready", reason: "replied", turn: 1, reply: 2 },
      ]);
    });
  } finally {
    await closeAndWait(own, waiting.id);
  }
}, 30_000);

test("await --all parks every target concurrently", async () => {
  const own = await isolatedChange();
  const a = { id: await liveBusy(own, "a") };
  const b = { id: await liveBusy(own, "b") };
  try {
    // A horizon with room to sample: both targets are far from settled, so both must park.
    await withEnv({ CORVI_SUBAGENT_POLL_MS: String(budget(2_000)) }, async () => {
      const awaited = Effect.runPromise(awaitReady(own, { ids: [a.id, b.id], mode: "all" }));
      // Reading the waiter registry while they wait shows two registrations: `all` started every
      // target rather than running them in sequence (which would have only the first parked).
      await waitFor("both targets to park", async () => waiterCount() === 2, budget(1_000));
      const settled = await awaited;
      expect(settled.status).toBe("timeout");
      expect(settled.outcomes).toEqual([]);
      // The interrupt path closed every registration.
      expect(waiterCount()).toBe(0);
    });
  } finally {
    await closeAndWait(own, a.id);
    await closeAndWait(own, b.id);
  }
}, 30_000);

test("result names the reply for an explicit turn, or null when none has landed", async () => {
  const id = await fresh(); // #1 orchestrator
  await run(sendToSubagent(change, id, "More work", "orchestrator", undefined, fakeLauncher)); // inbound #2
  await deliveredThrough(change, id, 2); // turn 2 was handed over
  const reply = await run(recordTurn(change, id, { text: "the answer", inReplyTo: 2 })); // reply #3
  expect((await run(resultOfSubagent(change, id, 2)))?.number).toBe(reply.number);
  // A known inbound turn with no reply yet is null; a turn that is no inbound message is refused.
  expect(await run(resultOfSubagent(change, id, 1))).toBeNull();
  // The refusal lists the inbound numbers, not the reply's: 1 and 2, never 3.
  await expect(run(resultOfSubagent(change, id, 3))).rejects.toThrow(
    `subagent ${id} has no inbound message 3 — a turn is the message number create or send printed: 1 and 2`,
  );
});

test("await and result are read-only: repeated calls leave the record unchanged", async () => {
  const id = await fresh();
  await run(nextForSubagent(change, id)); // claim #1
  await run(recordTurn(change, id, { text: "the answer", inReplyTo: 1 }));
  const before = (await run(readInstance(changeDir(change), id)))!;

  const firstAwait = await run(awaitReady(change, { ids: [id], mode: "any" }));
  const secondAwait = await run(awaitReady(change, { ids: [id], mode: "any" }));
  expect(secondAwait).toEqual(firstAwait);
  expect((await run(resultOfSubagent(change, id, 1)))?.number).toBe(
    (await run(resultOfSubagent(change, id)))?.number,
  );

  // Reading never acknowledges or consumes: the whole record is exactly as it was.
  const after = (await run(readInstance(changeDir(change), id)))!;
  expect(after).toEqual(before);
});

test("closing and reopening a subagent resumes the same pinned harness session", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );

  // The launch contract: the harness pinned to the subagent id, in the subagent's own directory.
  const record = (await run(readInstance(changeDir(own), created.id)))!;
  const launch = subagentLaunch(changeDir(own), record);
  expect(launch.cwd).toBe(instanceDir(changeDir(own), created.id));
  expect(launch.command[0]).toBe("pi");
  expect(launch.command[launch.command.indexOf("--session-id") + 1]).toBe(created.id);
  // The other harness pins with `--session`, and the cwd is the same subagent directory.
  const opencode = subagentLaunch(changeDir(own), { ...record, harness: "opencode" });
  expect(opencode.cwd).toBe(launch.cwd);
  // opencode accepts only `ses…` ids and keeps every change's sessions together, so the id is made
  // from the change and the subagent, the same at every start.
  const sessionOf = (changeId: string): string | undefined =>
    subagentLaunch(changeDir(own), { ...record, changeId, harness: "opencode" }).command.at(-2);
  expect(sessionOf(record.changeId)).toMatch(/^ses_[0-9a-f]{32}$/);
  expect(sessionOf(record.changeId)).toBe(opencode.command.at(-2));
  expect(sessionOf("another-change")).not.toBe(opencode.command.at(-2));
  // claude takes only a UUID: one made from the change and the subagent, the same at every start.
  const claude = subagentLaunch(changeDir(own), { ...record, harness: "claude" });
  const uuid = claude.command[4];
  expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(subagentLaunch(changeDir(own), { ...record, harness: "claude" }).command[4]).toBe(uuid);
  expect(subagentLaunch(changeDir(own), { ...record, id: "other", harness: "claude" }).command[4]).not.toBe(
    uuid,
  );

  // Close it: the host session dies and discovery forgets it.
  await closeAndWait(own, created.id);

  // Reopen: the same id, the same launch, and a live session in the subagent's directory.
  const reopened = await run(openSubagent(own, created.id, hostLauncher));
  expect(reopened.id).toBe(created.id);
  expect(reopened.presence).toBe("attached");
  const reread = (await run(readInstance(changeDir(own), created.id)))!;
  expect(subagentLaunch(changeDir(own), reread)).toEqual(launch);
  const entry = (await Effect.runPromise(liveSubagents(changeOwner(own.id)))).get(created.id);
  const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry?.window);
  expect(session?.cwd).toBe(instanceDir(changeDir(own), created.id));
  expect(session?.metadata?.subagentId).toBe(created.id);
}, 30_000);

test("explicit open selects the subagent's window; create leaves the current one alone", async () => {
  const own = await isolatedChange();
  // An interactive shell the user is looking at before any subagent exists.
  const shell = await newWindowAsync(changeOwner(own.id), changeDir(own));
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  expect(created.presence).toBe("attached");
  // Creation is background work: it must not steal the active terminal from the shell.
  expect((await listWindowsAsync(changeOwner(own.id))).find((window) => window.active)?.id).toBe(shell.id);

  await run(closeSubagent(own, created.id));
  // Explicit open is the user asking for this terminal: it becomes the active one.
  const reopened = await run(openSubagent(own, created.id, hostLauncher));
  expect(reopened.presence).toBe("attached");
  const live = await Effect.runPromise(liveSubagents(changeOwner(own.id)));
  const reopenedWindow = live.get(created.id)?.window;
  expect(reopenedWindow).toBeDefined();
  expect((await listWindowsAsync(changeOwner(own.id))).find((window) => window.active)?.id).toBe(
    reopenedWindow,
  );
}, 60_000);

test("a subagent on a host session is discovered, presented, relays, and closes", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  expect(created.presence).toBe("attached");

  // Discovery is the host session's metadata, keyed by subagent id.
  const live = await Effect.runPromise(liveSubagents(changeOwner(own.id)));
  const entry = live.get(created.id);
  expect(entry).toBeDefined();
  const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry?.window);
  expect(session?.alive).toBe(true);
  expect(session?.metadata?.subagentId).toBe(created.id);
  expect(session?.metadata?.change).toBe(own.id);

  // The reporter's status (the CLI/HTTP store) reaches the window presenter: agent icon, the
  // session name as the label, the last message as the note.
  setStatus(entry!.window, session!.incarnation, {
    state: "waiting",
    name: "pi",
    sessionName: "Review session",
    message: "Please review",
    at: new Date().toISOString(),
  });
  const shown = (await listWindowsAsync(changeOwner(own.id))).find((window) => window.id === entry!.window);
  expect(shown?.icon).toBe("agent");
  expect(shown?.label).toBe("Review session");
  expect(shown?.note).toBe("Please review");
  // A subagent waits for its orchestrator (the Subagents page), not the user, so its waiting
  // turn never raises an attention edge and never notifies.
  expect(shown?.attention).toBe(false);

  // The relay: the first message is handed over once, an inbound send wakes the next, and the
  // settled reply is a turn.
  const relayed = await run(nextForSubagent(own, created.id));
  expect(relayed.message?.body).toContain("Review the change");
  expect(relayed.message?.body).toContain("Review it");
  const sent = await run(
    sendToSubagent(own, created.id, "More detail", "orchestrator", undefined, fakeLauncher),
  );
  expect(sent.number).toBe(2);
  const next = await run(nextForSubagent(own, created.id));
  expect(next.status).toBe("message");
  expect(next.message?.body).toBe("More detail");
  await run(recordTurn(own, created.id, { text: "Done" }));
  const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any" }));
  expect(awaited.status).toBe("ready");
  expect(awaited.outcomes).toEqual([
    { id: created.id, status: "ready", reason: "replied", turn: 2, reply: 3 },
  ]);

  // Close kills the host session and drops it from discovery.
  await closeAndWait(own, created.id);
}, 30_000);

test("an attributed reply for turn 1 does not settle the claimed turn 3", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    await run(nextForSubagent(own, created.id)); // claim #1
    await run(recordTurn(own, created.id, { text: "first answer", inReplyTo: 1 })); // reply #2
    await run(sendToSubagent(own, created.id, "More detail", "orchestrator", undefined, fakeLauncher)); // inbound #3
    await run(nextForSubagent(own, created.id)); // claim #3, live window attached
    await withEnv({ CORVI_SUBAGENT_POLL_MS: String(budget(1_000)) }, async () => {
      // Turn 1's reply is older than the claimed turn 3: the await holds to the horizon.
      const held = await run(awaitReady(own, { ids: [created.id], mode: "any" }));
      expect(held.status).toBe("timeout");
      expect(held.outcomes).toEqual([]);
      // Turn 3's own reply is what settles it, and the waiter wakes on that reply.
      const [awaited] = await Effect.runPromise(
        Effect.all(
          [
            awaitReady(own, { ids: [created.id], mode: "any" }),
            onceParked(1, recordTurn(own, created.id, { text: "second answer", inReplyTo: 3 })),
          ],
          { concurrency: "unbounded" },
        ),
      );
      expect(awaited.status).toBe("ready");
      expect(awaited.outcomes).toEqual([
        { id: created.id, status: "ready", reason: "replied", turn: 3, reply: 4 },
      ]);
    });
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

test("await times out, never ready, while a claimed turn's reporter is still waiting", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    expect(created.presence).toBe("attached");
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
      // The relay claims the message, leaving `inFlight`, before the reporter has caught up.
      await run(nextForSubagent(own, created.id));
      const entry = (await Effect.runPromise(liveSubagents(changeOwner(own.id)))).get(created.id);
      expect(entry).toBeDefined();
      const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry?.window);
      expect(session).toBeDefined();
      // The reporter's status is pinned to `waiting` while the claimed turn is still running.
      setStatus(entry!.window, session!.incarnation, {
        state: "waiting",
        name: "pi",
        at: new Date().toISOString(),
      });
      // The claimed turn holds the await to the horizon: a stale `waiting` must never read ready
      // while the turn is still running.
      const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any" }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
      // Only just waiting: not yet a reply that looks overdue.
      expect(awaited.overdue).toBeUndefined();
      // The parked request was cleaned up when it timed out.
      expect(waiterCount()).toBe(0);
    });
  } finally {
    // A regression (a false ready) must not leave the `sleep 30` host session behind.
    await closeAndWait(own, created.id);
  }
}, 30_000);

test("a turn whose pane has long been waiting without a reply is named overdue by await and the view", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    await withEnv({ CORVI_SUBAGENT_POLL_MS: "60", CORVI_REPLY_OVERDUE_MS: "0" }, async () => {
      await run(nextForSubagent(own, created.id)); // claim #1
      const entry = (await Effect.runPromise(liveSubagents(changeOwner(own.id)))).get(created.id);
      const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry?.window);
      expect(session).toBeDefined();
      const setWaiting = (at: string): void =>
        setStatus(entry!.window, session!.incarnation, { state: "waiting", name: "claude", at });
      // A `waiting` from before the turn was sent is the previous turn's: nothing is overdue.
      setWaiting(new Date(Date.now() - 5 * 60_000).toISOString());
      expect((await run(awaitReady(own, { ids: [created.id], mode: "any" }))).overdue).toBeUndefined();
      // The turn ended after it was sent, past the grace (none here), and its reply never arrived
      // (the relay could not reach Corvi).
      const waitingSince = new Date().toISOString();
      setWaiting(waitingSince);
      const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any" }));
      expect(awaited.status).toBe("timeout");
      expect(awaited.outcomes).toEqual([]);
      expect(awaited.overdue).toEqual([{ id: created.id, turn: 1, waitingSince }]);
      // An await for that turn names it too.
      expect((await run(awaitReady(own, { ids: [created.id], mode: "any", turn: 1 }))).overdue).toEqual([
        { id: created.id, turn: 1, waitingSince },
      ]);
      const [view] = (await run(listSubagents(own))).filter((one) => one.id === created.id);
      expect(view?.replyOverdue).toEqual({ turn: 1, waitingSince });
      // The reply arrives after all: nothing is overdue any more.
      await run(recordTurn(own, created.id, { text: "late answer", inReplyTo: 1 }));
      const [settled] = (await run(listSubagents(own))).filter((one) => one.id === created.id);
      expect(settled?.replyOverdue).toBeUndefined();
    });
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

/** An agy subagent profile, and plugin folders whose agy link points into a removed worktree: what
 * a machine looked like after `update-dependencies-2` was completed. */
const brokenAgyExtension = async (): Promise<{
  readonly dirs: { readonly opencode: string; readonly antigravity: string };
  readonly gone: string;
}> => {
  const base = workspaceDir();
  await mkdir(join(base, "subagents"), { recursive: true });
  await writeFile(
    join(base, "subagents", "agy-reviewer.subagent.md"),
    "---\nlabel: agy reviewer\nharness: antigravity\n---\nReview it.\n",
  );
  const dirs = { opencode: join(tmp, "opencode-plugins"), antigravity: join(tmp, "agy-plugins") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  const gone = join(tmp, "removed-worktree", "agy-plugin");
  await rm(join(dirs.antigravity, "corvi"), { force: true });
  await symlink(gone, join(dirs.antigravity, "corvi"));
  return { dirs, gone };
};

test("an agy subagent is refused while its plugin link dangles, and leaves nothing behind", async () => {
  using errors = captureErrors();
  const own = await isolatedChange();
  const { dirs, gone } = await brokenAgyExtension();
  await withRuntime({ agentExtensions: { dirs, appRoot: tmp, repoint: false } }, async () => {
    // The server's own launcher: the refusal comes before a message is claimed or a window opens.
    const refused = run(createSubagent(own, { profile: "workspace:agy-reviewer", prompt: "Review it" }));
    await expect(refused).rejects.toThrow("Antigravity plugin is not installed");
    await expect(refused).rejects.toThrow(gone);
    await expect(refused).rejects.toThrow("bun run extension:install:antigravity");
    // The create was rolled back: no instance is left to look `working` for ever.
    expect(await run(listSubagents(own))).toEqual([]);
  });
  expect(errors.lines).toEqual([
    'subagent "agy reviewer": no subagent default is configured; "builtin:antigravity" answers instead',
  ]);
});

test("a silent agy turn names its plugin's problem as the cause, in await and the view", async () => {
  const own = await isolatedChange();
  const { dirs } = await brokenAgyExtension();
  const created = await run(
    createSubagent(own, { profile: "workspace:agy-reviewer", prompt: "Review it" }, hostLauncher),
  );
  try {
    // No grace: a turn nothing reports on is silent from its start.
    await withEnv({ CORVI_REPLY_SILENT_MS: "0" }, async () => {
      await run(nextForSubagent(own, created.id)); // claim #1; no reporter ever says anything
      await withRuntime({ agentExtensions: { dirs, appRoot: tmp, repoint: false } }, async () => {
        const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any", waitMs: 0 }));
        expect(awaited.status).toBe("timeout");
        const [late] = awaited.overdue ?? [];
        expect(late).toMatchObject({ id: created.id, turn: 1 });
        expect(late !== undefined && "silentSince" in late ? late.cause : undefined).toContain(
          "Antigravity plugin is not installed",
        );
        const [view] = (await run(listSubagents(own))).filter((one) => one.id === created.id);
        expect(view?.replyOverdue).toMatchObject({ turn: 1 });
      });
    });
  } finally {
    await closeAndWait(own, created.id);
  }
}, 30_000);

/** A launcher whose pane records every byte typed into it: a raw, unechoed `cat` into `file`, so
 * Ctrl+U and the bracketed paste arrive as bytes rather than as line editing. It starts the way the
 * real launcher does — claiming the message to start on (`launchPrompt`) — and writes that to
 * `file.prompt`, and `file.ready` once the terminal is raw. */
const typingRecorder =
  (file: string): SubagentLauncher =>
  (own, record) =>
    Effect.gen(function* () {
      const prompt = yield* launchPrompt(changeDir(own), record);
      yield* Effect.promise(() => writeFile(`${file}.prompt`, prompt?.body ?? ""));
      return yield* newSubagentWindow(changeOwner(own.id), {
        changeDir: changeDir(own),
        cwd: instanceDir(changeDir(own), record.id),
        subagentId: record.id,
        label: record.label,
        command: ["sh", "-c", `stty raw -echo; : > '${file}.ready'; exec cat > '${file}'`],
      }).pipe(Effect.mapError((failure) => new BadRequestError({ message: failure.message })));
    });

/** A byte no message can contain (`typedTurn` strips control characters): the tests' own mark in a
 * recording pane's input. */
const MARK = "\u0006";

const recorded = (file: string): Promise<string> =>
  Bun.file(file)
    .text()
    .catch(() => "");

/** What Corvi typed into a `typingRecorder` pane, without the tests' marks. */
const typedInto = async (file: string): Promise<string> => (await recorded(file)).replaceAll(MARK, "");

/** Everything typed into the pane before this call, once the pane has recorded it. A pane reads its
 * input in order, so a mark written now arrives after all of it: what is missing then was never
 * typed, rather than not recorded yet. */
const typedSoFar = async (window: string, file: string): Promise<string> => {
  const marks = async (): Promise<number> => (await recorded(file)).split(MARK).length - 1;
  const before = await marks();
  expect(await writeToHostWindow(window, MARK)).toBe(true);
  await until(marks, before + 1, budget(30_000), 20);
  return typedInto(file);
};

test("an antigravity subagent starts on its first message and has the rest typed in, one settled turn at a time", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
  );
  const record = (await run(readInstance(changeDir(own), created.id)))!;
  await run(writeRecord(changeDir(own), { ...record, harness: "antigravity" }));
  const first = record.messages[0]!.body;
  const typed = join(tmp, `${created.id}.typed`);

  // Open: the launch claims the first message for agy's command line; nothing is typed.
  await run(openSubagent(own, created.id, typingRecorder(typed)));
  expect(await Bun.file(`${typed}.prompt`).text()).toBe(first);
  expect((await run(readInstance(changeDir(own), created.id)))!.inFlight).toBe(1);
  await waitFor("the recording pane to be raw", () => Bun.file(`${typed}.ready`).exists());

  // While its reporter says working, a new message waits for the turn to settle.
  const entry = (await Effect.runPromise(liveSubagents(changeOwner(own.id)))).get(created.id)!;
  const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry.window)!;
  setStatus(entry.window, session.incarnation, {
    state: "working",
    name: "antigravity",
    at: new Date().toISOString(),
  });
  await run(
    sendToSubagent(own, created.id, "Now the tests.\nAll of them.", "orchestrator", undefined, fakeLauncher),
  );
  expect(await typedSoFar(entry.window, typed)).toBe("");

  // agy's Stop hook relays the settled turn (no message number: agy does not know it), and that
  // lets the next message in — even before the reporter's waiting has landed.
  await run(recordTurn(own, created.id, { text: "Reviewed.", key: "agy-c-1-4" }));
  const second = typedTurn("Now the tests.\nAll of them.");
  await waitFor(
    "the second message typed",
    async () => (await typedInto(typed)) === `${second.paste}${second.submit}`,
  );
  const after = (await run(readInstance(changeDir(own), created.id)))!;
  expect(after.messages.map((message) => [message.role, message.body])).toEqual([
    ["orchestrator", first],
    ["orchestrator", "Now the tests.\nAll of them."],
    ["subagent", "Reviewed."],
  ]);
  expect(after.inFlight).toBe(2);
  // The reply answers the message that was in flight, so `await --turn 1` and `result --turn 1`
  // find it, though the hook named no message.
  expect((await run(resultOfSubagent(own, created.id, 1)))?.body).toBe("Reviewed.");

  await closeAndWait(own, created.id);
}, 40_000);

test("a typed message to a subagent that has not reported waits until its window is past starting", () => {
  const opened = "2026-12-02T10:00:00.000Z";
  const at = Date.parse(opened);
  expect(startingFor(opened, at + 500)).toBe(1_500);
  expect(startingFor(opened, at + 5_000)).toBe(0);
  expect(startingFor(undefined, at)).toBe(0);
});

/** An agy subagent opened through the recording launcher, its first message claimed for the launch
 * and its pane raw. */
const typedSubagent = async (): Promise<{
  readonly own: Change;
  readonly id: string;
  readonly typed: string;
}> => {
  const own = await isolatedChange();
  // On disk, as a real change is: a reporter's `waiting` finds the change by its id.
  await Effect.runPromise(writeChange(own));
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
  );
  const record = (await run(readInstance(changeDir(own), created.id)))!;
  await run(writeRecord(changeDir(own), { ...record, harness: "antigravity" }));
  const typed = join(tmp, `${created.id}.typed`);
  await run(openSubagent(own, created.id, typingRecorder(typed)));
  await waitFor("the recording pane to be raw", () => Bun.file(`${typed}.ready`).exists());
  return { own, id: created.id, typed };
};

const sessionOf = async (
  own: Change,
  id: string,
): Promise<{ readonly window: string; readonly incarnation: number }> => {
  const entry = (await Effect.runPromise(liveSubagents(changeOwner(own.id)))).get(id)!;
  const session = (await (await hostClient()).list()).find((candidate) => candidate.id === entry.window)!;
  return { window: entry.window, incarnation: session.incarnation };
};

test("a message held back by the reporter's lag after a settle goes in when the reporter says waiting", async () => {
  // The app's watcher, for this test's length, as the server's scope holds it.
  const watching = await Effect.runPromise(Scope.make());
  await Effect.runPromise(Scope.provide(watching)(watchWaitingSubagents));
  try {
    await heldBackThenDelivered();
  } finally {
    await Effect.runPromise(Scope.close(watching, Exit.void));
  }
}, 40_000);

const heldBackThenDelivered = async (): Promise<void> => {
  const { own, id, typed } = await typedSubagent();
  expect((await run(readInstance(changeDir(own), id)))!.inFlightWindow).toBeDefined();
  // The launch's turn settles; nothing is pending yet, and the claim's window goes with it.
  await run(recordTurn(own, id, { text: "One.", key: "agy-c-1-2" }));
  expect((await run(resultOfSubagent(own, id, 1)))?.body).toBe("One.");
  expect((await run(readInstance(changeDir(own), id)))!.inFlightWindow).toBeUndefined();
  // The reporter's last heartbeat lands after the settle: the window reads working again.
  const { window, incarnation } = await sessionOf(own, id);
  setStatus(window, incarnation, { state: "working", name: "antigravity", at: new Date().toISOString() });
  const sent = await run(sendToSubagent(own, id, "Two.", "orchestrator", undefined, fakeLauncher));
  expect(await typedSoFar(window, typed)).toBe("");
  // Its `waiting` lets the message in.
  await applyStatus({ sessionId: window, incarnation, status: "waiting", name: "antigravity" });
  const two = typedTurn("Two.");
  await waitFor(
    "the held-back message typed",
    async () => (await typedInto(typed)) === `${two.paste}${two.submit}`,
  );
  expect((await run(readInstance(changeDir(own), id)))!.inFlight).toBe(sent.number);

  // A relay replayed with the first turn's key changes nothing: no reply, no settle, no typing.
  await run(recordTurn(own, id, { text: "One.", key: "agy-c-1-2" }));
  const after = (await run(readInstance(changeDir(own), id)))!;
  expect(after.messages.filter((message) => message.role === "subagent")).toHaveLength(1);
  expect(after.inFlight).toBe(sent.number);
  expect(await typedSoFar(window, typed)).toBe(`${two.paste}${two.submit}`);
  await closeAndWait(own, id);
};

test("a message is not typed into a pane that waits on a prompt of its own, and goes in once it waits at its own prompt", async () => {
  const watching = await Effect.runPromise(Scope.make());
  await Effect.runPromise(Scope.provide(watching)(watchWaitingSubagents));
  try {
    const { own, id, typed } = await typedSubagent();
    await run(recordTurn(own, id, { text: "One.", key: "agy-c-1-2" }));
    // A permission prompt: whatever is typed now, and its return, would answer it.
    const { window, incarnation } = await sessionOf(own, id);
    await applyStatus({ sessionId: window, incarnation, status: "waiting", name: "claude", blocked: true });
    const sent = await run(sendToSubagent(own, id, "Two.", "orchestrator", undefined, fakeLauncher));
    expect(await typedSoFar(window, typed)).toBe("");
    expect((await run(readInstance(changeDir(own), id)))!.inFlight).toBeUndefined();
    const [view] = (await run(listSubagents(own))).filter((one) => one.id === id);
    expect(view?.pane).toMatchObject({ status: "waiting", blocked: true });
    // The prompt is answered and the pane is back at its own: the message goes in.
    await applyStatus({ sessionId: window, incarnation, status: "waiting", name: "claude" });
    const two = typedTurn("Two.");
    await waitFor(
      "the held-back message typed",
      async () => (await typedInto(typed)) === `${two.paste}${two.submit}`,
    );
    expect((await run(readInstance(changeDir(own), id)))!.inFlight).toBe(sent.number);
    await closeAndWait(own, id);
  } finally {
    await Effect.runPromise(Scope.close(watching, Exit.void));
  }
}, 40_000);

test("a turn whose window is gone is taken over by the next message (Continue), typed once the new window is up", async () => {
  const { own, id } = await typedSubagent();
  const launched = (await run(readInstance(changeDir(own), id)))!;
  expect(launched.inFlight).toBe(1);
  await closeAndWait(own, id);
  expect((await run(readInstance(changeDir(own), id)))!.inFlight).toBe(1);

  // Reopened: the interrupted turn is not redelivered, and nothing would ever settle it.
  const typed = join(tmp, `${id}.reopened`);
  await run(openSubagent(own, id, typingRecorder(typed)));
  await waitFor("the reopened pane to be raw", () => Bun.file(`${typed}.ready`).exists());
  expect(await Bun.file(`${typed}.prompt`).text()).toBe("");
  const sent = await run(sendToSubagent(own, id, "Continue.", "user", undefined, fakeLauncher));
  const next = typedTurn("Continue.");
  await waitFor(
    "the continuing message typed",
    async () => (await typedInto(typed)) === `${next.paste}${next.submit}`,
  );
  const record = (await run(readInstance(changeDir(own), id)))!;
  expect(record.inFlight).toBe(sent.number);
  expect(record.log.some((entry) => entry.kind === "continued")).toBe(true);
  await closeAndWait(own, id);
}, 40_000);

test("Continue on an interrupted subagent whose window is gone reopens it on the new message, with no open", async () => {
  const { own, id } = await typedSubagent();
  expect((await run(readInstance(changeDir(own), id)))!.inFlight).toBe(1);
  await closeAndWait(own, id);
  // The interrupted turn's window is gone: the message sets it aside and reopens the window,
  // which starts on the message from its command line.
  const typed = join(tmp, `${id}.continued`);
  const sent = await run(sendToSubagent(own, id, "Continue.", "user", undefined, typingRecorder(typed)));
  try {
    expect(await Bun.file(`${typed}.prompt`).text()).toBe("Continue.");
    const record = (await run(readInstance(changeDir(own), id)))!;
    expect(record.inFlight).toBe(sent.number);
    expect(record.log.some((entry) => entry.kind === "continued")).toBe(true);
    expect(record.log.at(-1)?.kind).toBe("opened");
  } finally {
    await closeAndWait(own, id);
  }
}, 40_000);

test("an agy subagent pins its harness profile's effort: agy takes it only on its command line", async () => {
  const base = workspaceDir();
  await mkdir(join(base, "harnesses"), { recursive: true });
  await mkdir(join(base, "subagents"), { recursive: true });
  await writeFile(
    join(base, "harnesses", "agy-env.harness.md"),
    "---\nlabel: agy environment\nbasedOnHarnessProfile: antigravity\neffort: xhigh\n---\n",
  );
  await writeFile(
    join(base, "subagents", "agy-profile.subagent.md"),
    "---\nlabel: agy profile\nbasedOnHarnessProfile: agy-env\n---\nDo it.\n",
  );
  const created = await run(createSubagent(change, { profile: "workspace:agy-profile" }, fakeLauncher));
  expect(created.harness).toBe("antigravity");
  expect(created.effort).toBe("xhigh");
});

test("a claude subagent pins its harness profile's effort: claude takes it only on its command line", async () => {
  const base = workspaceDir();
  await mkdir(join(base, "harnesses"), { recursive: true });
  await mkdir(join(base, "subagents"), { recursive: true });
  await writeFile(
    join(base, "harnesses", "claude-env.harness.md"),
    "---\nlabel: claude environment\nbasedOnHarnessProfile: claude\neffort: max\n---\n",
  );
  await writeFile(
    join(base, "subagents", "claude-profile.subagent.md"),
    "---\nlabel: claude profile\nbasedOnHarnessProfile: claude-env\n---\nDo it.\n",
  );
  const created = await run(createSubagent(change, { profile: "workspace:claude-profile" }, fakeLauncher));
  expect(created.harness).toBe("claude");
  expect(created.effort).toBe("max");
  // And the launch passes it.
  const record = (await run(readInstance(changeDir(change), created.id)))!;
  const { command } = subagentLaunch(changeDir(change), record);
  expect(command[command.indexOf("--effort") + 1]).toBe("max");
});

test("a claim that never reached the harness is released: its message is pending again", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Go" }, fakeLauncher),
  );
  const dir = changeDir(own);
  const claimed = await run(claimInbound(dir, created.id, new Date().toISOString(), undefined, "w-1"));
  expect(claimed.status).toBe("message");
  expect((await run(readInstance(dir, created.id)))!.inFlightWindow).toBe("w-1");
  // Only the claim named is released.
  expect(await run(releaseClaim(dir, created.id, 7, new Date().toISOString()))).toBe(false);
  expect(await run(releaseClaim(dir, created.id, 1, new Date().toISOString()))).toBe(true);
  const record = (await run(readInstance(dir, created.id)))!;
  expect(record.inFlight).toBeUndefined();
  expect(record.inFlightWindow).toBeUndefined();
  expect(pendingInbound(record)?.number).toBe(1);
});

test("a typed turn is stale only once its window is gone, never while it is launching", () => {
  const live = { window: "w-2", windowId: "w-2" };
  expect(claimIsStale({ inFlight: 3, inFlightWindow: "w-1" }, live)).toBe(true);
  expect(claimIsStale({ inFlight: 3, inFlightWindow: "w-2" }, live)).toBe(false);
  expect(claimIsStale({ inFlight: 3, inFlightWindow: "w-1" }, undefined)).toBe(true);
  expect(claimIsStale({ inFlight: 3, inFlightWindow: LAUNCHING }, undefined)).toBe(false);
  expect(claimIsStale({ inFlightWindow: "w-1" }, live)).toBe(false);
});

/** Call a subagent long-poll route with a client signal, standing in for the one `serve` aborts
 * when the client hangs up (that wiring is pinned in `serve.test.ts`). Park it, hang up, and pin
 * that the waiter is released at once (the horizon is a minute away) and the run ends as
 * interrupted, not answered. */
const parkThenHangUp = async (
  pattern: "/api/changes/:id/subagents/await" | "/api/changes/:id/subagents/:subagent/next",
  path: string,
  params: Record<string, string>,
): Promise<void> => {
  const client = new AbortController();
  const request = Object.assign(new Request(`http://localhost${path}`, { signal: client.signal }), {
    params,
  });
  const route = subagentsRoutes[pattern] as { GET: (req: typeof request) => Promise<Response> };
  const ended = route.GET(request).then(
    () => "answered",
    () => "interrupted",
  );
  await waitFor(`${path} to park`, async () => waiterCount() === 1, budget(5_000));
  client.abort();
  await waitFor(`${path} to let go of its waiter`, async () => waiterCount() === 0, budget(2_000));
  expect(await ended).toBe("interrupted");
};

test("a parked next or await whose client hangs up is interrupted, freeing its waiter at once", async () => {
  const own = await isolatedChange();
  // On disk, as a real change is: the route reads the change by its id.
  await Effect.runPromise(writeChange(own));
  // `next` parks once its one message is handed over and the turn settled; `await` parks on a
  // live subagent that is busy with nothing to settle it.
  const settled = (
    await run(
      createSubagent(own, { profile: "workspace:subagents/reviewer", prompt: "Review it" }, fakeLauncher),
    )
  ).id;
  await run(nextForSubagent(own, settled));
  await run(recordTurn(own, settled, { text: "done" }));
  const busy = await liveBusy(own);
  try {
    // A horizon far beyond the waits below: only the hang-up can end these parks in time.
    await withEnv({ CORVI_SUBAGENT_POLL_MS: String(budget(60_000)) }, async () => {
      await parkThenHangUp(
        "/api/changes/:id/subagents/:subagent/next",
        `/api/changes/${own.id}/subagents/${settled}/next`,
        { id: own.id, subagent: settled },
      );
      await parkThenHangUp(
        "/api/changes/:id/subagents/await",
        `/api/changes/${own.id}/subagents/await?id=${busy}`,
        {
          id: own.id,
        },
      );
    });
  } finally {
    await closeAndWait(own, busy);
  }
}, 30_000);

test("a turn that ended on a usage limit answers failed, and the answer the harness still gives takes its place", async () => {
  const limit = "You've hit your 5-hour limit · resets 11:40pm (Europe/Amsterdam)";
  const { own, id } = await typedSubagent();
  try {
    await run(recordTurn(own, id, { text: limit, failed: limit, key: "claude-failure-1" }));
    const failed = { id, status: "failed" as const, turn: 1, reply: 2, failed: limit };
    const awaited = await run(awaitReady(own, { ids: [id], mode: "any" }));
    expect(awaited).toMatchObject({ status: "failed", outcomes: [failed] });
    expect(awaited.subagents?.[0]).toMatchObject({ awaitingReply: false, failed: limit });
    expect((await run(awaitReady(own, { ids: [id], mode: "any", turn: 1 }))).outcomes).toEqual([failed]);
    const [view] = (await run(listSubagents(own))).filter((one) => one.id === id);
    expect(view).toMatchObject({ activity: "idle", awaitingReply: false, failed: limit });
    expect(view?.log.at(-1)).toMatchObject({ kind: "turn_settled", note: `failed: ${limit}` });

    // The limit resets and the harness goes on by itself: the await waits for it again.
    const { window, incarnation } = await sessionOf(own, id);
    setStatus(window, incarnation, { state: "working", name: "claude", at: new Date().toISOString() });
    const checked = await run(awaitReady(own, { ids: [id], mode: "any", turn: 1, waitMs: 0 }));
    expect(checked.status).toBe("timeout");

    // Nothing is in flight any more, and the answer is still the failed turn's.
    const reply = await run(recordTurn(own, id, { text: "The review.", key: "claude-stop-2" }));
    expect(reply.inReplyTo).toBe(1);
    expect((await run(awaitReady(own, { ids: [id], mode: "any", turn: 1 }))).outcomes).toEqual([
      { id, status: "ready", reason: "replied", turn: 1, reply: 3 },
    ]);
    expect((await run(resultOfSubagent(own, id, 1)))?.body).toBe("The review.");

    // A turn the user then types in the pane answers nothing of the orchestrator's.
    const typedByUser = await run(recordTurn(own, id, { text: "You're welcome.", key: "claude-stop-3" }));
    expect(typedByUser.inReplyTo).toBeUndefined();
  } finally {
    await closeAndWait(own, id);
  }
}, 40_000);

test("await --all ranks failed under interrupted and over ready", async () => {
  const own = await isolatedChange();
  const create = async (prompt: string): Promise<string> =>
    (await run(createSubagent(own, { profile: "workspace:subagents/reviewer", prompt }, fakeLauncher))).id;
  const [interrupted, failed, ready] = [await create("a"), await create("b"), await create("c")];
  for (const id of [interrupted, failed, ready]) await run(nextForSubagent(own, id));
  await run(recordTurn(own, failed, { text: "x", inReplyTo: 1, failed: "quota exceeded" }));
  await run(recordTurn(own, ready, { text: "Done.", inReplyTo: 1 }));
  const settled = async (ids: readonly string[]): Promise<string> =>
    (await run(awaitReady(own, { ids, mode: "all" }))).status;
  expect(await settled([failed, ready])).toBe("failed");
  expect(await settled([interrupted, failed, ready])).toBe("interrupted");
});

test("a subagent is not started on a harness turned off, nor on one Corvi does not have", async () => {
  const own = await isolatedChange();
  const recordOn = async (harness: string): Promise<string> => {
    const id = `${harness}-${Math.random().toString(36).slice(2, 8)}`;
    const record: SubagentRecord = {
      id,
      changeId: own.id,
      profile: "workspace:subagents/reviewer",
      label: "Reviewer",
      harness,
      createdBy: "orchestrator",
      createdAt: new Date().toISOString(),
      log: [],
    };
    await run(createInstance(changeDir(own), record));
    return id;
  };
  const before = await readFile(configPath(), "utf8").catch(() => undefined);
  await writeFile(
    configPath(),
    JSON.stringify({ ...JSON.parse(before ?? "{}"), disabledHarnesses: ["claude"] }),
  );
  reloadConfigSync();
  try {
    // Refused by the server's own launcher before anything is opened.
    await expect(run(openSubagent(own, await recordOn("claude")))).rejects.toThrow(
      "Claude Code is turned off in Settings › Harnesses",
    );
    await expect(run(openSubagent(own, await recordOn("gone")))).rejects.toThrow(
      'unknown harness "gone": Corvi has no such harness',
    );
  } finally {
    if (before === undefined) await rm(configPath(), { force: true });
    else await writeFile(configPath(), before);
    reloadConfigSync();
  }
});
