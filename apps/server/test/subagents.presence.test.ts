/** Subagent operations over a scripted presence: what await, send and open decide when a window is
 * live, gone, or the terminal host cannot be read. No terminal host runs here; discovery, selection,
 * close and typing are tested on a real one in `subagents.instances.test.ts`. */
import { beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";

import { pendingInbound, type SubagentWithMessages } from "@corvi/agents/instance";
import { readInstance, writeRecord } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import type { SubagentInstanceDto } from "@corvi/contracts/subagents";
import { changeDir } from "../src/change/server/index.ts";
import {
  closeSubagent,
  createSubagent,
  listSubagents,
  listSubagentsStrict,
  openSubagent,
  reopenDetached,
} from "../src/subagents/server/instances.ts";
import type { SubagentPresence } from "../src/subagents/server/presence.ts";
import {
  awaitReady,
  nextForSubagent,
  recordTurn,
  resultOfSubagent,
  sendToSubagent,
} from "../src/subagents/server/turns.ts";
import { waiterCount } from "../src/subagents/server/waiters.ts";
import { budget, captureErrors, waitFor, withEnv } from "./helpers.ts";
import {
  deliveredThrough,
  fakeLauncher,
  installReviewer,
  isolatedChange,
  onceParked,
  REVIEWER,
  scriptedPresence,
} from "./subagentFixtures.ts";

const presence = scriptedPresence();

const run = <A>(effect: Effect.Effect<A, unknown, SubagentPresence>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, presence.layer));

beforeAll(installReviewer);

/** A subagent with a live window whose first message no relay picks up: busy, with nothing to
 * settle it. */
const liveBusy = async (own: Change, prompt = "Review it"): Promise<string> =>
  (await run(createSubagent(own, { profile: REVIEWER, prompt }, presence.launcher))).id;

const recordOf = async (own: Change, id: string): Promise<SubagentWithMessages> =>
  (await run(readInstance(changeDir(own), id)))!;

/** Each state a subagent's first turn can be in, what an await answers once its window is gone, and
 * whether that answer is on disk, so it holds without knowing the window. */
const STATES: readonly {
  readonly state: string;
  readonly arrange: (own: Change, id: string) => Promise<unknown>;
  readonly gone: Readonly<Record<string, unknown>>;
  readonly onDisk?: true;
}[] = [
  { state: "a pending message", arrange: async () => undefined, gone: { status: "lost" } },
  {
    state: "a turn in flight",
    arrange: (own, id) => run(nextForSubagent(own, id)),
    gone: { status: "interrupted" },
  },
  {
    state: "a delivered turn with no reply",
    arrange: (own, id) => deliveredThrough(own, id, 1),
    gone: { status: "ready", reason: "idle" },
  },
  {
    state: "a failed turn",
    arrange: async (own, id) => {
      await run(nextForSubagent(own, id));
      await run(recordTurn(own, id, { text: "x", inReplyTo: 1, failed: "quota exceeded" }));
    },
    gone: { status: "failed", reply: 2, failed: "quota exceeded" },
  },
  {
    state: "an answered turn",
    arrange: async (own, id) => {
      await run(nextForSubagent(own, id));
      await run(recordTurn(own, id, { text: "Done.", inReplyTo: 1 }));
    },
    gone: { status: "ready", reason: "replied", reply: 2 },
    onDisk: true,
  },
];

for (const { state, arrange, gone, onDisk } of STATES) {
  test(`with a host that cannot be read, await ${onDisk ? "still answers" : "does not settle"} ${state}`, async () => {
    const own = await isolatedChange();
    const id = await liveBusy(own);
    await arrange(own, id);
    presence.unreadable(own);
    // A check-in and a parked wait decide alike.
    for (const waitMs of [0, 50]) {
      const awaited = await run(awaitReady(own, { ids: [id], mode: "any", waitMs }));
      expect(awaited.status).toBe(onDisk ? "ready" : "timeout");
      expect(awaited.outcomes).toEqual(onDisk ? [{ id, turn: 1, ...gone } as never] : []);
      expect(awaited.subagents).toMatchObject([{ id, presence: "unknown", interrupted: false }]);
    }
    // Read again, and the window seen gone: now the state answers.
    presence.readable(own);
    presence.gone(own, id);
    for (const waitMs of [0, 50]) {
      const awaited = await run(awaitReady(own, { ids: [id], mode: "any", waitMs }));
      expect(awaited.outcomes).toEqual([{ id, turn: 1, ...gone } as never]);
    }
  });
}

