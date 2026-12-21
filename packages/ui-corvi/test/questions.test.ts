import { expect, test } from "bun:test";

import type { QuestionDto, QuestionsOverviewChangeDto } from "@corvi/contracts/questions";

import { forgetChange, openQuestionsCardOf, seeOpenQuestionsCard } from "../src/app-root/remember.ts";
import { changeKey } from "../src/app-root/sources/sources.ts";
import type { TerminalWindow } from "../src/domain/terminal.ts";
import { clearDrafts, draftsOf, setDraft } from "../src/questions/drafts.ts";
import {
  answersToSend,
  draftOf,
  foldsByDefault,
  inPageOrder,
  staleWindowsLine,
  whyNoQuestions,
  type Draft,
} from "../src/questions/model.ts";
import { contextPaneOf } from "../src/questions/QuestionsChangeCard.tsx";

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

test("the page names the agent windows a change of the setting did not reach", () => {
  expect(staleWindowsLine("corvi", undefined)).toBeUndefined();
  expect(staleWindowsLine("corvi", [])).toBeUndefined();
  expect(staleWindowsLine("corvi", [{ label: "claude" }])).toBe(
    "The agent window “claude” was opened before this setting: restart it to ask through Corvi.",
  );
  expect(staleWindowsLine("no-workflow", [{ label: "claude" }, { label: "pi" }])).toBe(
    "The agent windows “claude”, “pi” were opened before this setting: restart them to ask in their own terminal.",
  );
});

test("an answered question folds until its selection moves away from its answer", () => {
  const answered = question(1, { state: "answered", answer: { kind: "option", label: "first", at: AT } });
  expect(foldsByDefault(question(2), undefined)).toBe(false);
  expect(foldsByDefault(answered, undefined)).toBe(true);
  expect(foldsByDefault(answered, { kind: "option", label: "first" })).toBe(true);
  expect(foldsByDefault(answered, { kind: "option", label: "second" })).toBe(false);
  expect(foldsByDefault(question(3, { state: "withdrawn" }), undefined)).toBe(true);
  // A withdrawn question folds even with a draft in it: nothing can be sent for it.
  expect(foldsByDefault(question(3, { state: "withdrawn" }), { kind: "text", text: "mine" })).toBe(true);
});

test("drafts are kept per source and change, keep typed text, and go when sent or forgotten", () => {
  setDraft("", "PROJ-1", 1, { kind: "text", text: "my words" });
  setDraft("", "PROJ-1", 1, { kind: "option", label: "first" });
  setDraft("remote", "PROJ-1", 1, { kind: "option", label: "second" });
  expect(draftsOf("", "PROJ-1").selections.get(1)).toEqual({ kind: "option", label: "first" });
  // The own answer's text stays while an option is selected.
  expect(draftsOf("", "PROJ-1").ownTexts.get(1)).toBe("my words");
  expect(draftsOf("remote", "PROJ-1").selections.get(1)).toEqual({ kind: "option", label: "second" });
  expect(draftsOf("", "PROJ-2").selections.size).toBe(0);

  clearDrafts("", "PROJ-1");
  expect(draftsOf("", "PROJ-1").selections.size).toBe(0);
  expect(draftsOf("remote", "PROJ-1").selections.size).toBe(1);
  forgetChange(changeKey("remote", "PROJ-1"));
  expect(draftsOf("remote", "PROJ-1").selections.size).toBe(0);
});

test("the terminal beside the questions is the pane that asked, while it exists", () => {
  const window = (id: string, panes: string[], active: boolean): TerminalWindow => ({
    index: 0,
    id,
    label: id,
    detail: "",
    attention: false,
    active,
    activity: false,
    panes,
    activePane: panes[0] ?? id,
  });
  const windows = [window("w-1", ["%1"], true), window("w-2", ["%2", "%3"], false)];
  const asked = (id: number, pane: string, state: QuestionDto["state"] = "open"): QuestionDto =>
    question(id, { state, asker: { sessionId: pane, incarnation: 1 } });
  // The newest open question's asker.
  expect(contextPaneOf([asked(1, "%2"), asked(2, "%3"), asked(3, "%1", "answered")], windows)).toBe("%3");
  // None open: the newest question's.
  expect(contextPaneOf([asked(1, "%2", "answered")], windows)).toBe("%2");
  // An asker that is gone: the active window's pane.
  expect(contextPaneOf([asked(1, "%9")], windows)).toBe("%1");
  expect(contextPaneOf([], [])).toBeNull();
});

test("a draft for a question that is no longer listed sends nothing", () => {
  const { answers } = answersToSend([question(1)], drafts([7, { kind: "option", label: "first" }]));
  expect(answers).toEqual([{ id: 1, kind: "option", label: "second" }]);
});

test("the Questions page remembers which card was open, and that none was, per context", () => {
  expect(openQuestionsCardOf("ctx-a")).toBeUndefined();
  seeOpenQuestionsCard("ctx-a", "PROJ-1");
  seeOpenQuestionsCard("ctx-b", null);
  expect(openQuestionsCardOf("ctx-a")).toBe("PROJ-1");
  expect(openQuestionsCardOf("ctx-b")).toBeNull();
});
