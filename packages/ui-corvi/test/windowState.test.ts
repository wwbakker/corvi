import { expect, test } from "bun:test";

import type { TerminalWindow } from "@corvi/contracts/terminal";
import { budget, until } from "@corvi/test-support/wait";
import { makeWindowsStore, type WindowsTransport } from "../src/app-root/sources/windowState.ts";

/**
 * The page's window store: the ordering rules that keep a slow source, a slow mutation or an
 * out-of-order response from rolling back a newer selection. These drive the store the React hook
 * uses, with a scripted transport, so a request can be completed in a chosen order rather than
 * racing a real server.
 */
const terminalWindow = (id: string, active: boolean): TerminalWindow => ({
  index: 0,
  id,
  label: id,
  detail: "",
  attention: false,
  active,
  activity: false,
  panes: [id],
  activePane: id,
});

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
};

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** A turn of the event loop: every microtask a settled transport promise queued has run. */
const flush = (): Promise<void> => Bun.sleep(0);

const transport = (over: Partial<WindowsTransport> = {}): WindowsTransport => ({
  list: async () => ({}),
  // The selection names its window; only a test that cares about the id reads it.
  act: async (_sourceId, _generation, _changeId, action) => [terminalWindow(action.window ?? "w0", true)],
  ...over,
});

const activeId = (
  sourceId: string,
  changeId: string,
  store: ReturnType<typeof makeWindowsStore>,
): string | undefined =>
  store.snapshot().bySource[sourceId]?.byChange[changeId]?.find((window) => window.active)?.id;

test("a local answer is published while a remote read is still pending", async () => {
  const remote = deferred<Record<string, TerminalWindow[]>>();
  const store = makeWindowsStore(
    transport({
      list: (sourceId) =>
        sourceId === "remote"
          ? remote.promise
          : Promise.resolve({ "LOCAL-1": [terminalWindow("w-local", true)] }),
    }),
  );
  store.setSources(["", "remote"]);
  store.reconfigure("remote", "g1", true);
  await flush();
  // The local source did not wait for the remote one.
  expect(store.snapshot().bySource[""]?.byChange["LOCAL-1"]?.[0]?.id).toBe("w-local");
  expect(store.snapshot().bySource["remote"]).toBeUndefined();

  remote.resolve({ "REMOTE-1": [terminalWindow("w-remote", true)] });
  await flush();
  expect(store.snapshot().bySource["remote"]?.byChange["REMOTE-1"]?.[0]?.id).toBe("w-remote");
});

test("a failed read keeps the last known list and stops vouching for it", async () => {
  let offline = false;
  const store = makeWindowsStore(
    transport({
      list: async () => {
        if (offline) throw new Error("offline");
        return { C: [terminalWindow("w1", true)] };
      },
    }),
  );
  store.setSources([""]);
  await flush();
  expect(store.snapshot().bySource[""]?.fresh).toBe(true);

  offline = true;
  store.refresh();
  await flush();
  // Old data is retained but not claimed live; it is not replaced by an empty list.
  expect(store.snapshot().bySource[""]?.byChange["C"]?.[0]?.id).toBe("w1");
  expect(store.snapshot().bySource[""]?.fresh).toBe(false);
});

test("conflicting selections are serialized and the last one wins", async () => {
  const calls: string[] = [];
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true), terminalWindow("w1", false)] }),
      act: async (_sourceId, _generation, _changeId, action) => {
        const chosen = action.window ?? "";
        calls.push(chosen);
        return [terminalWindow("w0", chosen === "w0"), terminalWindow("w1", chosen === "w1")];
      },
    }),
  );
  store.setSources([""]);
  await flush();

  const first = store.select("", "C", "w0");
  const second = store.select("", "C", "w1");
  await Promise.all([first, second]);
  // The second reached the server only after the first answered, so the server saw them in order.
  expect(calls).toEqual(["w0", "w1"]);
  expect(activeId("", "C", store)).toBe("w1");
});

