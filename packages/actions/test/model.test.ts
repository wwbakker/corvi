import { expect, test } from "bun:test";
import { Result } from "effect";

import { parseActionFile, splitFrontmatter } from "../src/model.ts";

const promptFile = (frontmatter: string, body = "Do the thing."): string =>
  `---\n${frontmatter}\n---\n${body}\n`;

const reasonsOf = (text: string): readonly string[] => {
  const parsed = parseActionFile(text);
  if (Result.isSuccess(parsed)) throw new Error("expected the file to be refused");
  return parsed.failure.reasons;
};

test("a prompt file parses, with the documented defaults", () => {
  const parsed = parseActionFile(promptFile("label: Review\nclass: ignored\nkind: prompt"));
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success).toEqual({
    label: "Review",
    kind: "prompt",
    target: "active",
    start: undefined,
    submit: false,
    phases: undefined,
    notify: false,
    keepOpen: false,
    onCreate: false,
    enabled: true,
    body: "Do the thing.",
  });
});

test("enabled: false turns an action off, and only a boolean is accepted", () => {
  const parsed = parseActionFile(promptFile("label: A\nkind: prompt\nenabled: false"));
  if (Result.isFailure(parsed)) throw new Error("expected the file to parse");
  expect(parsed.success.enabled).toBe(false);
  expect(reasonsOf(promptFile("label: A\nkind: prompt\nenabled: soon"))).toEqual(["enabled: a boolean"]);
});

test("onCreate is for a command into a new window, and only a boolean is accepted", () => {
  const parsed = parseActionFile(
    promptFile("label: Set up\nkind: command\ntarget: new\nonCreate: true", "bun run setup"),
  );
  if (Result.isFailure(parsed)) throw new Error("expected the file to parse");
  expect(parsed.success.onCreate).toBe(true);
  for (const frontmatter of [
    "label: A\nkind: command\nonCreate: true",
    "label: A\nkind: prompt\ntarget: new\nstart: pi\nonCreate: true",
    "label: A\nkind: prompt\ntarget: agent\nonCreate: true",
  ]) {
    expect(reasonsOf(promptFile(frontmatter))).toEqual(["onCreate: applies to a command with target: new"]);
  }
  expect(reasonsOf(promptFile("label: A\nkind: command\ntarget: new\nonCreate: soon"))).toEqual([
    "onCreate: a boolean",
  ]);
});

test("a prompt for an agent starts nothing unless it says so, and phases are kept", () => {
  const parsed = parseActionFile(promptFile("label: Brief\nkind: prompt\ntarget: agent\nphases: [Ideation]"));
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success.start).toBeUndefined();
  expect(parsed.success.phases).toEqual(["Ideation"]);
  const started = parseActionFile(promptFile("label: Brief\nkind: prompt\ntarget: agent\nstart: claude"));
  expect(Result.isSuccess(started) && started.success.start).toBe("claude");
});

test("frontmatter and body split, and a file without the pair is not an action", () => {
  expect(splitFrontmatter(promptFile("label: A\nkind: prompt", "body"))?.body).toBe("body");
  expect(splitFrontmatter("just text")).toBeUndefined();
  expect(reasonsOf("just text")).toEqual(["missing or unparseable YAML frontmatter"]);
});

test("the fields that are required, and the ones that must be one thing", () => {
  expect(reasonsOf(promptFile("kind: prompt"))).toContain("label: required, a string");
  expect(reasonsOf(promptFile("label: A"))).toContain("kind: must be prompt or command");
  expect(reasonsOf(promptFile("label: A\nkind: prompt\ntarget: everywhere"))).toContain(
    "target: must be active, agent or new",
  );
  expect(reasonsOf(promptFile("label: A\nkind: command\nphases: [Soon]"))).toContain(
    "phases: must be a list of the change's phases",
  );
});

test("contradictions are refused rather than ignored", () => {
  // A prompt into a new window without a start would run the text in a shell.
  expect(reasonsOf(promptFile("label: A\nkind: prompt\ntarget: new"))).toContain(
    "start: required, or the prompt would land in a shell",
  );
  // A command has nowhere to paste an agent's text, and always submits.
  expect(reasonsOf(promptFile("label: A\nkind: command\ntarget: agent"))).toContain(
    "target: a command cannot target an agent window",
  );
  expect(reasonsOf(promptFile("label: A\nkind: command\nsubmit: true"))).toContain(
    "submit: applies to prompts; a command always submits",
  );
  expect(reasonsOf(promptFile("label: A\nkind: prompt\nnotify: true"))).toContain(
    "notify: applies to commands",
  );
  expect(reasonsOf(promptFile("label: A\nkind: prompt\nnotify: on-failure"))).toContain(
    "notify: applies to commands",
  );
  expect(reasonsOf(promptFile("label: A\nkind: command\nnotify: maybe"))).toContain(
    "notify: true, false or on-failure",
  );
  expect(reasonsOf(promptFile("label: A\nkind: prompt\nkeepOpen: true"))).toContain(
    "keepOpen: applies to commands",
  );
});

test("a command that keeps its window parses, and unknown keys ride along", () => {
  const parsed = parseActionFile(
    promptFile(
      "label: Run the tests\nkind: command\ntarget: new\nnotify: true\ndescription: pi's own",
      "bun test",
    ),
  );
  expect(Result.isSuccess(parsed)).toBe(true);
  if (Result.isFailure(parsed)) return;
  expect(parsed.success.notify).toBe(true);
  // Not written, so it follows `notify`.
  expect(parsed.success.keepOpen).toBe(true);
  expect(parsed.success.body).toBe("bun test");
});

test("a command that calls you only when it fails parses, and does not keep a success's window", () => {
  const parsed = parseActionFile(
    promptFile("label: Set up\nkind: command\ntarget: new\nnotify: on-failure", "bun run setup"),
  );
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.notify).toBe("on-failure");
  // Not written, so it follows `notify`, which is not `true`.
  expect(parsed.success.keepOpen).toBe(false);
});
