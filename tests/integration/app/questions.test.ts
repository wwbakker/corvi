import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { makeCorviClient } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import type { InboxItemDto, QuestionDto } from "@corvi/contracts/questions";

import { createChange, currentDirOf, writeSidecar } from "../../../apps/server/src/change/server/index.ts";
import { questionsRoutes } from "../../../apps/server/src/questions/routes.ts";
import { QUESTIONS_FILE } from "../../../apps/server/src/questions/server/store.ts";
import { CLI_SURFACE } from "../../../apps/cli-and-mcp/src/command.ts";
import {
  callTool,
  MCP_SURFACE,
  serverInstructions,
  toolDefinitions,
} from "../../../apps/cli-and-mcp/src/mcp/tools.ts";
import {
  inboxNoticeFor,
  operationNamed,
  perform,
  prepare,
  type OperationContext,
} from "../../../apps/cli-and-mcp/src/operations/index.ts";
import { CliFailure, EXIT } from "../../../apps/cli-and-mcp/src/errors.ts";
import { loggedKinds, runEffect, useOwnChangeRoot, withRuntimeConfig, routeFetchOf } from "../helpers.ts";

/**
 * A change's questions: asked by its agent through the `inbox` operations, answered by the user
 * through the routes the Questions page uses, and read back by the agent. What reaches the
 * agent's inbox is only an answer that differs from what it was working on.
 */

const routeFetch = routeFetchOf(questionsRoutes);

const client = makeCorviClient({ baseUrl: "http://127.0.0.1:4000", fetch: routeFetch });

const STORE = {
  question: "Where should the questions be stored?",
  header: "Storage",
  options: [
    { label: "A file per change", description: "Travels with the change.", recommended: true },
    { label: "A database", description: "One more thing to run." },
  ],
};
const NAME = {
  question: "What should the tool be called?",
  header: "Tool name",
  options: [
    { label: "inbox", description: "Answers arrive there." },
    { label: "question", description: "Named after what it asks.", recommended: true },
  ],
};

const CORVI_PANE = { CORVI_QUESTIONS: "corvi", CORVI_SESSION_ID: "pane-1", CORVI_SESSION_INCARNATION: "0" };

let tmp: string;