test("the local source's selections are sent while the page settles its sources", async () => {
  // As the app does on load: the sources are set, and the local one is reconfigured again each time
  // the workspaces' availability changes — with the same generation, so nothing it holds is retired.
  const held = deferred<readonly TerminalWindow[]>();
  const sent: string[] = [];
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", false), terminalWindow("w1", true)] }),
      act: (_sourceId, _generation, _changeId, action) => {
        sent.push(action.window ?? "");
        if (sent.length === 1) return held.promise;
        return Promise.resolve([terminalWindow("w0", false), terminalWindow("w1", true)]);
      },
    }),
  );
  store.setSources([""]);
  store.reconfigure("", "", true);
  await flush();

  const away = store.select("", "C", "w0");
  const back = store.select("", "C", "w1");
  store.reconfigure("", "", true);
  store.setSources(["", "remote"]);
  store.reconfigure("", "", true);
  held.resolve([terminalWindow("w0", true), terminalWindow("w1", false)]);
  await Promise.all([away, back]);
  // Both were sent, in order, and the later one is the one on screen.
  expect(sent).toEqual(["w0", "w1"]);
  expect(activeId("", "C", store)).toBe("w1");
  expect(store.snapshot().errors[""]).toBeUndefined();
});

test("a slow earlier selection cannot overwrite the later one", async () => {
  const held = deferred<readonly TerminalWindow[]>();
  const sent: string[] = [];
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true), terminalWindow("w1", false)] }),
      act: (_sourceId, _generation, _changeId, action) => {
        sent.push(action.window ?? "");
        if (action.window === "w0") return held.promise;
        return Promise.resolve([terminalWindow("w0", false), terminalWindow("w1", true)]);
      },
    }),
  );
  store.setSources([""]);
  await flush();

  const first = store.select("", "C", "w0");
  const second = store.select("", "C", "w1");
  await flush();
  // The later selection is queued, not racing: only the first has been sent.
  expect(sent).toEqual(["w0"]);

  held.resolve([terminalWindow("w0", true), terminalWindow("w1", false)]);
  await Promise.all([first, second]);
  expect(activeId("", "C", store)).toBe("w1");
});

test("a mutation on one change does not suppress another change's mutation", async () => {
  const heldA = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      list: async () => ({}),
      act: (_sourceId, _generation, changeId) =>
        changeId === "A" ? heldA.promise : Promise.resolve([terminalWindow("b1", true)]),
    }),
  );
  store.setSources([""]);
  await flush();

  const a = store.select("", "A", "a1");
  const b = store.select("", "B", "b1");
  await b;
  // B published while A's slower write was still in flight.
  expect(store.snapshot().bySource[""]?.byChange["B"]?.[0]?.id).toBe("b1");
  expect(store.snapshot().bySource[""]?.byChange["A"]).toBeUndefined();

  heldA.resolve([terminalWindow("a1", true)]);
  await a;
  expect(store.snapshot().bySource[""]?.byChange["A"]?.[0]?.id).toBe("a1");
});

test("a read that raced a mutation is dropped and reconciled after the write settles", async () => {
  // A fake server whose reads always answer with its current active window, updated by writes.
  let serverActive = "w0";
  let reads = 0;
  const held = deferred<void>();
  const store = makeWindowsStore(
    transport({
      list: async () => {
        reads += 1;
        return { C: [terminalWindow(serverActive, true)] };
      },
      act: (_sourceId, _generation, _changeId, action) => {
        if (action.window !== "w1") return Promise.resolve([terminalWindow(serverActive, true)]);
        return held.promise.then(() => {
          serverActive = "w1";
          return [terminalWindow(serverActive, true)];
        });
      },
    }),
  );
  store.setSources([""]);
  await flush();
  expect(store.snapshot().bySource[""]?.byChange["C"]?.[0]?.id).toBe("w0");

  const select = store.select("", "C", "w1");
  store.refresh();
  await flush();
  // The refreshed read raced the pending write, so it was not published.
  expect(store.snapshot().bySource[""]?.byChange["C"]?.[0]?.id).toBe("w0");

  held.resolve();
  await select;
  await flush();
  // The write landed, and the dropped read was reconciled with a fresh one afterwards.
  expect(store.snapshot().bySource[""]?.byChange["C"]?.[0]?.id).toBe("w1");
  expect(reads).toBeGreaterThanOrEqual(3);
});

