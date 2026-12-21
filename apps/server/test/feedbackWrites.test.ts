import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  addComment,
  addUploadedImage,
  createFeedback,
  mergeFeedback,
  readFeedback,
  updateFeedback,
} from "../src/feedback/server/store.ts";
import "./helpers.ts";

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

test("writes to one entry at the same moment all stay", async () => {
  const workspace = "writes-ws";
  const draft = { source: "user", metadata: { workspace, repositories: [] } } as const;
  const entry = await run(createFeedback({ ...draft, description: "Busy" }));
  const other = await run(createFeedback({ ...draft, description: "The same thing", tags: ["merged"] }));
  const texts = Array.from({ length: 10 }, (_, index) => `Comment ${index}`);

  await Promise.all([
    ...texts.map((text) => run(addComment(workspace, entry.id, { text, source: "agent" }))),
    run(updateFeedback(workspace, entry.id, { description: "Busy, edited" })),
    run(updateFeedback(workspace, entry.id, { metadata: { machine: "laptop" } })),
    run(addUploadedImage(workspace, entry.id, "shot.png", new Response("image").body)),
    run(mergeFeedback(workspace, entry.id, [other.id])),
  ]);

  const after = await run(readFeedback(workspace, entry.id));
  expect(after.comments!.map((comment) => comment.text).sort()).toEqual(texts);
  expect(after).toMatchObject({
    description: "Busy, edited",
    tags: ["merged"],
    images: ["shot.png"],
    metadata: { machine: "laptop" },
  });
});
