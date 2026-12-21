import { expect, test } from "bun:test";

import { isAttentionEdge, wantsYou } from "../src/terminals/server/attention.ts";

/** The server notifies on the edge into wanting you. A finished turn that turns into a question
 * without working in between is news too; anything else that stays wanting you is not. */
test("the edge into wanting you notifies, and so does done turning into a question", () => {
  expect(wantsYou({ attention: false, attentionReason: "input" })).toBe("no");
  expect(wantsYou({ attention: true })).toBe("waiting");
  expect(wantsYou({ attention: true, attentionReason: "done" })).toBe("done");

  expect(isAttentionEdge("no", "done")).toBe(true);
  expect(isAttentionEdge("no", "input")).toBe(true);
  expect(isAttentionEdge("no", "waiting")).toBe(true);
  expect(isAttentionEdge("done", "input")).toBe(true);
  expect(isAttentionEdge("waiting", "input")).toBe(true);

  expect(isAttentionEdge("input", "input")).toBe(false);
  expect(isAttentionEdge("input", "done")).toBe(false);
  expect(isAttentionEdge("done", "done")).toBe(false);
  expect(isAttentionEdge("done", "no")).toBe(false);
  // A window seen for the first time says nothing: the watcher only seeds its picture.
  expect(isAttentionEdge(undefined, "input")).toBe(false);
});