test("a result for a source that is gone cannot be published", async () => {
  const held = deferred<Record<string, TerminalWindow[]>>();
  const store = makeWindowsStore(transport({ list: () => held.promise }));
  store.setSources(["remote"]);
  await flush();
  store.setSources([""]);

  held.resolve({ R: [terminalWindow("r", true)] });
  await flush();
  expect(store.snapshot().bySource["remote"]).toBeUndefined();
});

test("a read in flight when its source is removed and re-added cannot republish", async () => {
  const stale = deferred<Record<string, TerminalWindow[]>>();
  let calls = 0;
  const store = makeWindowsStore(
    transport({
      list: async () => {
        calls += 1;
        if (calls === 1) return stale.promise;
        return { S: [terminalWindow("fresh", true)] };
      },
    }),
  );
  store.setSources(["remote"]);
  store.reconfigure("remote", "g1", true);
  await flush(); // read 1 is in flight
  store.setSources([]); // removed: its facts are dropped
  store.setSources(["remote"]); // re-added: a fresh facts object and a fresh read
  store.reconfigure("remote", "g1", true);
  await flush();
  expect(store.snapshot().bySource["remote"]?.byChange["S"]?.[0]?.id).toBe("fresh");

  // The old read settles with pre-removal data; it must neither publish nor schedule a read.
  stale.resolve({ S: [terminalWindow("stale", true)] });
  await flush();
  expect(store.snapshot().bySource["remote"]?.byChange["S"]?.[0]?.id).toBe("fresh");
  expect(calls).toBe(2);
});

test("a queued mutation for a removed source is not sent and never publishes", async () => {
  const held = deferred<readonly TerminalWindow[]>();
  const sent: string[] = [];
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true)] }),
      act: async (_sourceId, _generation, _changeId, action) => {
        sent.push(action.window ?? "");
        return action.window === "w0" ? held.promise : Promise.resolve([terminalWindow("w1", true)]);
      },
    }),
  );
  store.setSources(["remote"]);
  await flush();
  const first = store.select("remote", "C", "w0");
  await flush(); // the first send is in flight
  const second = store.select("remote", "C", "w1"); // waits for its turn
  store.setSources([]); // the source is gone before the second send leaves

  held.resolve([terminalWindow("w0", true)]);
  await Promise.all([first, second]);
  // The queued send was dropped at the entry guard; the in-flight one did not publish.
  expect(sent).toEqual(["w0"]);
  expect(store.snapshot().bySource["remote"]).toBeUndefined();
});

test("the same change id on two sources stays separate", async () => {
  const store = makeWindowsStore(
    transport({
      list: async (sourceId) => ({
        SAME: [terminalWindow(`${sourceId === "" ? "local" : sourceId}-w`, true)],
      }),
    }),
  );
  store.setSources(["", "remote"]);
  store.reconfigure("remote", "g1", true);
  await flush();
  expect(store.snapshot().bySource[""]?.byChange["SAME"]?.[0]?.id).toBe("local-w");
  expect(store.snapshot().bySource["remote"]?.byChange["SAME"]?.[0]?.id).toBe("remote-w");
});

