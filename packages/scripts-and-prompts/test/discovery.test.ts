import { expect, test } from "bun:test";

import {
  findIn,
  keyOf,
  mergePromptFiles,
  mergeScriptFiles,
  type RunnableFileInput,
} from "../src/discovery.ts";

const file = (
  input: Partial<RunnableFileInput> & { id: string; source: RunnableFileInput["source"] },
): RunnableFileInput => ({
  text: "---\nlabel: Run\nclass: ignored\ntarget: new\n---\nbun test\n",
  ...input,
});

test("the shadowing chain the product keeps", () => {
  // The whole chain, pinned: repository > workspace > built-in. Two repositories are not a
  // collision.
  const merged = mergeScriptFiles([
    file({ id: "test", source: "builtin" }),
    file({ id: "test", source: "workspace", origin: "personal" }),
    file({ id: "test", source: "repository", origin: "orders-api" }),
    file({ id: "test", source: "repository", origin: "billing" }),
    file({ id: "brief", source: "builtin" }),
    file({ id: "solo", source: "workspace", origin: "personal" }),
  ]);
  expect(merged.entries.map((a) => a.key)).toEqual([
    "repository:orders-api:test",
    "repository:billing:test",
    "builtin:brief",
    "workspace:solo",
  ]);
  expect(merged.entries[0]?.sourceLabel).toBe("orders-api");
});

test("a workspace's brief shadows the built-in brief whole, and its bare name finds it", () => {
  const merged = mergePromptFiles([
    file({ id: "brief", source: "builtin", text: "---\nlabel: Brief\n---\nshipped\n" }),
    file({
      id: "prompts/brief",
      source: "workspace",
      text: "---\nlabel: Mine\ntarget: agent\n---\nmy text\n",
    }),
  ]);
  // Two ids: the bare name decides, most specific source first.
  const found = findIn(merged, "brief");
  expect(found.kind === "one" && found.entry.key).toBe("workspace:prompts/brief");
  expect(found.kind === "one" && found.entry.value.body).toBe("my text");
  const pinned = findIn(merged, "builtin:brief");
  expect(pinned.kind === "one" && pinned.entry.value.body).toBe("shipped");
});

test("a malformed file is skipped with its reasons and never takes the menu down", () => {
  const merged = mergeScriptFiles([
    file({ id: "bad", source: "workspace", text: "---\ntarget: new\n---\nrm -rf\n" }),
    file({ id: "good", source: "workspace" }),
  ]);
  expect(merged.entries.map((a) => a.key)).toEqual(["workspace:good"]);
  expect(merged.skipped).toMatchObject([{ key: "workspace:bad", reasons: ["label: required, a string"] }]);
});

test("keys name the file's place", () => {
  expect(keyOf("builtin", undefined, "brief")).toBe("builtin:brief");
  expect(keyOf("workspace", "personal", "test")).toBe("workspace:test");
  expect(keyOf("repository", "orders-api", "test")).toBe("repository:orders-api:test");
});

test("a file turned off still shadows its id, and says it is off", () => {
  const merged = mergeScriptFiles([
    file({ id: "test", source: "workspace" }),
    file({
      id: "test",
      source: "repository",
      origin: "orders-api",
      text: "---\nlabel: Run\nenabled: false\n---\nbun test\n",
    }),
  ]);
  expect(merged.entries.map((a) => [a.key, a.value.enabled])).toEqual([
    ["repository:orders-api:test", false],
  ]);
});

test("a script and a prompt of one name are two files, each found among its own type", () => {
  const files = [
    file({ id: "tools/setup", source: "workspace", text: "---\nlabel: Set up\ntarget: new\n---\nls\n" }),
  ];
  const prompts = [file({ id: "tools/setup", source: "workspace", text: "---\nlabel: Set up\n---\nhi\n" })];
  const scripts = mergeScriptFiles(files);
  const sent = mergePromptFiles(prompts);
  expect(scripts.entries.map((one) => one.value.body)).toEqual(["ls\n".trimEnd()]);
  expect(sent.entries.map((one) => one.value.body)).toEqual(["hi"]);
  expect(scripts.skipped).toEqual([]);
  expect(sent.skipped).toEqual([]);
});
