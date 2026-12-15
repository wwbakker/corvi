import { expect, test } from "bun:test";

import { keyOf, mergeActionFiles, type ActionFileInput } from "../src/discovery.ts";

const file = (
  input: Partial<ActionFileInput> & { id: string; source: ActionFileInput["source"] },
): ActionFileInput => {
  const text = input.text ?? "---\nlabel: Run\nclass: ignored\nkind: command\ntarget: new\n---\nbun test\n";
  // The kind its extension would say: the one its text names.
  return { text, kind: /kind: prompt/.test(text) ? "prompt" : "command", ...input };
};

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
  expect(keyOf("workspace", "personal", "test")).toBe("workspace:test");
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

test("the extension says the kind: a field that agrees may stay, one that disagrees is refused", () => {
  const merged = mergeActionFiles([
    file({
      id: "setup",
      source: "global",
      kind: "command",
      text: "---\nlabel: Setup\ntarget: new\n---\nbun run setup\n",
    }),
    file({
      id: "brief",
      source: "global",
      kind: "prompt",
      text: "---\nlabel: Brief\nkind: prompt\n---\nhello\n",
    }),
    file({ id: "odd", source: "global", kind: "prompt", text: "---\nlabel: Odd\nkind: command\n---\nls\n" }),
  ]);
  expect(merged.actions.map((one) => [one.id, one.action.kind])).toEqual([
    ["setup", "command"],
    ["brief", "prompt"],
  ]);
  expect(merged.skipped.map((one) => one.key)).toEqual(["global:odd"]);
  expect(merged.skipped[0]?.reasons.join("; ")).toContain("rename the file");
});

test("a script and a prompt of one name in one source: the first stands, the second is skipped", () => {
  const merged = mergeActionFiles([
    file({
      id: "tools/setup",
      source: "workspace",
      kind: "command",
      text: "---\nlabel: Setup\ntarget: new\n---\nls\n",
    }),
    file({ id: "tools/setup", source: "workspace", kind: "prompt", text: "---\nlabel: Setup\n---\nhi\n" }),
  ]);
  expect(merged.actions.map((one) => one.key)).toEqual(["workspace:tools/setup"]);
  expect(merged.skipped).toEqual([
    {
      key: "workspace:tools/setup",
      kind: "prompt",
      reasons: ["a script and a prompt are both named tools/setup here: rename one"],
    },
  ]);
});