test("an old refresh completing after an adopted create cannot remove the new window", async () => {
  let serverWindows: TerminalWindow[] = [terminalWindow("w0", true)];
  const stale = deferred<Record<string, TerminalWindow[]>>();
  let reads = 0;
  const store = makeWindowsStore(
    transport({
      list: async () => {
        reads += 1;
        if (reads === 2) return stale.promise; // the refresh captured before the create
        return { C: serverWindows };
      },
      act: async () => {
        serverWindows = [...serverWindows, terminalWindow("w1", true)];
        return serverWindows;
      },
    }),
  );
  store.setSources([""]);
  await flush();

  store.refresh();
  await flush(); // read 2 is in flight with only w0
  // The create's own answer, applied through the queue the moment it is in hand; the server it
  // came from has the window now, which is what a later read would answer too.
  serverWindows = [terminalWindow("w0", true), terminalWindow("w1", true)];
  await store.adopt("", "C", serverWindows);
  expect(store.snapshot().bySource[""]?.byChange["C"]?.map((window) => window.id)).toEqual(["w0", "w1"]);

  // The older refresh answers with the state before the create; it must not remove the window.
  stale.resolve({ C: [terminalWindow("w0", true)] });
  await flush();
  expect(store.snapshot().bySource[""]?.byChange["C"]?.map((window) => window.id)).toEqual(["w0", "w1"]);
});

test("a successfully empty read is fresh; a failed first read is not", async () => {
  const answered = makeWindowsStore(transport({ list: async () => ({}) }));
  answered.setSources([""]);
  await flush();
  expect(answered.snapshot().bySource[""]?.byChange).toEqual({});
  // The source really said "none", which is not the same as knowing nothing.
  expect(answered.snapshot().bySource[""]?.fresh).toBe(true);

  const failing = makeWindowsStore(
    transport({
      list: async () => {
        throw new Error("offline");
      },
    }),
  );
  failing.setSources([""]);
  await flush();
  expect(failing.snapshot().bySource[""]?.byChange).toEqual({});
  expect(failing.snapshot().bySource[""]?.fresh).toBe(false);
});

test("repeated refreshes leave the settled selection stable", async () => {
  let serverActive = "w0";
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow(serverActive, true)] }),
      act: async () => {
        serverActive = "w1";
        return [terminalWindow("w1", true)];
      },
    }),
  );
  store.setSources([""]);
  await flush();
  await store.select("", "C", "w1");
  expect(activeId("", "C", store)).toBe("w1");

  for (let round = 0; round < 5; round++) {
    store.refresh();
    await flush();
  }
  expect(activeId("", "C", store)).toBe("w1");
});

test("a failed mutation is observable and a later success clears it", async () => {
  let refuse = true;
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true)] }),
      act: async () => {
        if (refuse) throw new Error("refused");
        return [terminalWindow("w0", true)];
      },
    }),
  );
  store.setSources([""]);
  await flush();

  await store.select("", "C", "w0");
  expect(store.snapshot().errors[""]?.["C"]).toBe("refused");
  // The last known list is still there.
  expect(activeId("", "C", store)).toBe("w0");

  refuse = false;
  await store.select("", "C", "w0");
  expect(store.snapshot().errors[""]).toBeUndefined();
});

test("a generation change drops queued sends without replaying them, and reports the uncertain one", async () => {
  const sent: string[] = [];
  const held = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true)] }),
      act: async (_sourceId, _generation, _changeId, action) => {
        sent.push(action.window ?? "");
        return action.window === "w0" ? held.promise : Promise.resolve([terminalWindow("w1", true)]);
      },
    }),
  );
  store.setSources(["r"]);
  store.reconfigure("r", "g1", true);
  await flush();

  const first = store.select("r", "C", "w0");
  await flush(); // the first send is in flight
  const second = store.select("r", "C", "w1"); // waiting for its turn
  store.reconfigure("r", "g2", true); // retarget while the first is in flight

  held.resolve([terminalWindow("w0", true)]);
  await Promise.all([first, second]);
  // The queued second never left, and the in-flight first was not replayed. Both report
  // honestly: the in-flight write's outcome is unknown, the queued one was never sent.
  expect(sent).toEqual(["w0"]);
  expect(store.snapshot().errors.r?.["C"]).toMatch(/outcome is unknown|nothing was sent/);
});

test("an in-flight write is reported uncertain immediately when the target is retired", async () => {
  const held = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      list: async () => ({ C: [terminalWindow("w0", true)] }),
      act: () => held.promise,
    }),
  );
  store.setSources(["r"]);
  store.reconfigure("r", "g1", true);
  await flush();
  const write = store.select("r", "C", "w0");
  await flush(); // the write is in flight and may have reached the remote
  // The outage reports it at once, even though the promise never settles.
  store.reconfigure("r", "g1", false);
  expect(store.snapshot().errors.r?.["C"]).toBe("the workspace changed while saving; the outcome is unknown");
  held.resolve([terminalWindow("w0", true)]);
  await write;
});

