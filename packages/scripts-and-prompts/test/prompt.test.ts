import { expect, test } from "bun:test";
import { Result } from "effect";

import { parsePromptFile } from "../src/prompt.ts";

const file = (frontmatter: string, body = "Do the thing."): string => `---\n${frontmatter}\n---\n${body}\n`;

const reasonsOf = (text: string): readonly string[] => {
  const parsed = parsePromptFile(text);
  if (Result.isSuccess(parsed)) throw new Error("expected the file to be refused");
  return parsed.failure.reasons;
};

test("a prompt file parses, with the documented defaults", () => {
  const parsed = parsePromptFile(file("label: Review\nclass: ignored"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success).toEqual({
    label: "Review",
    target: "active",
    start: undefined,
    submit: false,
    phases: undefined,
    enabled: true,
    body: "Do the thing.",
  });
});

test("a kind: line an older file had is ignored", () => {
  expect(Result.isSuccess(parsePromptFile(file("label: A\nkind: prompt")))).toBe(true);
});

test("a prompt for an agent starts nothing unless it says so, and phases are kept", () => {
  const parsed = parsePromptFile(file("label: Brief\ntarget: agent\nphases: [Ideation]"));
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  expect(parsed.success.start).toBeUndefined();
  expect(parsed.success.phases).toEqual(["Ideation"]);
  const started = parsePromptFile(file("label: Brief\ntarget: agent\nstart: claude"));
  expect(Result.isSuccess(started) && started.success.start).toBe("claude");
});

test("enabled: false turns a prompt off", () => {
  const parsed = parsePromptFile(file("label: A\nenabled: false"));
  expect(Result.isSuccess(parsed) && parsed.success.enabled).toBe(false);
});

test("the fields that are required, and the ones that must be one thing", () => {
  expect(reasonsOf(file("target: agent"))).toContain("label: required, a string");
  expect(reasonsOf(file("label: A\ntarget: everywhere"))).toContain("target: must be active, agent or new");
  expect(reasonsOf(file("label: A\nsubmit: soon"))).toContain("submit: a boolean");
  expect(reasonsOf(file("label: A\nstart: 3"))).toContain("start: a string");
});

test("contradictions are refused rather than ignored", () => {
  // A prompt into a new window without a start would run the text in a shell.
  expect(reasonsOf(file("label: A\ntarget: new"))).toEqual([
    "start: required, or the prompt would land in a shell",
  ]);
  expect(reasonsOf(file("label: A\nnotify: true"))).toContain("notify: applies to scripts");
  expect(reasonsOf(file("label: A\nnotify: on-failure"))).toContain("notify: applies to scripts");
  expect(reasonsOf(file("label: A\nkeepOpen: true"))).toContain("keepOpen: applies to scripts");
  for (const target of ["new\nstart: pi", "agent", "active"]) {
    expect(reasonsOf(file(`label: A\ntarget: ${target}\nonCreate: true`))).toEqual([
      "onCreate: applies to a script with target: new",
    ]);
  }
  // Saying what a prompt does anyway is no contradiction.
  expect(Result.isSuccess(parsePromptFile(file("label: A\nnotify: false\nkeepOpen: false")))).toBe(true);
});