beforeAll(async () => {
  tmp = await useOwnChangeRoot("questions");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** A call from a pane of `changeId` whose questions go through Corvi, unless `env` says otherwise. */
const contextFor = (
  changeId: string,
  env: Record<string, string> = { ...CORVI_PANE, CORVI_CHANGE_ID: changeId },
): OperationContext => ({
  client,
  role: { role: "change", changeId },
  env,
  cwd: tmp,
  rediscover: async () => {},
  surface: MCP_SURFACE,
});

const run = async (
  name: string,
  context: OperationContext,
  raw: Record<string, unknown> = {},
): Promise<{ value: unknown; human: string }> => {
  const op = operationNamed(name);
  return perform(op, context, prepare(op, raw, context.surface));
};

test("an agent asks, goes on, and reads only the answers that differ from its recommendation", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-ASK", workspace: "q-ws", state: "Ideation" }));
    const context = contextFor(change.id);
    const id = ChangeId.make(change.id);

    // With nothing asked there is nothing to say about how the questions stand.
    expect((await run("inbox.read", context)).human).toBe("nothing unread");

    const asked = await run("inbox.ask", context, { questions: [STORE, NAME] });
    const questions = (asked.value as { questions: QuestionDto[] }).questions;
    expect(questions.map((one) => [one.id, one.state])).toEqual([
      [1, "open"],
      [2, "open"],
    ]);
    expect(questions[0]!.asker).toEqual({ sessionId: "pane-1", incarnation: 0 });
    expect(asked.human).toContain("asked questions 1, 2.");
    expect(asked.human).toContain("continue now, on your recommendations");

    // Nothing to read while the user has not answered, which the read says, and no notice either.
    expect((await run("inbox.read", context)).human).toBe(
      'nothing unread\nQuestions: 2 open (not answered yet: keep to your recommendation). inbox {"operation":"questions"} lists each one.',
    );
    expect(await inboxNoticeFor(operationNamed("inbox.questions"), context)).toBeUndefined();

    // The user confirms the first recommendation and answers the second otherwise, together.
    const view = await client.questions.answer(id, [
      { id: 1, kind: "option", label: "A file per change" },
      { id: 2, kind: "option", label: "inbox" },
    ]);
    expect(view.questions.map((one) => one.state)).toEqual(["answered", "answered"]);
    // Only the changed answer is something to tell the agent.
    expect(view.unread).toBe(1);
    // Sending the same answer again changes nothing, and is no event.
    await client.questions.answer(id, [{ id: 2, kind: "option", label: "inbox" }]);
    expect(await loggedKinds(change.id)).toEqual(["change.created", "question.asked", "question.answered"]);

    // Any other operation's output ends with the notice, spelled as the surface calls `read`.
    expect(await inboxNoticeFor(operationNamed("inbox.questions"), context)).toBe(
      'Inbox: 1 unread answer from the user. Read it with inbox {"operation":"read"}.',
    );
    expect(await inboxNoticeFor(operationNamed("change.show"), { ...context, surface: CLI_SURFACE })).toBe(
      "Inbox: 1 unread answer from the user. Read it with corvi inbox read.",
    );
    // Not after `read` itself, and not in a pane whose questions go to its harness.
    expect(await inboxNoticeFor(operationNamed("inbox.read"), context)).toBeUndefined();
    expect(await inboxNoticeFor(operationNamed("change.show"), contextFor(change.id, {}))).toBeUndefined();

    // The inbox is the pane's own change's, whatever change a call names: another change's pane
    // naming this one hears nothing of it, and this pane naming another still hears of its own.
    const elsewhere = { ...CORVI_PANE, CORVI_CHANGE_ID: "Q-OTHER" };
    expect(
      await inboxNoticeFor(operationNamed("change.show"), contextFor(change.id, elsewhere)),
    ).toBeUndefined();
    expect(
      await inboxNoticeFor(operationNamed("change.show"), {
        ...context,
        role: { role: "change", changeId: "Q-OTHER" },
      }),
    ).toContain("1 unread answer");
    // The pane's role decides whose pane it is: a padded change id is still this change's pane,
    // and an orchestrator's pane is no change's, whatever change id it also carries.
    expect(
      await inboxNoticeFor(
        operationNamed("change.show"),
        contextFor(change.id, { ...CORVI_PANE, CORVI_CHANGE_ID: ` ${change.id} ` }),
      ),
    ).toContain("1 unread answer");
    const orchestrator = {
      ...CORVI_PANE,
      CORVI_ORCHESTRATOR_WORKSPACE: "q-ws",
      CORVI_ORCHESTRATOR_PROJECT: "p",
      CORVI_CHANGE_ID: change.id,
    };
    expect(
      await inboxNoticeFor(operationNamed("change.show"), contextFor(change.id, orchestrator)),
    ).toBeUndefined();
    const unclaimed = await run("inbox.ask", contextFor(change.id, orchestrator), { questions: [STORE] });
    expect((unclaimed.value as { questions: QuestionDto[] }).questions[0]!.asker).toBeUndefined();
    await run("inbox.withdraw", context, { id: 3 });
    // And a question asked for another change names no asker: its pane is not the one to tell.
    const foreign = await run("inbox.ask", contextFor(change.id, elsewhere), { questions: [STORE] });
    expect((foreign.value as { questions: QuestionDto[] }).questions[0]!.asker).toBeUndefined();
    await run("inbox.withdraw", context, { id: 4 });

    const read = await run("inbox.read", context);
    const items = (read.value as { items: InboxItemDto[] }).items;
    expect(items.map((item) => [item.kind, item.question.id])).toEqual([["answer", 2]]);
    expect(read.human).toContain("Question 2 (Tool name): What should the tool be called?");
    expect(read.human).toContain("you recommended: question");
    expect(read.human).toContain("the user's answer: inbox");
    // A confirmed recommendation is never an unread item: the read counts it apart.
    expect(read.human.split("\n").at(-1)).toBe(
      'Questions: 1 answered as you recommended, 1 answered differently. inbox {"operation":"questions"} lists each one.',
    );

    // Read once: the inbox is empty again, and so is the notice; how the questions stand is
    // still said, as the command line spells the call.
    expect((await run("inbox.read", { ...context, surface: CLI_SURFACE })).human).toBe(
      "nothing unread\nQuestions: 1 answered as you recommended, 1 answered differently. corvi inbox questions lists each one.",
    );
    expect((await client.questions.unread(id)).unread).toBe(0);

    // The user changes their mind, in their own words this time: a new item.
    await client.questions.answer(id, [{ id: 2, kind: "text", text: "  call it ask  " }]);
    const again = await run("inbox.read", context);
    expect(again.human).toContain(`the user's answer: "call it ask" (the user's own words)`);

    const listed = await run("inbox.questions", context);
    expect(listed.human).toContain("1\tanswered\tStorage");
    expect(listed.human).toContain("A file per change (your recommendation, confirmed)");
    expect(listed.human).toContain("(you recommended: question)");
  });
});