test("a create's answer that cannot be published says the window exists, not that nothing was sent", async () => {
  const first = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      act: async (_sourceId, _generation, _changeId, action) =>
        action.action === "select" ? first.promise : [terminalWindow("w-select", true)],
    }),
  );
  store.setSources(["r"]);
  store.reconfigure("r", "g1", true);
  await flush();

  // A write in flight holds the queue, so the create's answer is still waiting when the workspace
  // goes away. Nothing was sent for it — the dialog's request already happened — so the honest
  // message is about the list, not about a send.
  void store.select("r", "C1", "w-select");
  await flush();
  const adopted = store.adopt("r", "C1", [terminalWindow("w-select", true)]);
  store.reconfigure("r", "g1", false);
  first.reject(new Error("the remote server could not be reached"));
  await adopted;
  await flush();

  expect(store.snapshot().errors.r?.["C1"]).toBe(
    "the window was opened, but the list could not be updated: the workspace changed",
  );
});

test("a loss of reachability keeps the last known list stale and issues no read; recovery re-reads", async () => {
  let lists = 0;
  const store = makeWindowsStore(
    transport({
      list: async () => {
        lists += 1;
        return { C: [terminalWindow("w0", true)] };
      },
    }),
  );
  store.setSources(["r"]);
  // Not sendable yet: no request.
  await flush();
  expect(lists).toBe(0);

  store.reconfigure("r", "g1", true);
  await flush();
  expect(lists).toBe(1);

  store.reconfigure("r", "g1", false);
  await flush();
  expect(lists).toBe(1);
  expect(store.snapshot().bySource.r?.fresh).toBe(false);
  expect(store.snapshot().bySource.r?.byChange["C"]?.[0]?.id).toBe("w0");

  store.reconfigure("r", "g1", true);
  await flush();
  expect(lists).toBe(2);
});

test("a queued write retired by a retarget does not stamp its error on the replacement target", async () => {
  const first = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      act: async (_sourceId, _generation, _changeId, action) => {
        // The selection hangs; the `rename` queued behind it answers at once.
        if (action.action === "select") return first.promise;
        return [terminalWindow("w-focus", true)];
      },
    }),
  );
  store.setSources(["r"]);
  store.reconfigure("r", "g1", true);

  // The first write reaches the transport and hangs; the second queues behind it.
  void store.select("r", "C1", "w-select");
  await flush();
  const queued = store.rename("r", "C1", "w-focus", "the window's own name");
  await flush();

  // The same source id is now a different target: the old target's data, queues and in-flight
  // writes are retired, and the replacement starts empty.
  store.reconfigure("r", "g2", true);
  first.resolve([terminalWindow("w-select", true)]);
  await queued;
  await flush();

  // The queued write never sent, but its "nothing was sent" belongs to the retired target: it
  // must not appear under the replacement's error map.
  expect(store.snapshot().errors.r?.["C1"] ?? "").not.toContain("nothing was sent");
  // Only the retired target's in-flight write is reported, by retireSource itself.
  expect(store.snapshot().errors.r?.["C1"]).toBe(
    "the workspace changed while saving; the outcome is unknown",
  );
  // The replacement target's windows are its own: the retired target's selection did not leak in.
  expect(store.snapshot().bySource.r?.byChange["C1"]).toBeUndefined();
});

