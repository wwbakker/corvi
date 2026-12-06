import { expect, test } from "bun:test";

import type { QuestionDto, QuestionsOverviewChangeDto } from "@corvi/contracts/questions";

import { answersToSend, draftOf, inPageOrder, whyNoQuestions, type Draft } from "../src/questions/model.ts";

/** The Questions page's own rules: what is selected before the user touches a question, and what
 * "Send answers" sends. */

const AT = "2026-12-06T10:00:00.000Z";

const question = (id: number, overrides: Partial<QuestionDto> = {}): QuestionDto => ({
  id,
  question: `Question ${id}?`,
  header: `Q${id}`,
  options: [
    { label: "first", description: "" },
    { label: "second", description: "", recommended: true },
  ],
  state: "open",
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

const drafts = (...entries: [number, Draft][]): ReadonlyMap<number, Draft> => new Map(entries);

test("a question shows the recommendation until answered, and the answer after", () => {
  expect(draftOf(question(1))).toEqual({ kind: "option", label: "second" });
  expect(
    draftOf(question(1, { state: "answered", answer: { kind: "option", label: "first", at: AT } })),
  ).toEqual({ kind: "option", label: "first" });
  expect(
    draftOf(question(1, { state: "answered", answer: { kind: "text", text: "neither", at: AT } })),
  ).toEqual({ kind: "text", text: "neither" });
});

test("sending confirms every untouched open question and sends only what moved of the answered", () => {
  const answered = question(2, { state: "answered", answer: { kind: "option", label: "first", at: AT } });
  const withdrawn = question(3, { state: "withdrawn" });
  // Nothing touched: the open question's recommendation is confirmed, the rest is left alone.
  expect(answersToSend([question(1), answered, withdrawn], drafts())).toEqual({
    answers: [{ id: 1, kind: "option", label: "second" }],
    incomplete: false,
  });
  // An answered question whose selection moved is sent again; one put back where it was is not.
  expect(answersToSend([answered], drafts([2, { kind: "text", text: " something else " }])).answers).toEqual([
    { id: 2, kind: "text", text: "something else" },
  ]);
  expect(answersToSend([answered], drafts([2, { kind: "option", label: "first" }])).answers).toEqual([]);
  // A withdrawn question is never sent, whatever was selected before the agent took it back.
  expect(answersToSend([withdrawn], drafts([3, { kind: "option", label: "first" }])).answers).toEqual([]);
});

test("an empty own answer holds the batch back", () => {
  const result = answersToSend([question(1), question(2)], drafts([2, { kind: "text", text: "  " }]));
  expect(result.incomplete).toBe(true);
});

test("the page lists what waits for an answer first, and says why a change receives none", () => {
  const change = (id: string, questions: readonly QuestionDto[]): QuestionsOverviewChangeDto => ({
    id,
    title: id,
    mode: "corvi",
    questions,
  });
  const order = inPageOrder([
    change("quiet", []),
    change("answered", [
      question(1, { state: "answered", answer: { kind: "option", label: "first", at: AT } }),
    ]),
    change("open", [question(1)]),
  ]);
  expect(order.map((one) => one.id)).toEqual(["open", "answered", "quiet"]);
  expect(whyNoQuestions("corvi")).toBeUndefined();
  expect(whyNoQuestions("harness")).toContain("its workflow does not say");
  expect(whyNoQuestions("no-workflow")).toContain("it has no workflow");
});
