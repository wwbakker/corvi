import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, WINDOW, type FakeHandler } from "./page/server.ts";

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
          {
            id: "PROJ-1",
            title: "Ask through Corvi",
            mode: "corvi",
            questions,
            staleWindows: [{ id: "w-1", label: "Claude Code" }],
          },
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
    await entry.locator(".count.alarm", { hasText: "2" }).waitFor({ timeout: budget(5_000) });
    // The only change with something to answer starts open; it says how many wait.
    await change.getByText("2 open · 2 total").waitFor({ timeout: budget(5_000) });
    // An agent window opened before the setting is named, to restart.
    await change
      .getByText(
        "The agent window “Claude Code” was opened before this setting: restart it to ask through Corvi.",
      )
      .waitFor({ timeout: budget(5_000) });

    const storage = change.getByRole("group", { name: /Where are they stored\?/ });
    expect(await storage.getByRole("radio", { name: /A file per change/ }).isChecked()).toBe(true);
    // Typing an own answer selects it.
    const format = change.getByRole("group", { name: /In which format\?/ });
    await format.getByRole("textbox").fill("YAML, like the workflow");
    expect(await format.getByRole("radio", { name: "Your own answer" }).isChecked()).toBe(true);

    await change.getByRole("button", { name: "Send answers" }).click();
    await until(async () => api.sent.length, 1, budget(5_000), 50);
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
    // An answered question folds to its question and answer, and opens again to change it.
    const folded = change.locator(".question.folded", { hasText: "In which format?" });
    await folded.getByText("→ YAML, like the workflow").waitFor({ timeout: budget(5_000) });
    await folded.click();
    await change
      .getByRole("group", { name: /In which format\?/ })
      .getByRole("radio", { name: /A database/ })
      .check();
    await change.getByText("Sends 1 changed answer").waitFor({ timeout: budget(5_000) });

    // The change that asks in its terminal says why nothing will arrive from it, once opened; opening
    // it closes the other card.
    const quiet = page.locator(".questions-change", { hasText: "Asks in its terminal" });
    await quiet.getByRole("button", { name: /Asks in its terminal/ }).click();
    await quiet.getByText("its workflow does not say").waitFor({ timeout: budget(5_000) });
    expect(await change.locator(".question").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "what was selected or typed and not sent is still there after going to another page and back",
  async () => {
    const api = questionsApi();
    const page = await open("/questions", { handle: api.handle });
    const change = page.locator(".questions-change", { hasText: "Ask through Corvi" });
    const format = change.getByRole("group", { name: /In which format\?/ });
    await format.getByRole("textbox").fill("TOML");
    const storage = change.getByRole("group", { name: /Where are they stored\?/ });
    await storage.getByRole("radio", { name: /A database/ }).check();

    await page.locator(".sidebar .entry", { hasText: "Workflows" }).click();
    await page.locator(".questions-page").waitFor({ state: "detached", timeout: budget(5_000) });
    await page.locator(".sidebar .entry", { hasText: "Questions" }).click();

    await format.getByRole("textbox").waitFor({ timeout: budget(5_000) });
    expect(await format.getByRole("textbox").inputValue()).toBe("TOML");
    expect(await format.getByRole("radio", { name: "Your own answer" }).isChecked()).toBe(true);
    expect(await storage.getByRole("radio", { name: /A database/ }).isChecked()).toBe(true);
    expect(api.sent.length).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's dashboard card shows the draft typed on the Questions page, and the page keeps what was typed there",
  async () => {
    const asked = [question(1, "Storage", "Where are they stored?")];
    const page = await open("/questions", {
      answers: { [`/api/changes/${CHANGE.id}/questions`]: { questions: asked, unread: 0 } },
      handle: (request) =>
        `${request.method} ${request.path}` === "GET /api/questions"
          ? { changes: [{ id: CHANGE.id, title: CHANGE.title, mode: "corvi", questions: asked }], open: 1 }
          : undefined,
    });
    const change = page.locator(".questions-change", { hasText: CHANGE.title });
    const own = change.getByRole("group", { name: /Where are they stored\?/ }).getByRole("textbox");
    await own.fill("In the plan");

    await change.getByRole("button", { name: "Open change" }).click();
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    const card = page.locator('[data-testid="questions-card"]');
    const cardOwn = card.getByRole("group", { name: /Where are they stored\?/ }).getByRole("textbox");
    await cardOwn.waitFor({ timeout: budget(5_000) });
    expect(await cardOwn.inputValue()).toBe("In the plan");
    await cardOwn.fill("In the plan, under Approach");

    await page.locator(".sidebar .entry", { hasText: "Questions" }).click();
    await own.waitFor({ timeout: budget(5_000) });
    expect(await own.inputValue()).toBe("In the plan, under Approach");
  },
  60_000,
);

test.skipIf(!usable)(
  "an open card shows the terminal of the agent that asked, or the plan; a change without one says so",
  async () => {
    const asked = {
      ...question(1, "Storage", "Where are they stored?"),
      asker: { sessionId: WINDOW.pane, incarnation: 1 },
    };
    const page = await open("/questions", {
      handle: (request) =>
        `${request.method} ${request.path}` === "GET /api/questions"
          ? {
              changes: [
                { id: CHANGE.id, title: CHANGE.title, mode: "corvi", questions: [asked] },
                {
                  id: "PROJ-1",
                  title: "Ask through Corvi",
                  mode: "corvi",
                  questions: [question(1, "Format", "Which?")],
                },
              ],
              open: 2,
            }
          : undefined,
    });
    // Two changes ask: both start folded.
    const demo = page.locator(".questions-change", { hasText: CHANGE.title });
    await demo.getByText("1 open · 1 total").waitFor({ timeout: budget(5_000) });
    expect(await page.locator(".question").count()).toBe(0);

    await demo.getByRole("button", { name: new RegExp(CHANGE.title) }).click();
    const pane = demo.locator(`[data-session="${WINDOW.pane}"]`);
    await pane.waitFor({ timeout: budget(5_000) });
    expect(await pane.getAttribute("data-change")).toBe(CHANGE.id);
    // Beside the answers being typed, the pane is not to take the keyboard by appearing.
    expect(await pane.getAttribute("data-take-focus")).toBe("false");

    await demo.getByRole("button", { name: "Plan", exact: true }).click();
    await demo.locator(".plan-page").waitFor({ timeout: budget(5_000) });

    // Opening the other card folds this one; its change has no terminal window.
    const other = page.locator(".questions-change", { hasText: "Ask through Corvi" });
    await other.getByRole("button", { name: /Ask through Corvi/ }).click();
    await other.getByText("This change has no terminal open.").waitFor({ timeout: budget(5_000) });
    expect(await demo.locator(".plan-page").count()).toBe(0);
  },
  60_000,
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
  60_000,
);
