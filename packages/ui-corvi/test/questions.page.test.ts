import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeHandler } from "./page/server.ts";

/**
 * The Questions page, in the page: a change's questions show the agent's recommendation selected,
 * the user answers one otherwise, and "Send answers" sends the change's answers together. A
 * change whose agent cannot ask through Corvi says why. What the server does with the answers is
 * its own (`tests/integration/app/questions.test.ts`).
 */
const { usable, open } = await usePageHarness("questions");

const AT = "2026-12-06T10:00:00.000Z";

const question = (id: number, header: string, text: string): Record<string, unknown> => ({
  id,
  question: text,
  header,
  options: [
    { label: "A file per change", description: "Travels with the change.", recommended: true },
    { label: "A database", description: "One more thing to run." },
  ],
  state: "open",
  createdAt: AT,
  updatedAt: AT,
});

/** The fake's questions, with the answers the page sent. */
const questionsApi = (): { readonly handle: FakeHandler; readonly sent: unknown[] } => {
  const sent: unknown[] = [];
  let questions = [
    question(1, "Storage", "Where are they stored?"),
    question(2, "Format", "In which format?"),
  ];
  const handle: FakeHandler = (request) => {
    const route = `${request.method} ${request.path}`;
    if (route === "GET /api/questions") {
      return {
        changes: [
          { id: "PROJ-1", title: "Ask through Corvi", mode: "corvi", questions },
          { id: "PROJ-2", title: "Asks in its terminal", mode: "harness", questions: [] },
        ],
        open: questions.filter((one) => one["state"] === "open").length,
      };
    }
    if (route === "POST /api/changes/PROJ-1/questions/answers") {
      const body = request.body as { answers: { id: number; kind: string; label?: string; text?: string }[] };
      sent.push(body);
      questions = questions.map((one) => {
        const answer = body.answers.find((given) => given.id === one["id"]);
        return answer === undefined ? one : { ...one, state: "answered", answer: { ...answer, at: AT } };
      });
      return { questions, unread: 1 };
    }
    return undefined;
  };
  return { handle, sent };
};

test.skipIf(!usable)(
  "the recommendation is selected, an answer in the user's own words is sent with the rest, and the count follows",
  async () => {
    const api = questionsApi();
    const page = await open("/questions", { handle: api.handle });
    const change = page.locator(".questions-change", { hasText: "Ask through Corvi" });
    await change
      .locator(".question")
      .first()
      .waitFor({ timeout: budget(5_000) });
    // The sidebar counts what waits for an answer.
    const entry = page.locator(".sidebar .entry", { hasText: "Questions" });
    await entry.locator(".count", { hasText: "2" }).waitFor({ timeout: budget(5_000) });

    const storage = change.getByRole("group", { name: /Where are they stored\?/ });
    expect(await storage.getByRole("radio", { name: /A file per change/ }).isChecked()).toBe(true);
    // Typing an own answer selects it.
    const format = change.getByRole("group", { name: /In which format\?/ });
    await format.getByRole("textbox").fill("YAML, like the workflow");
    expect(await format.getByRole("radio", { name: "Your own answer" }).isChecked()).toBe(true);

    await change.getByRole("button", { name: "Send answers" }).click();
    expect(await until(async () => api.sent.length, 1, budget(5_000), 50)).toBe(1);
    // One request for the change: the untouched question confirms its recommendation.
    expect(api.sent[0]).toEqual({
      answers: [
        { id: 1, kind: "option", label: "A file per change" },
        { id: 2, kind: "text", text: "YAML, like the workflow" },
      ],
    });
    // Everything is answered: there is nothing to send until a selection moves.
    await change.getByText("Every question is answered.").waitFor({ timeout: budget(5_000) });
    expect(await change.getByRole("button", { name: "Send answers" }).isDisabled()).toBe(true);

    // The change that asks in its terminal says why nothing will arrive from it.
    const quiet = page.locator(".questions-change", { hasText: "Asks in its terminal" });
    await quiet.getByText("its workflow does not say").waitFor({ timeout: budget(5_000) });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the change's dashboard shows its questions in a card, and none for a change that asked nothing",
  async () => {
    // Nothing asked: no card. (The default answer is an empty list.)
    const bare = await open(`/changes/${CHANGE.id}/dashboard`);
    await bare.locator(".widgets .column.status").waitFor({ timeout: budget(5_000) });
    expect(await bare.locator('[data-testid="questions-card"]').count()).toBe(0);

    // The card's first read is the one that draws it: no event has to arrive first.
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      answers: {
        [`/api/changes/${CHANGE.id}/questions`]: {
          questions: [question(1, "Storage", "Where are they stored?")],
          unread: 0,
        },
      },
    });
    const card = page.locator('[data-testid="questions-card"]');
    await card.getByRole("group", { name: /Where are they stored\?/ }).waitFor({ timeout: budget(5_000) });
    expect(await card.getByRole("radio", { name: /A file per change/ }).isChecked()).toBe(true);
  },
  budget(60_000),
);
