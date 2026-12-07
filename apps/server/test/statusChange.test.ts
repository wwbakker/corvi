/** The status store's news: a status that a reader would see change says `windows`, which is what
 * the orchestrator's wait and the pages wake on. A reporter's heartbeat, which only moves `at`,
 * says nothing, and neither does clearing what was already clear. */
import { expect, test } from "bun:test";

import { onAnnounce, watchState } from "../src/capabilities/bus.ts";
import { clearStatus, pruneStatuses, setStatus } from "../src/terminals/server/status.ts";

const session = `status-change-${Math.random().toString(36).slice(2, 8)}`;
const at = (offsetMs = 0): string => new Date(Date.now() + offsetMs).toISOString();

/** Count the `windows` announcements `work` makes. */
const windowsNews = (work: () => void): number => {
  let heard = 0;
  const off = onAnnounce((event) => {
    if (event === "windows") heard += 1;
  });
  try {
    work();
  } finally {
    off();
  }
  return heard;
};

test("a status says windows when its state, its block or its presence changes, and not for a heartbeat", () => {
  expect(windowsNews(() => setStatus(session, 1, { state: "working", at: at() }))).toBe(1);
  // The heartbeat: still working, a later `at`.
  expect(windowsNews(() => setStatus(session, 1, { state: "working", at: at(1_000), message: "on" }))).toBe(
    0,
  );
  expect(windowsNews(() => setStatus(session, 1, { state: "waiting", at: at(2_000) }))).toBe(1);
  expect(windowsNews(() => setStatus(session, 1, { state: "waiting", blocked: true, at: at(3_000) }))).toBe(
    1,
  );
  expect(windowsNews(() => clearStatus(session, 1))).toBe(1);
  // Clearing what is clear says nothing new.
  expect(windowsNews(() => clearStatus(session, 1))).toBe(0);
  // Another incarnation of the same session is its own status.
  expect(windowsNews(() => setStatus(session, 2, { state: "working", at: at() }))).toBe(1);
});

test("re-clearing a dead session after its tombstone was pruned is not news", () => {
  // The windows read clears a dead session's status on every look; the watcher prunes the
  // tombstone between looks. Neither half may wake anyone.
  clearStatus(session, 5);
  pruneStatuses(new Set());
  expect(windowsNews(() => clearStatus(session, 5))).toBe(0);
});

test("a heartbeat that revives a stale working status is news: it presented as none", () => {
  // Older than the TTL (a minute): the reporter died mid-turn, as far as a reader can tell.
  setStatus(session, 3, { state: "working", at: at(-120_000) });
  expect(windowsNews(() => setStatus(session, 3, { state: "working", at: at() }))).toBe(1);
});

test("an announce listener that throws is logged, and the others are still told", () => {
  let heard = 0;
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  const offs = [
    onAnnounce(() => {
      throw new Error("broken listener");
    }),
    onAnnounce(() => {
      heard += 1;
    }),
  ];
  try {
    setStatus(session, 4, { state: "working", at: at() });
  } finally {
    for (const off of offs) off();
    console.error = original;
  }
  expect(heard).toBe(1);
  expect(errors).toHaveLength(1);
  // Unsubscribed: told nothing more.
  setStatus(session, 4, { state: "waiting", at: at() });
  expect(heard).toBe(1);
});

test("listening for announcements does not start the watcher: only a page's stream does", () => {
  const before = watchState().watching;
  const off = onAnnounce(() => undefined);
  try {
    expect(watchState().watching).toBe(before);
    setStatus(session, 6, { state: "working", at: at() });
    expect(watchState().watching).toBe(before);
  } finally {
    off();
  }
  expect(before).toBe(false);
});