test("a queued write of the same target still reports that nothing was sent after an outage", async () => {
  const first = deferred<readonly TerminalWindow[]>();
  const store = makeWindowsStore(
    transport({
      act: async (_sourceId, _generation, _changeId, action) =>
        action.action === "select" ? first.promise : [terminalWindow("w-focus", true)],
    }),
  );
  store.setSources(["r"]);
  store.reconfigure("r", "g1", true);

  void store.select("r", "C1", "w-select");
  await flush();
  const queued = store.rename("r", "C1", "w-focus", "the window's own name");
  await flush();

  // Same target, reachability lost: the queued write is retired without ever sending.
  store.reconfigure("r", "g1", false);
  first.reject(new Error("the remote server could not be reached"));
  await queued;
  await flush();

  // The same generation still owns the message: the user learns the queued write was not sent.
  expect(store.snapshot().errors.r?.["C1"]).toBe(
    "the workspace became unavailable before saving; nothing was sent",
  );
});

/** The wait before a repeat in the tests below, and time enough for one that must not come. */
const REPEAT_MS = 10;
const pastRepeats = (): Promise<void> => Bun.sleep(4 * REPEAT_MS);

/** A store with a subscriber whose reads fail while `failing`, counted by the target they were for. */
const failingStore = (): {
  readonly store: ReturnType<typeof makeWindowsStore>;
  readonly reads: () => readonly string[];
  readonly answer: () => void;
  readonly leave: () => void;
} => {
  let failing = true;
  const reads: string[] = [];
  const store = makeWindowsStore(
    transport({
      list: async (_sourceId, generation) => {
        reads.push(generation);
        if (failing) throw new Error("the remote did not answer");
        return { C: [terminalWindow("w0", true)] };
      },
    }),
    () => REPEAT_MS,
  );
  const leave = store.subscribe(() => {});
  store.reconfigure("r", "g1", true);
  store.setSources(["r"]);
  return { store, reads: () => reads, answer: () => (failing = false), leave };
};

test("a failed read is read again until it answers, with no event asking for it", async () => {
  const { store, reads, answer } = failingStore();
  await until(async () => reads().length >= 3, true, budget(5_000), 1);
  expect(store.snapshot().bySource.r?.fresh).toBe(false);
  answer();
  await until(async () => store.snapshot().bySource.r?.fresh, true, budget(5_000), 1);
  expect(store.snapshot().bySource.r?.byChange["C"]?.[0]?.id).toBe("w0");
  const answered = reads().length;
  await pastRepeats();
  expect(reads()).toHaveLength(answered);
});

test("a read asked for while a repeat waits takes its place", async () => {
  const { store, reads, answer } = failingStore();
  await flush();
  expect(reads()).toHaveLength(1);
  answer();
  store.refresh();
  await pastRepeats();
  expect(reads()).toHaveLength(2);
});

test("a source that is removed, away or retargeted is not read again for its failed read", async () => {
  const removed = failingStore();
  await flush();
  removed.store.setSources([]);
  const away = failingStore();
  await flush();
  away.store.reconfigure("r", "g1", false);
  const retargeted = failingStore();
  await flush();
  retargeted.answer();
  retargeted.store.reconfigure("r", "g2", true);

  await pastRepeats();
  expect(removed.reads()).toEqual(["g1"]);
  expect(away.reads()).toEqual(["g1"]);
  // The new target's own read, and none for the old one's failure.
  expect(retargeted.reads()).toEqual(["g1", "g2"]);
});

test("a source that comes back while a repeat waits is read once, not again for the old failure", async () => {
  const readded = failingStore();
  await flush();
  readded.answer();
  readded.store.setSources([]);
  readded.store.setSources(["r"]);
  readded.store.reconfigure("r", "g1", true);
  const recovered = failingStore();
  await flush();
  recovered.answer();
  recovered.store.reconfigure("r", "g1", false);
  recovered.store.reconfigure("r", "g1", true);

  await pastRepeats();
  expect(readded.reads()).toEqual(["g1", "g1"]);
  expect(recovered.reads()).toEqual(["g1", "g1"]);
});

test("a store nobody looks at any more repeats nothing", async () => {
  // The repeat waits when the last subscriber leaves, or the read itself is still out.
  const waiting = failingStore();
  await flush();
  waiting.leave();
  const out = failingStore();
  out.leave();

  await pastRepeats();
  expect(waiting.reads()).toHaveLength(1);
  expect(out.reads()).toHaveLength(1);
});
