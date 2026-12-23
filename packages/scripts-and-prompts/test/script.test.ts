import { expect, test } from "bun:test";
import { Result } from "effect";

import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { parseScriptFile } from "../src/script.ts";

const file = (frontmatter: string, body = "bun test"): string => `---\n${frontmatter}\n---\n${body}\n`;

const reasonsOf = (text: string): readonly string[] => {
  const parsed = parseScriptFile(text);
  if (Result.isSuccess(parsed)) throw new Error("expected the file to be refused");
  return parsed.failure.reasons;
};

test("a script file parses, with the documented defaults", () => {
  const parsed = parseScriptFile(file("label: Test\nclass: ignored"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success).toEqual({
    label: "Test",
    target: "active",
    phases: undefined,
    notify: false,
    keepOpen: false,
    onCreate: false,
    enabled: true,
    body: "bun test",
  });
});

test("a kind: line an older file had is ignored, whatever it says", () => {
  for (const kind of ["command", "prompt"]) {
    const parsed = parseScriptFile(file(`label: Test\nkind: ${kind}\ntarget: new`));
    expect(Result.isSuccess(parsed)).toBe(true);
  }
});

test("enabled: false turns a script off, and only a boolean is accepted", () => {
  const parsed = parseScriptFile(file("label: A\nenabled: false"));
  if (Result.isFailure(parsed)) throw new Error("expected the file to parse");
  expect(parsed.success.enabled).toBe(false);
  expect(reasonsOf(file("label: A\nenabled: soon"))).toEqual(["enabled: a boolean"]);
});

test("onCreate is for a script into a new window, and only a boolean is accepted", () => {
  const parsed = parseScriptFile(file("label: Set up\ntarget: new\nonCreate: true", "bun run setup"));
  if (Result.isFailure(parsed)) throw new Error("expected the file to parse");
  expect(parsed.success.onCreate).toBe(true);
  expect(reasonsOf(file("label: A\nonCreate: true"))).toEqual([
    "onCreate: applies to a script with target: new",
  ]);
  expect(reasonsOf(file("label: A\ntarget: new\nonCreate: soon"))).toEqual(["onCreate: a boolean"]);
});

test("frontmatter and body split, and a file without the pair is not a script", () => {
  expect(splitFrontmatter(file("label: A", "body"))?.body).toBe("body");
  expect(splitFrontmatter("just text")).toBeUndefined();
  expect(reasonsOf("just text")).toEqual(["missing or unparseable YAML frontmatter"]);
});

test("the fields that are required, and the ones that must be one thing", () => {
  expect(reasonsOf(file("target: new"))).toContain("label: required, a string");
  expect(reasonsOf(file("label: A\ntarget: everywhere"))).toContain("target: must be active or new");
  expect(reasonsOf(file("label: A\nphases: [Soon]"))).toContain(
    "phases: must be a list of the change's phases",
  );
  expect(reasonsOf(file("label: A\nnotify: maybe"))).toContain("notify: true, false or on-failure");
  expect(reasonsOf(file("label: A\nkeepOpen: maybe"))).toContain("keepOpen: a boolean");
});

test("contradictions are refused rather than ignored", () => {
  // A script has nowhere to paste an agent's text, and always submits.
  expect(reasonsOf(file("label: A\ntarget: agent"))).toContain(
    "target: a script cannot target an agent window",
  );
  expect(reasonsOf(file("label: A\nsubmit: true"))).toContain(
    "submit: applies to prompts; a script always submits",
  );
});

test("a script that keeps its window parses, and unknown keys ride along", () => {
  const parsed = parseScriptFile(
    file("label: Run the tests\ntarget: new\nnotify: true\ndescription: someone else's"),
  );
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.notify).toBe(true);
  // Not written, so it follows `notify`.
  expect(parsed.success.keepOpen).toBe(true);
  expect(parsed.success.body).toBe("bun test");
});

test("a script that calls you only when it fails parses, and does not keep a success's window", () => {
  const parsed = parseScriptFile(file("label: Set up\ntarget: new\nnotify: on-failure", "bun run setup"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.notify).toBe("on-failure");
  // Not written, so it follows `notify`, which is not `true`.
  expect(parsed.success.keepOpen).toBe(false);
});

test("a script into a new window can name the pool it runs in", () => {
  const parsed = parseScriptFile(file("label: Build\ntarget: new\npool: mbp/heavy"));
  expect(Result.isSuccess(parsed) && parsed.success.pool).toBe("mbp/heavy");
  expect(reasonsOf(file("label: Build\ntarget: new\npool: 3"))).toEqual([
    "pool: a machine's name, or <machine>/<pool>",
  ]);
  expect(reasonsOf(file("label: Build\npool: mbp"))).toHaveLength(1);
});

test("a script into a new window can name the backend and the container profile it runs in", () => {
  const parsed = parseScriptFile(file("label: Build\ntarget: new\nbackend: container\ncontainer: node"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.backend).toBe("container");
  expect(parsed.success.container).toBe("node");
  // Neither written, neither there: the change's word applies.
  const plain = parseScriptFile(file("label: Build\ntarget: new"));
  expect(Result.isSuccess(plain) && "backend" in plain.success).toBe(false);

  expect(reasonsOf(file("label: Build\ntarget: new\nbackend: vm"))).toEqual(["backend: host or container"]);
  expect(reasonsOf(file("label: Build\ntarget: new\ncontainer: 3"))).toEqual([
    "container: the name of a container profile",
  ]);
  expect(reasonsOf(file("label: Build\ntarget: new\nbackend: host\ncontainer: node"))).toEqual([
    "container: applies to the container backend, and backend says host",
  ]);
  // The shell you are on already runs somewhere.
  expect(reasonsOf(file("label: Build\ncontainer: node"))).toEqual([
    "pool, backend, container: apply to a script with target: new",
  ]);
});