test("a question to wait for stops the agent, and even a confirming answer reaches it", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-WAIT", workspace: "q-ws", state: "Ideation" }));
    const context = contextFor(change.id);
    const id = ChangeId.make(change.id);

    const asked = await run("inbox.ask", context, { questions: [{ ...STORE, wait: true }, NAME] });
    expect((asked.value as { questions: QuestionDto[] }).questions.map((one) => one.wait)).toEqual([
      true,
      undefined,
    ]);
    expect(asked.human).toContain("Question 1 waits for the user's answer");
    expect(asked.human).toContain("Stop now: end your turn.");
    expect(asked.human).not.toContain("continue now");

    expect((await run("inbox.questions", context)).human).toContain(
      "waiting for the user's answer; you proposed: A file per change",
    );
    expect((await run("inbox.read", context)).human).toContain(
      "1 open (not answered yet: keep to your recommendation), 1 you wait for (not answered yet: stay stopped)",
    );

    // The user confirms both: only the waited one is something to tell the agent.
    const view = await client.questions.answer(id, [
      { id: 1, kind: "option", label: "A file per change" },
      { id: 2, kind: "option", label: "question" },
    ]);
    expect(view.unread).toBe(1);
    const read = await run("inbox.read", context);
    expect(read.human).toContain("1 answer from the user. Go on from it");
    expect(read.human).toContain("  you proposed: A file per change");
    expect(read.human).toContain("the user's answer: A file per change (what you proposed: go on with it)");
    expect((await run("inbox.questions", context)).human).toContain(
      "A file per change (what you proposed, confirmed)",
    );
    // Answered otherwise later: still what the agent proposed, not recommended.
    await client.questions.answer(id, [{ id: 1, kind: "option", label: "A database" }]);
    expect((await run("inbox.questions", context)).human).toContain(
      "the user's answer: A database (you proposed: A file per change)",
    );
  });
});

test("ask refuses a question without exactly one recommendation, and adds none of the call", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-BAD", workspace: "q-ws", state: "Ideation" }));
    const id = ChangeId.make(change.id);
    const none = { ...STORE, options: STORE.options.map(({ recommended: _recommended, ...rest }) => rest) };
    await expect(client.questions.ask(id, { questions: [NAME, none] })).rejects.toMatchObject({
      status: 400,
    });
    const both = { ...STORE, options: STORE.options.map((option) => ({ ...option, recommended: true })) };
    await expect(client.questions.ask(id, { questions: [both] })).rejects.toMatchObject({ status: 400 });
    await expect(
      client.questions.ask(id, { questions: [{ ...STORE, header: "A header that is too long" }] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(client.questions.ask(id, { questions: [] })).rejects.toMatchObject({ status: 400 });
    expect((await client.questions.list(id)).questions).toEqual([]);
  });
});

test("answers are refused for an unknown question, an unknown option, and a withdrawn question", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-ANSWER", workspace: "q-ws", state: "Ideation" }));
    const id = ChangeId.make(change.id);
    const context = contextFor(change.id);
    await run("inbox.ask", context, { questions: [STORE, NAME] });

    await expect(
      client.questions.answer(id, [{ id: 9, kind: "option", label: "inbox" }]),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      client.questions.answer(id, [{ id: 1, kind: "option", label: "Somewhere else" }]),
    ).rejects.toMatchObject({ status: 400 });
    await expect(client.questions.answer(id, [{ id: 1, kind: "text", text: "  " }])).rejects.toMatchObject({
      status: 400,
    });

    const withdrawn = await run("inbox.withdraw", context, { id: 2 });
    expect((withdrawn.value as QuestionDto).state).toBe("withdrawn");
    // One refused answer refuses the batch: question 1 stays open.
    await expect(
      client.questions.answer(id, [
        { id: 1, kind: "option", label: "A database" },
        { id: 2, kind: "option", label: "inbox" },
      ]),
    ).rejects.toMatchObject({ status: 400 });
    expect((await client.questions.list(id)).questions.map((one) => one.state)).toEqual([
      "open",
      "withdrawn",
    ]);

    // An answered question is the user's decision: it cannot be withdrawn from under them.
    await client.questions.answer(id, [{ id: 1, kind: "option", label: "A database" }]);
    await expect(run("inbox.withdraw", context, { id: 1 })).rejects.toMatchObject({ status: 400 });
  });
});

