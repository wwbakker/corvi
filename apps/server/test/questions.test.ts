import { expect, test } from "bun:test";

import type { QuestionAskDto } from "@corvi/contracts/questions";

import {
  answerQuestions,
  askersToNotify,
  askQuestions,
  EMPTY_QUESTIONS,
  claimNotice,
  readInbox,
  type PaneQuestions,
  staleWindowIds,
  unreadItems,
  withdrawQuestion,
  type Ruled,
} from "../src/questions/model.ts";
import type { QuestionsFile } from "../src/questions/file.ts";

/**
 * The rules of a change's questions: what an agent may ask, what the user's answers do to them,
 * and — the one that matters — which answers become something to tell the agent.
 */

const AT = "2026-12-06T10:00:00.000Z";
const LATER = "2026-12-06T11:00:00.000Z";

const ask = (header: string, recommended: string, ...others: string[]): QuestionAskDto => ({
  question: `Which ${header}?`,
  header,
  options: [
    { label: recommended, description: "The one to continue with.", recommended: true },
    ...others.map((label) => ({ label, description: "" })),
  ],
});

const accepted = <A>(ruled: Ruled<A>): { readonly file: QuestionsFile } & A => {
  if (!ruled.ok) throw new Error(`refused: ${ruled.refusal.message}`);
  return ruled;
};

const refusal = <A>(ruled: Ruled<A>): string => (ruled.ok ? "(accepted)" : ruled.refusal.message);

const PANE = { sessionId: "pane-1", incarnation: 0 };

const asked = (): QuestionsFile =>
  accepted(
    askQuestions(EMPTY_QUESTIONS, [ask("store", "file", "database"), ask("name", "inbox", "question")], {
      session: PANE,
      at: AT,
    }),
  ).file;

test("questions are numbered on from the last one, and never reuse a number", () => {
  const first = asked();
  expect(first.questions.map((question) => question.id)).toEqual([1, 2]);
  const withdrawn = accepted(withdrawQuestion(first, 2, LATER)).file;
  const more = accepted(askQuestions(withdrawn, [ask("colour", "blue", "green")], { at: LATER }));
  expect(more.asked.map((question) => question.id)).toEqual([3]);
  // A question asked from no pane names no asker.
  expect(more.asked[0]!.asker).toBeUndefined();
});

test("an ask says what is wrong with it, naming the question", () => {
  const says = (asks: readonly QuestionAskDto[]): string =>
    refusal(askQuestions(EMPTY_QUESTIONS, asks, { at: AT }));
  expect(says([])).toContain("0 questions");
  expect(says(Array.from({ length: 5 }, () => ask("store", "file", "database")))).toContain("5 questions");
  expect(says([ask("store", "file")])).toContain("questions[0]: 1 options");
  expect(says([ask("store", "a", "b", "c", "d", "e")])).toContain("5 options");
  expect(says([ask("store", "file", "file")])).toContain("two options share a label");
  expect(says([ask("store", "file", "database"), { ...ask("name", "a", "b"), header: " " }])).toContain(
    "questions[1]: header is empty",
  );
  expect(says([{ ...ask("store", "file", "database"), header: "thirteen chars" }])).toContain(
    "longer than 12 characters",
  );
  const none = ask("store", "file", "database");
  expect(
    says([{ ...none, options: none.options.map(({ label, description }) => ({ label, description })) }]),
  ).toContain("0 options are recommended");
});

test("confirming the recommendation tells the agent nothing; any other answer does", () => {
  const confirmed = accepted(answerQuestions(asked(), [{ id: 1, kind: "option", label: "file" }], LATER));
  expect(confirmed.changed).toEqual([]);
  expect(confirmed.file.questions[0]!.state).toBe("answered");
  expect(unreadItems(confirmed.file)).toEqual([]);

  const changed = accepted(
    answerQuestions(
      asked(),
      [
        { id: 1, kind: "option", label: "database" },
        { id: 2, kind: "text", text: " ask " },
      ],
      LATER,
    ),
  );
  expect(changed.changed).toEqual([1, 2]);
  expect(changed.file.questions[1]!.answer).toEqual({ kind: "text", text: "ask", at: LATER });
  expect(unreadItems(changed.file).map((item) => [item.id, item.questionId])).toEqual([
    [1, 1],
    [2, 2],
  ]);
});

test("a question the agent waits for is told on its first answer, even one that confirms", () => {
  const waited = accepted(
    askQuestions(
      EMPTY_QUESTIONS,
      [{ ...ask("re-runs", "three more", "stop"), wait: true }, ask("name", "a", "b")],
      {
        session: PANE,
        at: AT,
      },
    ),
  ).file;
  expect(waited.questions.map((question) => question.wait)).toEqual([true, undefined]);
  const confirmed = accepted(
    answerQuestions(
      waited,
      [
        { id: 1, kind: "option", label: "three more" },
        { id: 2, kind: "option", label: "a" },
      ],
      LATER,
    ),
  );
  // Only the waited one: the other confirms what the agent was already working on.
  expect(confirmed.changed).toEqual([1]);
  expect(askersToNotify(confirmed.file)).toEqual([{ session: PANE, items: [1] }]);
  // Answered once, it no longer waits: the same answer again is nothing new.
  const again = accepted(
    answerQuestions(confirmed.file, [{ id: 1, kind: "option", label: "three more" }], LATER),
  );
  expect(again.changed).toEqual([]);
});