test("an await parked while the host cannot be read answers once it reads again", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  presence.gone(own, id);
  presence.unreadable(own);
  const [awaited] = await run(
    Effect.all(
      [
        awaitReady(own, { ids: [id], mode: "any" }),
        onceParked(
          1,
          Effect.sync(() => presence.readable(own)),
        ),
      ],
      { concurrency: "unbounded" },
    ),
  );
  expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
});

/** A subagent whose turns are typed into its pane (agy), with its first turn in flight there. */
const typedInFlight = async (own: Change): Promise<string> => {
  const { id } = await run(createSubagent(own, { profile: REVIEWER, prompt: "x" }, fakeLauncher));
  await run(writeRecord(changeDir(own), { ...(await recordOf(own, id)), harness: "antigravity" }));
  await run(reopenDetached(own, id, presence.launcher));
  expect(await recordOf(own, id)).toMatchObject({ inFlight: 1, inFlightWindow: "@scripted-1" });
  return id;
};

for (const reads of [1, Number.POSITIVE_INFINITY]) {
  test(`a message to a typed subagent keeps the turn in flight and opens nothing when ${reads === 1 ? "the first read of the host fails" : "the host cannot be read"}`, async () => {
    const own = await isolatedChange();
    const id = await typedInFlight(own);
    presence.gone(own, id);
    presence.unreadable(own, reads);
    using errors = captureErrors();
    const sent = await run(sendToSubagent(own, id, "More", "orchestrator", undefined, presence.launcher));
    expect(errors.lines).toEqual(
      reads === 1
        ? []
        : [`subagent ${id}: typing the next message failed: the terminal host does not answer`],
    );
    const record = await recordOf(own, id);
    expect(record).toMatchObject({ inFlight: 1, inFlightWindow: "@scripted-1" });
    expect(record.messages.at(-1)).toMatchObject({ number: sent.number, body: "More" });
    expect(presence.launches(own)).toBe(1);
  });
}

test("a message to a typed subagent whose window is seen gone takes the turn's place in a new window", async () => {
  const own = await isolatedChange();
  const id = await typedInFlight(own);
  presence.gone(own, id);
  const sent = await run(sendToSubagent(own, id, "More", "orchestrator", undefined, presence.launcher));
  const record = await recordOf(own, id);
  expect(record).toMatchObject({ inFlight: sent.number, inFlightWindow: "@scripted-2" });
  expect(record.log.some((entry) => entry.kind === "continued")).toBe(true);
  expect(presence.launches(own)).toBe(2);
});

for (const [doing, status] of [
  ["is working", { agentStatus: "working" }],
  ["waits on a prompt of its own", { agentStatus: "waiting", agentBlocked: true }],
] as const) {
  test(`a message to a typed subagent stays pending while its pane ${doing}`, async () => {
    const own = await isolatedChange();
    const id = await typedInFlight(own);
    // Its turn is over, so only what the pane reports holds the message back.
    const settled = { ...(await recordOf(own, id)), inFlight: undefined, inFlightWindow: undefined };
    await run(writeRecord(changeDir(own), settled));
    presence.reports(own, id, status);
    using errors = captureErrors();
    const sent = await run(sendToSubagent(own, id, "More", "orchestrator", undefined, presence.launcher));
    // Typing into a window no host has would fail, and be logged.
    expect(errors.lines).toEqual([]);
    expect(pendingInbound(await recordOf(own, id))?.number).toBe(sent.number);
    expect(presence.launches(own)).toBe(1);
  });
}

test("a message is kept, and nothing opened, when the host cannot be read", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  presence.unreadable(own);
  using errors = captureErrors();
  const sent = await run(sendToSubagent(own, id, "More", "orchestrator", undefined, presence.launcher));
  expect(errors.lines).toEqual([
    `subagent ${id}: reopening to deliver message ${sent.number} failed: the terminal host does not answer`,
  ]);
  expect((await recordOf(own, id)).messages.at(-1)?.number).toBe(sent.number);
  expect(presence.launches(own)).toBe(1);
});

