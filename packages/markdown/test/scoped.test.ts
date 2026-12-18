import { expect, test } from "bun:test";

import {
  describeReferenceProblem,
  keyOf,
  mergeScopedFiles,
  parseReference,
  resolveReference,
  rewriteReference,
  type ScopedDiscovery,
  type ScopedFileInput,
} from "../src/scoped.ts";

const file = (id: string, source: ScopedFileInput["source"], origin?: string): ScopedFileInput =>
  ({
    id,
    source,
    origin,
    text: "",
  }) as ScopedFileInput;

const merged = (files: ScopedFileInput[]): ScopedDiscovery<string> =>
  mergeScopedFiles(files, (one) => ({ value: `${one.source}:${one.id}` }));

test("keys name the file's place", () => {
  expect(keyOf("repository", "orders-api", "test")).toBe("repository:orders-api:test");
  expect(keyOf("workspace", "personal", "review/test")).toBe("workspace:review/test");
  expect(keyOf("builtin", undefined, "brief")).toBe("builtin:brief");
});

test("the most specific scope wins, except that repositories all stay", () => {
  const one = merged([
    file("brief", "builtin"),
    file("brief", "workspace", "personal"),
    file("review", "builtin"),
    file("review", "workspace", "personal"),
    file("review", "repository", "api"),
    file("review", "repository", "web"),
  ]);
  expect(one.entries.map((entry) => entry.key)).toEqual([
    "workspace:brief",
    "repository:api:review",
    "repository:web:review",
  ]);
});

test("a file that does not parse is skipped with its reasons", () => {
  const result = mergeScopedFiles([file("bad", "workspace")], () => ({ reasons: ["label: required"] }));
  expect(result.entries).toEqual([]);
  expect(result.skipped).toEqual([
    { key: "workspace:bad", file: file("bad", "workspace"), reasons: ["label: required"] },
  ]);
});

const entries = (files: ScopedFileInput[]): ScopedDiscovery<string>["parsed"] => merged(files).parsed;
const keysOf = (
  match: ReturnType<typeof resolveReference<ReturnType<typeof entries>[number]>>,
): string[] | string =>
  match.kind === "one"
    ? match.entry.key
    : match.kind === "ambiguous"
      ? match.entries.map((e) => e.key)
      : "none";

test("a reference takes three forms: prefix, path and bare name", () => {
  expect(parseReference("workspace:agents/reviewer")).toEqual({
    source: "workspace",
    rest: "agents/reviewer",
    form: "prefixed",
  });
  expect(parseReference("repository:api:reviewer")).toEqual({
    source: "repository",
    repository: "api",
    rest: "reviewer",
    form: "prefixed",
  });
  expect(parseReference("agents/reviewer")).toEqual({ rest: "agents/reviewer", form: "path" });
  expect(parseReference("reviewer")).toEqual({ rest: "reviewer", form: "name" });
  // An older workspace key named its workspace too.
  expect(parseReference("workspace:personal:reviewer")).toEqual({
    source: "workspace",
    rest: "reviewer",
    form: "prefixed",
  });
});

test("a file in a user-made folder resolves by bare name, path and prefixed path", () => {
  const all = entries([file("agents/review/reviewer", "workspace", "personal"), file("brief", "builtin")]);
  expect(keysOf(resolveReference(all, "reviewer"))).toBe("workspace:agents/review/reviewer");
  expect(keysOf(resolveReference(all, "agents/review/reviewer"))).toBe("workspace:agents/review/reviewer");
  expect(keysOf(resolveReference(all, "workspace:agents/review/reviewer"))).toBe(
    "workspace:agents/review/reviewer",
  );
  expect(keysOf(resolveReference(all, "workspace:reviewer"))).toBe("workspace:agents/review/reviewer");
  expect(keysOf(resolveReference(all, "review/reviewer"))).toBe("none");
});