test("a later answer is told only when it differs from the one before it", () => {
  const first = accepted(
    answerQuestions(asked(), [{ id: 1, kind: "option", label: "database" }], LATER),
  ).file;
  const same = accepted(answerQuestions(first, [{ id: 1, kind: "option", label: "database" }], LATER));
  expect(same.changed).toEqual([]);
  // Back to the recommendation: the agent was told "database", so this is news to it.
  const back = accepted(answerQuestions(first, [{ id: 1, kind: "option", label: "file" }], LATER));
  expect(back.changed).toEqual([1]);
  // The agent had not read "database" yet: the newer answer takes its place, not a place beside it.
  expect(unreadItems(back.file).map((item) => item.questionId)).toEqual([1]);
  // One it did read stays as the record, and the newer answer is a new item.
  const read = readInbox(first, LATER).file;
  expect(
    accepted(answerQuestions(read, [{ id: 1, kind: "option", label: "file" }], LATER)).file.inbox,
  ).toHaveLength(2);
});

test("reading the inbox returns the unread items with their questions, once", () => {
  const answered = accepted(
    answerQuestions(asked(), [{ id: 2, kind: "option", label: "question" }], LATER),
  ).file;
  const read = readInbox(answered, LATER);
  expect(read.items.map((item) => [item.kind, item.question.id, item.question.state])).toEqual([
    ["answer", 2, "answered"],
  ]);
  // An empty inbox reads as the file it was: there is nothing to write.
  const again = readInbox(read.file, LATER);
  expect(again.items).toEqual([]);
  expect(again.file).toBe(read.file);
});

test("each asker is told of its own unread items, and of each only once", () => {
  const other = { sessionId: "pane-2", incarnation: 3 };
  const two = accepted(
    askQuestions(asked(), [ask("colour", "blue", "green")], { session: other, at: AT }),
  ).file;
  const nobody = accepted(askQuestions(two, [ask("size", "small", "large")], { at: AT })).file;
  const answered = accepted(
    answerQuestions(
      nobody,
      [
        { id: 1, kind: "option", label: "database" },
        { id: 2, kind: "option", label: "question" },
        { id: 3, kind: "option", label: "green" },
        { id: 4, kind: "option", label: "large" },
      ],
      LATER,
    ),
  ).file;
  // The fourth question was asked from no pane: there is nobody to type to.
  expect(askersToNotify(answered)).toEqual([
    { session: PANE, items: [1, 2] },
    { session: other, items: [3] },
  ]);
  const claim = claimNotice(answered, PANE, LATER);
  expect(claim.items).toEqual([1, 2]);
  const told = claim.file;
  expect(askersToNotify(told)).toEqual([{ session: other, items: [3] }]);
  // A second claim for the same pane gets nothing, and neither does another incarnation of it.
  expect(claimNotice(told, PANE, LATER)).toEqual({ file: told, items: [] });
  expect(claimNotice(answered, { ...PANE, incarnation: 1 }, LATER).items).toEqual([]);
  // Read before the claim: nothing left to tell.
  expect(claimNotice(readInbox(answered, LATER).file, PANE, LATER).items).toEqual([]);
  // Told is not read: the items still wait for `read`.
  expect(unreadItems(told)).toHaveLength(4);
  expect(askersToNotify(readInbox(told, LATER).file)).toEqual([]);
});

test("a window is stale when a pane of its own opened under the other setting", () => {
  const pane = (window: string, questions: string | undefined, subagent = false): PaneQuestions => ({
    window,
    questions,
    subagent,
  });
  const panes = [
    pane("w-corvi", "corvi"),
    pane("w-harness", "harness"),
    // Opened before panes recorded a setting: not known, so never named.
    pane("w-old", undefined),
    // A subagent's pane never carries the change's setting, so it is never stale.
    pane("w-subagent", undefined, true),
  ];
  expect([...staleWindowIds("corvi", panes)]).toEqual(["w-harness"]);
  expect([...staleWindowIds("harness", panes)]).toEqual(["w-corvi"]);
  expect([...staleWindowIds("no-workflow", panes)]).toEqual(["w-corvi"]);
  // One split pane opened under the other setting is enough to name its window.
  expect([...staleWindowIds("corvi", [pane("w-split", "corvi"), pane("w-split", "harness")])]).toEqual([
    "w-split",
  ]);
});