test("an open is refused when the host cannot be read, rather than start a second window", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  presence.unreadable(own);
  await expect(run(openSubagent(own, id, presence.launcher))).rejects.toThrow(
    "the terminal host does not answer",
  );
  expect(presence.launches(own)).toBe(1);
});

test("a create repeated with its key answers with the subagent's window as it is now", async () => {
  const own = await isolatedChange();
  const create = (): Promise<SubagentInstanceDto> =>
    run(createSubagent(own, { profile: REVIEWER, prompt: "x" }, presence.launcher, "create-1"));
  const { id } = await create();
  expect(await create()).toMatchObject({ id, presence: "attached" });
  presence.unreadable(own);
  expect(await create()).toMatchObject({ id, presence: "unknown" });
  expect(presence.launches(own)).toBe(1);
});

test("the strict list fails when the host cannot be read; the page's list still answers", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  await run(nextForSubagent(own, id));
  presence.unreadable(own);
  expect(await run(Effect.flip(listSubagentsStrict(own)))).toMatchObject({
    message: "the terminal host does not answer",
  });
  // Not "interrupted": its turn may be going on in a window nobody could read.
  expect(await run(listSubagents(own))).toMatchObject([
    { id, presence: "unknown", activity: "working", interrupted: false },
  ]);
});

test("await wakes on a relayed reply and reports it parked", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: REVIEWER, prompt: "Review it" }, presence.launcher),
  );
  // The live turn is working, so the await is not ready until its reply lands; the relayed
  // reply names turn 1 and is what wakes the await.
  await run(nextForSubagent(own, created.id));
  const [awaited] = await run(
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
});

test("a check-in answers timeout with how a busy target stands, and all waits for every target", async () => {
  const own = await isolatedChange();
  // Its first message is not picked up while its window lives: nothing settles it.
  const busy = await liveBusy(own);
  const settled = (await run(createSubagent(own, { profile: REVIEWER, prompt: "b" }, fakeLauncher))).id;
  await run(nextForSubagent(own, settled)); // claimed with no live window: interrupted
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
});

test("a wait is cut to the long poll's park, and a shorter one is honoured", async () => {
  const own = await isolatedChange();
  const busy = await liveBusy(own);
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
});

test("await on a closed subagent resolves lost rather than blocking", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
  const [awaited] = await run(
    Effect.all([awaitReady(own, { ids: [id], mode: "any" }), onceParked(1, closeSubagent(own, id))], {
      concurrency: "unbounded",
    }),
  );
  expect(awaited.status).toBe("lost");
  expect(awaited.outcomes).toEqual([{ id, status: "lost", turn: 1 }]);
});

test("await --all reports a lost subagent even though another becomes ready", async () => {
  const own = await isolatedChange();
  const a = await run(createSubagent(own, { profile: REVIEWER, prompt: "a" }, fakeLauncher));
  const b = { id: await liveBusy(own, "b") };
  await run(closeSubagent(own, a.id));
  await run(nextForSubagent(own, b.id));
  // a is lost from the start, so only b parks, until its reply.
  const [awaited] = await run(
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
});

test("a parked reply is held back while a newer message of yours is queued", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own);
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
});

test("await holds back while a message is still undelivered, and answers timeout", async () => {
  await withEnv({ CORVI_SUBAGENT_POLL_MS: "60" }, async () => {
    const own = await isolatedChange();
    const id = await liveBusy(own);
    // The prompt was appended but the relay has not picked it up: not "idle with nothing
    // pending", so the answer is the horizon — never a false ready on the pre-claim gap.
    const awaited = await run(awaitReady(own, { ids: [id], mode: "any" }));
    expect(awaited.status).toBe("timeout");
    expect(awaited.outcomes).toEqual([]);
  });
  // The parked requests were cleaned up when they timed out.
  expect(waiterCount()).toBe(0);
});