test("the command line takes the questions as JSON text", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-CLI", workspace: "q-ws", state: "Ideation" }));
    const context = { ...contextFor(change.id), surface: CLI_SURFACE };
    const asked = await run("inbox.ask", context, { questions: JSON.stringify([STORE]) });
    expect((asked.value as { questions: QuestionDto[] }).questions[0]!.header).toBe("Storage");
    await expect(run("inbox.ask", context, { questions: "not json" })).rejects.toMatchObject({
      exitCode: EXIT.usage,
    } satisfies Partial<CliFailure>);
    // Refused while the parameters are prepared, before any server is looked for.
    expect(() => prepare(operationNamed("inbox.ask"), { questions: "not json" }, CLI_SURFACE)).toThrow(
      expect.objectContaining({ exitCode: EXIT.usage }),
    );
  });
});

test("the overview lists a workspace's active changes with whether each can ask at all", async () => {
  await withRuntimeConfig(
    {
      // The first workspace is where a change of an unknown workspace is counted: the other
      // tests' changes land there, not in the one this test reads.
      workspaces: [
        { id: "q-else", name: "Elsewhere" },
        { id: "q-over", name: "Overview" },
      ],
    },
    async () => {
      const asking = await runEffect(createChange({ id: "Q-CORVI", workspace: "q-over", state: "Ideation" }));
      const plain = await runEffect(
        createChange({ id: "Q-HARNESS", workspace: "q-over", state: "Ideation" }),
      );
      const broken = await runEffect(
        createChange({ id: "Q-UNREADABLE", workspace: "q-over", state: "Ideation" }),
      );
      await runEffect(createChange({ id: "Q-NONE", workspace: "q-over", state: "Ideation" }));
      await runEffect(createChange({ id: "Q-OTHER", workspace: "q-else", state: "Ideation" }));
      const workflow = (questions: string): string =>
        `label: Feature\n${questions}start: plan\nsteps:\n  - id: plan\n    label: Plan\nedges:\n  - from: plan\n`;
      await runEffect(writeSidecar(asking.id, "workflow.yaml", workflow("questions: corvi\n")));
      await runEffect(writeSidecar(plain.id, "workflow.yaml", workflow("")));
      await runEffect(writeSidecar(broken.id, "workflow.yaml", workflow("questions: slack\n")));
      await run("inbox.ask", contextFor(asking.id), { questions: [STORE, NAME] });
      await client.questions.answer(ChangeId.make(asking.id), [
        { id: 1, kind: "option", label: "A database" },
      ]);

      const overview = await client.questions.overview("q-over");
      const byId = new Map(overview.changes.map((one) => [one.id, one]));
      expect([...byId.keys()].sort()).toEqual(["Q-CORVI", "Q-HARNESS", "Q-NONE", "Q-UNREADABLE"]);
      expect(byId.get("Q-CORVI")!.mode).toBe("corvi");
      expect(byId.get("Q-HARNESS")!.mode).toBe("harness");
      // A workflow that does not parse says nothing, but it is there.
      expect(byId.get("Q-UNREADABLE")!.mode).toBe("harness");
      expect(byId.get("Q-NONE")!.mode).toBe("no-workflow");
      expect(byId.get("Q-CORVI")!.questions).toHaveLength(2);
      // One of the two is still open: the sidebar's count.
      expect(overview.open).toBe(1);

      // `*` is every workspace's, for a client that lists all changes together.
      const all = await client.questions.overview("*");
      expect(all.changes.map((one) => one.id)).toEqual(expect.arrayContaining(["Q-CORVI", "Q-OTHER"]));
    },
  );
});

