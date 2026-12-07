import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createFeedback, listFeedback } from "../src/feedback/server/store.ts";
import "./helpers.ts";

/** The list is newest first by creation instant. Two entries written within one millisecond once
 * shared an instant and fell back to their ids, whose suffix is random: the order flipped about
 * half the time (tests/integration/app/feedback.test.ts failed in CI on it). */
test("entries created at the same instant list in the order they were written, newest first", async () => {
  const workspace = "order-ws";
  const now = new Date();
  const written: string[] = [];
  for (const description of ["first", "second", "third", "fourth", "fifth", "sixth"]) {
    const entry = await Effect.runPromise(
      createFeedback({ description, source: "user", metadata: { workspace, repositories: [] } }, now),
    );
    written.push(entry.id);
  }
  const listed = await Effect.runPromise(listFeedback(workspace));
  expect(listed.map((entry) => entry.description)).toEqual([
    "sixth",
    "fifth",
    "fourth",
    "third",
    "second",
    "first",
  ]);
  expect(new Set(listed.map((entry) => entry.createdAt)).size).toBe(6);
  expect(new Set(written).size).toBe(6);
});

/** The instant is the store's, not only the caller's: a `now` at or before the last entry's is
 * moved just past it, so an entry written later never lists as older. */
test("an entry written later with an earlier clock still lists as the newer one", async () => {
  const workspace = "order-clock-ws";
  const create = (description: string, now: Date): Promise<{ createdAt: string }> =>
    Effect.runPromise(
      createFeedback({ description, source: "user", metadata: { workspace, repositories: [] } }, now),
    );
  const first = await create("first", new Date());
  const second = await create("second", new Date(Date.parse(first.createdAt) - 60_000));
  expect(Date.parse(second.createdAt)).toBe(Date.parse(first.createdAt) + 1);
  const listed = await Effect.runPromise(listFeedback(workspace));
  expect(listed.map((entry) => entry.description)).toEqual(["second", "first"]);
});
