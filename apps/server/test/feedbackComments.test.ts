import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import {
  addComment,
  createFeedback,
  feedbackDirectory,
  readFeedback,
  removeComment,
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