test("a questions file that does not parse fails the read, and is never replaced by a write", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-BROKEN", workspace: "q-ws", state: "Ideation" }));
    const id = ChangeId.make(change.id);
    await runEffect(writeSidecar(change.id, QUESTIONS_FILE, "{ not json"));
    await expect(client.questions.list(id)).rejects.toMatchObject({ status: 500 });
    await expect(client.questions.ask(id, { questions: [STORE] })).rejects.toMatchObject({ status: 500 });
    const dir = await runEffect(currentDirOf(change.id));
    expect(await Bun.file(`${dir}/${QUESTIONS_FILE}`).text()).toBe("{ not json");
  });
});

test("the inbox tool is offered only to a change's pane whose questions go through Corvi", async () => {
  const role = { role: "change", changeId: "Q-TOOLS" } as const;
  expect(toolDefinitions(role).map((tool) => tool.name)).not.toContain("inbox");
  const tools = toolDefinitions(role, { questionsThroughCorvi: true });
  const inbox = tools.find((tool) => tool.name === "inbox")!;
  expect([...inbox.operations.keys()]).toEqual(["ask", "read", "questions", "withdraw"]);
  expect(inbox.description).toContain("never in the terminal");
  // A pane outside any change, and the orchestrator's, have nobody to ask for.
  expect(
    toolDefinitions({ role: "none" }, { questionsThroughCorvi: true }).map((tool) => tool.name),
  ).not.toContain("inbox");
  expect(
    toolDefinitions(
      { role: "orchestrator", workspace: "w", project: "p" },
      { questionsThroughCorvi: true },
    ).map((tool) => tool.name),
  ).not.toContain("inbox");
  // A call that names no operation says which there are, like every tool.
  const result = await callTool(inbox, {}, { env: {}, cwd: tmp });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("ask, read, questions, withdraw");
});

test("the server instructions say to ask through the inbox only where the inbox tool is offered", () => {
  // A harness shows the instructions at session start, before it loads the inbox tool.
  const change = { role: "change", changeId: "Q-TOOLS" } as const;
  const asked = serverInstructions(change, { questionsThroughCorvi: true });
  expect(asked).toContain(
    "Ask the user through the inbox tool (`inbox ask`, or `corvi inbox ask` in a shell)",
  );
  expect(asked).toContain("never in the terminal");
  expect(serverInstructions(change)).not.toContain("inbox");
  expect(serverInstructions({ role: "none" }, { questionsThroughCorvi: true })).not.toContain("inbox");
  expect(
    serverInstructions(
      { role: "orchestrator", workspace: "w", project: "p" },
      { questionsThroughCorvi: true },
    ),
  ).not.toContain("inbox");
});

test("an extension's long poll answers nothing yet for a pane that is not idle, without claiming", async () => {
  await withRuntimeConfig({ workspaces: [{ id: "q-ws", name: "Questions" }] }, async () => {
    const change = await runEffect(createChange({ id: "Q-NEXT", workspace: "q-ws", state: "Ideation" }));
    const context = contextFor(change.id);
    const id = ChangeId.make(change.id);
    await run("inbox.ask", context, { questions: [STORE] });
    await client.questions.answer(id, [{ id: 1, kind: "option", label: "A database" }]);

    // No terminal host knows this pane, so it is not known to sit at its prompt: the park runs
    // out, and the answer stays unread and untold for the agent's next tool call.
    const before = process.env.CORVI_INBOX_POLL_MS;
    process.env.CORVI_INBOX_POLL_MS = "50";
    try {
      const next = await run("inbox.next", context);
      expect(next.value).toEqual({ status: "none" });
      expect(next.human).toBe("none");
    } finally {
      if (before === undefined) delete process.env.CORVI_INBOX_POLL_MS;
      else process.env.CORVI_INBOX_POLL_MS = before;
    }
    expect(await inboxNoticeFor(operationNamed("change.show"), context)).toContain("1 unread answer");

    // Outside a Corvi pane there is no session to hand a notice to.
    await expect(run("inbox.next", contextFor(change.id, { CORVI_CHANGE_ID: change.id }))).rejects.toThrow(
      "CORVI_SESSION_ID is not set",
    );
    // It is the extensions' own: no tool offers it.
    const inbox = toolDefinitions(
      { role: "change", changeId: change.id },
      { questionsThroughCorvi: true },
    ).find((tool) => tool.name === "inbox")!;
    expect([...inbox.operations.keys()]).not.toContain("next");
  });
});