test("two files of one name in one source are ambiguous by bare name, and each is reachable by path", () => {
  const all = entries([
    file("a/reviewer", "workspace"),
    file("b/reviewer", "workspace"),
    file("reviewer", "builtin"),
  ]);
  const match = resolveReference(all, "reviewer");
  expect(keysOf(match)).toEqual(["workspace:a/reviewer", "workspace:b/reviewer"]);
  expect(describeReferenceProblem("subagent profile", "reviewer", match)).toContain("workspace:a/reviewer");
  expect(keysOf(resolveReference(all, "a/reviewer"))).toBe("workspace:a/reviewer");
  expect(keysOf(resolveReference(all, "builtin:reviewer"))).toBe("builtin:reviewer");
});

test("the first source with a match wins, and a prefix pins the source past it", () => {
  const all = entries([file("x", "builtin"), file("x", "workspace")]);
  expect(keysOf(resolveReference(all, "x"))).toBe("workspace:x");
  expect(keysOf(resolveReference(all, "builtin:x"))).toBe("builtin:x");
  expect(keysOf(resolveReference(all, "workspace:x"))).toBe("workspace:x");
});

test("a checkout's own file reads its own checkout, not another's", () => {
  const all = entries([file("x", "repository", "api"), file("x", "repository", "web")]);
  expect(keysOf(resolveReference(all, "x"))).toEqual(["repository:api:x", "repository:web:x"]);
  expect(keysOf(resolveReference(all, "x", { source: "repository", origin: "web" }))).toBe(
    "repository:web:x",
  );
  expect(keysOf(resolveReference(all, "repository:api:x"))).toBe("repository:api:x");
});

test("a rewritten reference keeps its form", () => {
  const target: ScopedFileInput = { id: "a/x", source: "workspace" };
  expect(rewriteReference("workspace:a/x", "b/y", target, () => true)).toBe("workspace:b/y");
  expect(rewriteReference("a/x", "b/y", target, () => true)).toBe("b/y");
  expect(rewriteReference("x", "b/y", target, () => true)).toBe("y");
  expect(rewriteReference("x", "b/y", target, (reference) => reference === "b/y")).toBe("b/y");
  expect(rewriteReference("x", "y", target, () => false)).toBe("workspace:y");
  // A path moved to the top is a name, kept only while that names the file alone.
  expect(rewriteReference("a/x", "y", target, () => true)).toBe("y");
  expect(rewriteReference("a/x", "y", target, () => false)).toBe("workspace:y");
  // A path a more specific source also has would name that file: the key is written instead.
  expect(rewriteReference("a/x", "b/y", target, () => false)).toBe("workspace:b/y");
  expect(rewriteReference("x", "b/y", target, () => false)).toBe("workspace:b/y");
});

test("a key names the file at its path, beside a same-named one in a folder; a bare name does not", () => {
  const all = entries([file("reviewer", "workspace"), file("team/reviewer", "workspace")]);
  expect(keysOf(resolveReference(all, "workspace:reviewer"))).toBe("workspace:reviewer");
  expect(keysOf(resolveReference(all, "workspace:team/reviewer"))).toBe("workspace:team/reviewer");
  expect(keysOf(resolveReference(all, "reviewer"))).toEqual([
    "workspace:reviewer",
    "workspace:team/reviewer",
  ]);
  // A key with no file at its path reads as a name in its source.
  const steps = entries([file("team/plan", "workspace")]);
  expect(keysOf(resolveReference(steps, "workspace:plan"))).toBe("workspace:team/plan");
});

test("a builtin key names the shipped file, and nothing in another source", () => {
  const all = entries([file("feature", "builtin"), file("custom", "workspace")]);
  expect(keysOf(resolveReference(all, "builtin:feature"))).toBe("builtin:feature");
  expect(resolveReference(all, "builtin:custom").kind).toBe("none");
});

test("a Global key, retired with Global, names nothing", () => {
  const all = entries([file("plan", "workspace"), file("plan", "builtin")]);
  expect(resolveReference(all, "global:plan").kind).toBe("none");
  expect(resolveReference(all, "global:workflow-steps/plan").kind).toBe("none");
});

test("an older workspace key with its workspace id still resolves", () => {
  const all = entries([file("review/reviewer", "workspace")]);
  expect(keysOf(resolveReference(all, "workspace:personal:review/reviewer"))).toBe(
    "workspace:review/reviewer",
  );
  expect(keysOf(resolveReference(all, "workspace:personal:reviewer"))).toBe("workspace:review/reviewer");
});
