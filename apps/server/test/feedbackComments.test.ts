import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import {
  addComment,
  createFeedback,
  feedbackDirectory,
  mergeFeedback,
  readFeedback,
  removeComment,
  updateFeedback,
} from "../src/feedback/server/store.ts";
import "./helpers.ts";

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);
const failureOf = <A, E>(effect: Effect.Effect<A, E>): Promise<E | A> =>
  Effect.runPromise(Effect.flip(effect) as Effect.Effect<E | A>);

/** An entry written before comments existed has no such field: it still reads, and takes its
 * first comment like any other. */
test("an entry file without comments reads, and takes a comment", async () => {
  const workspace = "comments-legacy-ws";
  const directory = await run(feedbackDirectory(workspace));
  await mkdir(directory, { recursive: true });
  const id = "20250101-120000-wxyz";
  await writeFile(
    join(directory, `${id}.json`),
    JSON.stringify({
      id,
      kind: "idea",
      status: "open",
      source: "user",
      description: "Before comments",
      tags: [],
      images: [],
      metadata: { workspace, repositories: [] },
      createdAt: "2025-01-01T12:00:00.000Z",
      updatedAt: "2025-01-01T12:00:00.000Z",
    }),
  );
  const legacy = await run(readFeedback(workspace, id));
  expect(legacy.comments).toBeUndefined();

  const commented = await run(addComment(workspace, id, { text: "First", source: "user" }));
  expect(commented.comments!.map((comment) => comment.text)).toEqual(["First"]);
});

test("comments are added in order, refused without text, and removed by id", async () => {
  const workspace = "comments-ws";
  const entry = await run(
    createFeedback({
      description: "Talk about me",
      source: "user",
      metadata: { workspace, repositories: [] },
    }),
  );
  expect(entry.comments).toEqual([]);

  expect(await failureOf(addComment(workspace, entry.id, { text: " \n ", source: "user" }))).toMatchObject({
    _tag: "BadRequestError",
  });

  await run(
    addComment(workspace, entry.id, { text: " One ", source: "user" }, new Date("2026-12-01T10:00:00Z")),
  );
  const two = await run(
    addComment(
      workspace,
      entry.id,
      { text: "Two", source: "agent", agent: "pi" },
      new Date("2026-12-01T10:01:00Z"),
    ),
  );
  expect(two.comments!.map((comment) => [comment.source, comment.agent, comment.text])).toEqual([
    ["user", undefined, "One"],
    ["agent", "pi", "Two"],
  ]);

  const removed = await run(removeComment(workspace, entry.id, two.comments![0]!.id));
  expect(removed.comments!.map((comment) => comment.text)).toEqual(["Two"]);
  expect(await failureOf(removeComment(workspace, entry.id, "no-such-comment"))).toMatchObject({
    _tag: "NotFoundError",
  });
});

test("a note is kept as a comment naming the status it came with, and is refused without one", async () => {
  const workspace = "notes-ws";
  const draft = { source: "user", metadata: { workspace, repositories: [] } } as const;
  const entry = await run(createFeedback({ ...draft, description: "Already fixed" }));
  const note = { text: " Fixed in #160 ", source: "agent", agent: "claude" } as const;

  const dismissed = await run(updateFeedback(workspace, entry.id, { status: "dismissed", note }));
  expect(dismissed.status).toBe("dismissed");
  expect(dismissed.comments).toEqual([
    {
      id: expect.any(String),
      source: "agent",
      agent: "claude",
      text: "Fixed in #160",
      status: "dismissed",
      createdAt: dismissed.updatedAt,
    },
  ]);
  expect(await run(readFeedback(workspace, entry.id))).toEqual(dismissed);

  // Refused whole: neither the status nor the other edits are written.
  for (const patch of [
    { tags: ["x"], note },
    { status: "open", tags: ["x"], note: { ...note, text: " \n " } },
  ] as const) {
    expect(await failureOf(updateFeedback(workspace, entry.id, patch))).toMatchObject({
      _tag: "BadRequestError",
    });
  }
  expect(await run(readFeedback(workspace, entry.id))).toEqual(dismissed);

  // A status change without a note adds no comment.
  const reopened = await run(updateFeedback(workspace, entry.id, { status: "open" }));
  expect(reopened.comments).toEqual(dismissed.comments!);

  // Merged into another entry, the text goes along; the status was this entry's own.
  const target = await run(createFeedback({ ...draft, description: "Keeps" }));
  const merged = await run(mergeFeedback(workspace, target.id, [entry.id]));
  expect(merged.entry.comments!.map((comment) => [comment.text, comment.status])).toEqual([
    ["Fixed in #160", undefined],
  ]);
  expect((await run(readFeedback(workspace, entry.id))).comments).toEqual(dismissed.comments!);
});