test("await --any resolves on whichever subagent becomes ready first", async () => {
  const own = await isolatedChange();
  const a = await run(createSubagent(own, { profile: REVIEWER, prompt: "a" }, presence.launcher));
  const b = await run(createSubagent(own, { profile: REVIEWER, prompt: "b" }, presence.launcher));
  await run(nextForSubagent(own, a.id));
  await run(nextForSubagent(own, b.id));
  const [awaited] = await run(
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
});

test("await --all waits for every subagent to be ready", async () => {
  const own = await isolatedChange();
  const a = await run(createSubagent(own, { profile: REVIEWER, prompt: "a" }, presence.launcher));
  const b = await run(createSubagent(own, { profile: REVIEWER, prompt: "b" }, presence.launcher));
  await run(nextForSubagent(own, a.id));
  await run(nextForSubagent(own, b.id));
  const [awaited] = await run(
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
});

test("await --turn returns an earlier reply while a newer turn is in flight", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: REVIEWER, prompt: "Review it" }, presence.launcher),
  );
  await run(nextForSubagent(own, created.id)); // claim #1
  await run(recordTurn(own, created.id, { text: "first answer", inReplyTo: 1 })); // reply #2
  await run(sendToSubagent(own, created.id, "More detail", "orchestrator", undefined, fakeLauncher)); // inbound #3
  await run(nextForSubagent(own, created.id)); // claim #3, live window attached
  const awaited = await run(awaitReady(own, { ids: [created.id], mode: "any", turn: 1 }));
  expect(awaited.status).toBe("ready");
  expect(awaited.outcomes).toEqual([
    { id: created.id, status: "ready", reason: "replied", turn: 1, reply: 2 },
  ]);
});

test("await --turn waits for an unsettled turn and wakes on its reply", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: REVIEWER, prompt: "Review it" }, presence.launcher),
  );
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
    const [awaited] = await run(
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
});

test("a reply cannot credit a turn the relay never delivered", async () => {
  const own = await isolatedChange();
  const id = await liveBusy(own); // #1 orchestrator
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
});

test("await --all discards a settled sibling when the horizon expires", async () => {
  const own = await isolatedChange();
  const settled = await run(createSubagent(own, { profile: REVIEWER, prompt: "a" }, fakeLauncher));
  const waiting = { id: await liveBusy(own, "b") };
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
});

test("an await whose time runs out before its first read still answers what has settled", async () => {
  const own = await isolatedChange();
  const replied = await run(createSubagent(own, { profile: REVIEWER, prompt: "a" }, fakeLauncher));
  await deliveredThrough(own, replied.id, 1);
  await run(recordTurn(own, replied.id, { text: "Done.", inReplyTo: 1 }));
  const busy = await liveBusy(own, "b");
  const outcome = { id: replied.id, status: "ready", reason: "replied", turn: 1, reply: 2 } as const;
  for (const mode of ["any", "all"] as const) {
    presence.stallsOnce(own);
    const awaited = await run(awaitReady(own, { ids: [replied.id], mode, waitMs: 50 }));
    expect(awaited).toMatchObject({ status: "ready", outcomes: [outcome] });
  }
  // One that is still busy settles nothing, alone or beside one that has.
  for (const input of [
    { ids: [busy], mode: "any" },
    { ids: [replied.id, busy], mode: "all" },
  ] as const) {
    presence.stallsOnce(own);
    const awaited = await run(awaitReady(own, { ...input, waitMs: 50 }));
    expect(awaited).toMatchObject({ status: "timeout", outcomes: [] });
  }
});

test("await --all parks every target concurrently", async () => {
  const own = await isolatedChange();
  const a = { id: await liveBusy(own, "a") };
  const b = { id: await liveBusy(own, "b") };
  // A horizon with room to sample: both targets are far from settled, so both must park.
  await withEnv({ CORVI_SUBAGENT_POLL_MS: String(budget(2_000)) }, async () => {
    const awaited = run(awaitReady(own, { ids: [a.id, b.id], mode: "all" }));
    // Reading the waiter registry while they wait shows two registrations: `all` started every
    // target rather than running them in sequence (which would have only the first parked).
    await waitFor("both targets to park", async () => waiterCount() === 2, budget(1_000));
    const settled = await awaited;
    expect(settled.status).toBe("timeout");
    expect(settled.outcomes).toEqual([]);
    // The interrupt path closed every registration.
    expect(waiterCount()).toBe(0);
  });
});

test("an attributed reply for turn 1 does not settle the claimed turn 3", async () => {
  const own = await isolatedChange();
  const created = await run(
    createSubagent(own, { profile: REVIEWER, prompt: "Review it" }, presence.launcher),
  );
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
    const [awaited] = await run(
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
});
