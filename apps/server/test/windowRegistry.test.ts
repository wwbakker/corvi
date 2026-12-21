import { describe, expect, test } from "bun:test";
import { LOCAL_WORKER, WorkerId } from "@corvi/contracts/runners";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import {
  mergeRecords,
  parseRecords,
  withSuccessorActive,
  type LiveWindow,
  type PaneAgentSession,
  type WindowRecord,
} from "../src/terminals/server/registry.ts";
import { withNewOutput, type PaneOutput } from "../src/terminals/server/output-marks.ts";

/**
 * The registry's pure half: how persisted records and the live backings become one ordered list.
 * The I/O around it (`rebuild`/`save`) is exercised by the server tests; the rules that decide
 * whether a restart loses or duplicates a window live here.
 */
const record = (over: Partial<WindowRecord> & { id: string }): WindowRecord => ({
  worker: LOCAL_WORKER,
  backend: "host",
  panes: [over.id],
  activePane: over.id,
  active: false,
  activity: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const host = (id: string): LiveWindow => ({ id, worker: LOCAL_WORKER, panes: [id] });

/** Every worker answered: a record with no live window is gone. */
const connected = (): boolean => true;

describe("window registry merge", () => {
  test("keeps order, labels and the active flag while the backings live", () => {
    const previous = [record({ id: "a", label: "One", active: true }), record({ id: "b", label: "Two" })];
    const merged = mergeRecords(previous, [host("a"), host("b")], connected);
    expect(merged.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(merged.map((entry) => entry.label)).toEqual(["One", "Two"]);
    expect(merged.map((entry) => entry.active)).toEqual([true, false]);
    expect(merged.map((entry) => entry.createdAt)).toEqual(previous.map((entry) => entry.createdAt));
  });

  test("drops records whose backing is gone and appends backings that are new", () => {
    const previous = [record({ id: "gone", label: "Gone" }), record({ id: "kept", label: "Kept" })];
    const merged = mergeRecords(previous, [host("kept"), host("new")], connected);
    expect(merged.map((entry) => entry.id)).toEqual(["kept", "new"]);
    expect(merged.find((entry) => entry.id === "kept")?.label).toBe("Kept");
    // The first surviving window is active when none was persisted as active.
    expect(merged.find((entry) => entry.id === "kept")?.active).toBe(true);
    expect(merged.find((entry) => entry.id === "new")?.active).toBe(false);
  });

  test("a rebuild with the same live set is idempotent: no loss and no duplication", () => {
    const first = mergeRecords(
      [record({ id: "a", label: "One", active: true }), record({ id: "b", label: "Two" })],
      [host("a"), host("c"), host("b")],
      connected,
    );
    const second = mergeRecords(first, [host("a"), host("c"), host("b")], connected);
    expect(second).toEqual(first);
    expect(second).toHaveLength(3);
  });

  test("exactly one window is active when any is live", () => {
    const merged = mergeRecords([], [host("a"), host("b")], connected);
    expect(merged.filter((entry) => entry.active)).toHaveLength(1);
    expect(merged[0]?.active).toBe(true);
    // A persisted active flag survives a rebuild.
    const again = mergeRecords([record({ id: "b", active: true })], [host("a"), host("b")], connected);
    expect(again.find((entry) => entry.id === "b")?.active).toBe(true);
    expect(again.find((entry) => entry.id === "a")?.active).toBe(false);
  });

  test("the active window's neighbour takes over when it goes: the one after it, else before it", () => {
    const row = [record({ id: "a" }), record({ id: "b", active: true }), record({ id: "c" })];
    const activeOf = (records: readonly WindowRecord[]): string[] =>
      records.filter((entry) => entry.active).map((entry) => entry.id);
    // Its shell exited: the window to its right is current, not the row's first.
    expect(activeOf(mergeRecords(row, [host("a"), host("c")], connected))).toEqual(["c"]);
    // The last of the row went: the one to its left.
    const last = [record({ id: "a" }), record({ id: "b" }), record({ id: "c", active: true })];
    expect(activeOf(mergeRecords(last, [host("a"), host("b")], connected))).toEqual(["b"]);
    // Its right neighbour went with it: the next survivor to the right still comes first.
    const wider = [...row, record({ id: "d" })];
    expect(activeOf(mergeRecords(wider, [host("a"), host("d")], connected))).toEqual(["d"]);
    // A background window appended in the same rebuild is not a neighbour.
    expect(activeOf(mergeRecords(last, [host("a"), host("new")], connected))).toEqual(["a"]);
    // Nothing of the row survives: the first window is.
    expect(activeOf(mergeRecords(row, [host("new"), host("other")], connected))).toEqual(["new"]);
  });

  test("a close that drops the active window hands the flag to its neighbour; any other close keeps it", () => {
    const row = [record({ id: "a" }), record({ id: "b", active: true }), record({ id: "c" })];
    const closing = (id: string): WindowRecord[] =>
      withSuccessorActive(
        row,
        row.filter((entry) => entry.id !== id),
      );
    expect(closing("b").map((entry) => entry.active)).toEqual([false, true]);
    expect(closing("a").map((entry) => [entry.id, entry.active])).toEqual([
      ["b", true],
      ["c", false],
    ]);
    expect(withSuccessorActive(row, [])).toEqual([]);
  });

  test("keeps a user-given title across a rebuild and a live relabel", () => {
    const previous = [record({ id: "a", label: "Action", title: "Build logs" })];
    // The live backing speaks again (a relabelled script run); the name you gave is untouched.
    const rebuilt = mergeRecords(
      previous,
      [{ id: "a", worker: LOCAL_WORKER, panes: ["a"], label: "Action (retry)", command: "gradle build" }],
      connected,
    );
    expect(rebuilt[0]?.title).toBe("Build logs");
    expect(rebuilt[0]?.label).toBe("Action (retry)");
    // A plain rebuild keeps it too: the registry, not the shell, remembers it.
    expect(mergeRecords(rebuilt, [host("a")], connected)[0]?.title).toBe("Build logs");
  });

  test("an agent session stays with its pane across a rebuild, and goes with it", () => {
    const open = (pane: string): PaneAgentSession => ({
      pane,
      incarnation: 1,
      harness: "pi",
      sessionId: `s-${pane}`,
    });
    const previous = [record({ id: "a", panes: ["p1", "p2"], agentSessions: [open("p1"), open("p2")] })];
    const both = mergeRecords(previous, [{ id: "a", worker: LOCAL_WORKER, panes: ["p1", "p2"] }], connected);
    expect(both[0]?.agentSessions).toEqual([open("p1"), open("p2")]);
    const one = mergeRecords(both, [{ id: "a", worker: LOCAL_WORKER, panes: ["p2"] }], connected);
    expect(one[0]?.agentSessions).toEqual([open("p2")]);
    expect(
      mergeRecords([record({ id: "a", agentSessions: [open("gone")] })], [host("a")], connected)[0],
    ).not.toHaveProperty("agentSessions");
  });

  test("an empty live set empties the registry", () => {
    expect(mergeRecords([record({ id: "a", active: true })], [], connected)).toEqual([]);
  });

  test("adopts a live pane the record does not list, so a crash mid-split is not orphaned", () => {
    const previous = [record({ id: "a", panes: ["p1", "p2"], activePane: "p2", active: true })];
    // p3 is live but unlisted: a split that saved its session but not its record. It is adopted
    // into the window whose metadata named it, rather than becoming an invisible shell.
    const merged = mergeRecords(
      previous,
      [{ id: "a", worker: LOCAL_WORKER, panes: ["p1", "p2", "p3"] }],
      connected,
    );
    expect(merged[0]?.panes).toEqual(["p1", "p2", "p3"]);
    expect(merged[0]?.activePane).toBe("p2");
    // A pane whose session is gone is dropped; the first remaining pane is focused when the active
    // one is gone.
    const after = mergeRecords(merged, [{ id: "a", worker: LOCAL_WORKER, panes: ["p1", "p3"] }], connected);
    expect(after[0]?.panes).toEqual(["p1", "p3"]);
    expect(after[0]?.activePane).toBe("p1");
  });
});

describe("windows of a worker that is not connected", () => {
  const remote = WorkerId.make("mac-studio");
  const onlyLocal = (worker: WorkerId): boolean => worker === LOCAL_WORKER;

  test("are kept as they are: what they hold is unknown, not gone", () => {
    const away = record({ id: "away", worker: remote, backend: "container", label: "Agent", active: true });
    const merged = mergeRecords(
      [away, record({ id: "here" }), record({ id: "ended" })],
      [host("here")],
      onlyLocal,
    );
    // The local window that is not listed ended; the remote one could not be asked.
    expect(merged).toEqual([away, record({ id: "here" })]);
  });

  test("are dropped once their worker answers without them", () => {
    const away = record({ id: "away", worker: remote });
    expect(
      mergeRecords([away, record({ id: "here" })], [host("here")], connected).map((entry) => entry.id),
    ).toEqual(["here"]);
  });

  test("a window found with no record takes its sessions' worker, and the backend they name", () => {
    const merged = mergeRecords(
      [],
      [
        { id: "plain", worker: remote, panes: ["plain"] },
        { id: "boxed", worker: remote, backend: "container", panes: ["boxed"] },
      ],
      connected,
    );
    expect(merged.map((entry) => [entry.id, entry.worker, entry.backend])).toEqual([
      ["plain", remote, "host"],
      ["boxed", remote, "container"],
    ]);
  });
});

describe("registry records", () => {
  test("a malformed record is dropped, not guessed at", () => {
    // No id, no panes, an empty panes list, null and a primitive: each is dropped rather than
    // guessed at.
    expect(
      parseRecords([{ label: "no id" }, { id: "no panes" }, { id: "empty", panes: [] }, null, 3]),
    ).toEqual([]);
    expect(parseRecords("not an array")).toEqual([]);
  });

  test("a record from before workers is the local worker's, on the host", () => {
    const [before] = parseRecords([{ id: "a", kind: "host", panes: ["a"] }]);
    expect(before?.worker).toBe(LOCAL_WORKER);
    expect(before?.backend).toBe("host");
    expect(before).not.toHaveProperty("kind");
    const [placed] = parseRecords([{ id: "b", worker: "mac-studio", backend: "container", panes: ["b"] }]);
    expect(placed?.worker).toBe(WorkerId.make("mac-studio"));
    expect(placed?.backend).toBe("container");
    // A backend this server does not know is not carried along.
    expect(parseRecords([{ id: "c", backend: "vm", panes: ["c"] }])[0]?.backend).toBe("host");
  });

  test("agent sessions are read back; a malformed one is dropped", () => {
    const open = { pane: "a", incarnation: 2, harness: "claude", sessionId: "c-1" };
    const parse = (agentSessions: unknown): WindowRecord | undefined =>
      parseRecords([{ id: "a", panes: ["a"], agentSessions }])[0];
    expect(
      parse([open, { ...open, harness: "vim" }, { ...open, sessionId: 3 }, null])?.agentSessions,
    ).toEqual([{ pane: "a", incarnation: 2, harness: "claude", sessionId: "c-1" }]);
    expect(parse("no list")).not.toHaveProperty("agentSessions");
  });

  test("keeps a title the way the writer stores it — trimmed and capped — and drops a blank one", () => {
    const parse = (title: unknown): string | undefined =>
      parseRecords([{ id: "a", panes: ["a"], title }])[0]?.title;
    expect(parse("  Build logs  ")).toBe("Build logs");
    // A hand-edited file cannot smuggle in a name the field does not offer.
    expect(parse("x".repeat(WINDOW_TITLE_MAX + 10))).toBe("x".repeat(WINDOW_TITLE_MAX));
    expect(parse("   ")).toBeUndefined();
    expect(parse(7)).toBeUndefined();
    expect(parse(undefined)).toBeUndefined();
  });
});

describe("new output in a background window", () => {
  const output = (lastSeq: number, over: Partial<PaneOutput> = {}): PaneOutput => ({
    incarnation: 1,
    lastSeq,
    agent: false,
    ...over,
  });
  const front = record({ id: "front", active: true });
  const back = record({ id: "back" });
  const activity = (records: readonly WindowRecord[]): Record<string, boolean> =>
    Object.fromEntries(records.map((entry) => [entry.id, entry.activity]));

  test("what was there at first sight is not new; what comes after is, until the window is active", () => {
    const first = withNewOutput(
      [front, back],
      new Map([
        ["front", output(10)],
        ["back", output(10)],
      ]),
      new Map(),
    );
    expect(activity(first.records)).toEqual({ front: false, back: false });
    const printed = new Map([
      ["front", output(90)],
      ["back", output(11)],
    ]);
    const second = withNewOutput(first.records, printed, first.marks);
    expect(activity(second.records)).toEqual({ front: false, back: true });
    // Lit until looked at, with nothing more printed.
    const third = withNewOutput(second.records, printed, second.marks);
    expect(activity(third.records)).toEqual({ front: false, back: true });
    // Selected: cleared, and what it prints while it is in front is seen.
    const selected = third.records.map((entry) => ({ ...entry, active: entry.id === "back" }));
    const fourth = withNewOutput(selected, new Map([["back", output(50)]]), third.marks);
    expect(activity(fourth.records)).toEqual({ front: false, back: false });
    // Left again: counting starts from there.
    const left = fourth.records.map((entry) => ({ ...entry, active: entry.id === "front" }));
    const fifth = withNewOutput(left, new Map([["back", output(60)]]), fourth.marks);
    expect(activity(fifth.records)).toEqual({ front: false, back: false });
  });

  test("an agent's output lights nothing, then or once it has ended", () => {
    const agent = withNewOutput([back], new Map([["back", output(10, { agent: true })]]), new Map());
    const repainted = withNewOutput([back], new Map([["back", output(99, { agent: true })]]), agent.marks);
    expect(activity(repainted.records)).toEqual({ back: false });
    const shell = withNewOutput([back], new Map([["back", output(99)]]), repainted.marks);
    expect(activity(shell.records)).toEqual({ back: false });
  });

  test("any pane counts, and a pane started again counts from its own start", () => {
    const split = record({ id: "back", panes: ["back", "p-2"] });
    const before = new Map([
      ["back", output(10)],
      ["p-2", output(10)],
    ]);
    const { marks } = withNewOutput([split], before, new Map());
    const second = new Map([...before, ["p-2", output(12)] as const]);
    expect(activity(withNewOutput([split], second, marks).records)).toEqual({ back: true });
    const again = new Map([...before, ["p-2", output(40, { incarnation: 2 })] as const]);
    expect(activity(withNewOutput([split], again, marks).records)).toEqual({ back: false });
  });
});
