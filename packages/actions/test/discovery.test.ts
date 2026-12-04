import { expect, test } from "bun:test";

import { keyOf, mergeActionFiles, type ActionFileInput } from "../src/discovery.ts";

const file = (
  input: Partial<ActionFileInput> & { id: string; source: ActionFileInput["source"] },
): ActionFileInput => ({
  text: "---\nlabel: Run\nclass: ignored\nkind: command\ntarget: new\n---\nbun test\n",
  ...input,
});

test("the shadowing chain the product keeps", () => {
  // The whole chain, pinned: repository > workspace > global > built-in. Two repositories are not
  // a collision.
  const merged = mergeActionFiles([
    file({ id: "test", source: "builtin" }),
    file({ id: "test", source: "global" }),
    file({ id: "test", source: "workspace", origin: "personal" }),
    file({ id: "test", source: "repository", origin: "orders-api" }),
    file({ id: "test", source: "repository", origin: "billing" }),
    file({ id: "brief", source: "builtin" }),
    file({ id: "solo", source: "global" }),
  ]);
  expect(merged.actions.map((a) => a.key)).toEqual([
    "repository:orders-api:test",
    "repository:billing:test",
    "builtin:brief",
    "global:solo",
  ]);
  expect(merged.actions[0]?.sourceLabel).toBe("orders-api");
});

test("a global brief.md shadows the built-in brief whole", () => {
  const merged = mergeActionFiles([
    file({ id: "brief", source: "builtin" }),
    file({
      id: "brief",
      source: "global",
      text: "---\nlabel: Mine\nkind: prompt\ntarget: agent\n---\nmy text\n",
    }),
  ]);
  expect(merged.actions.map((a) => a.key)).toEqual(["global:brief"]);
  expect(merged.actions[0]?.action.body).toBe("my text");
});

test("a malformed file is skipped with its reasons and never takes the menu down", () => {
  const merged = mergeActionFiles([
    file({ id: "bad", source: "global", text: "---\nkind: command\n---\nrm -rf\n" }),
    file({ id: "good", source: "global" }),
  ]);
  expect(merged.actions.map((a) => a.key)).toEqual(["global:good"]);
  expect(merged.skipped).toEqual([{ key: "global:bad", reasons: ["label: required, a string"] }]);
});

test("keys name the file's place", () => {
  expect(keyOf("builtin", undefined, "brief")).toBe("builtin:brief");
  expect(keyOf("global", undefined, "test")).toBe("global:test");
  expect(keyOf("workspace", "personal", "test")).toBe("workspace:personal:test");
  expect(keyOf("repository", "orders-api", "test")).toBe("repository:orders-api:test");
});

test("a file turned off still shadows its id, and says it is off", () => {
  const merged = mergeActionFiles([
    file({ id: "test", source: "global" }),
    file({
      id: "test",
      source: "repository",
      origin: "orders-api",
      text: "---\nlabel: Run\nkind: command\nenabled: false\n---\nbun test\n",
    }),
  ]);
  expect(merged.actions.map((a) => [a.key, a.action.enabled])).toEqual([
    ["repository:orders-api:test", false],
  ]);
});
