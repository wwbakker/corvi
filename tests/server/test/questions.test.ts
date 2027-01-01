/** What an agent asks its user through Corvi, the answers, and how the agent hears of them. */
import { expect, test } from "bun:test";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentStandIn, openAgent } from "../src/agents.ts";
import { suite } from "../src/suite.ts";

const env: Record<string, string> = {};
const corvi = suite("suite-questions", {
  config: {
    workspaces: [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
    ],
  },
  env,
  before: async (root) => {
    await agentStandIn(root, "claude");
    await agentStandIn(root, "pi");
  },
});
const { api } = corvi;

const STORE = {
  question: "Where are they stored?",
  header: "Storage",
  options: [
    { label: "A file", description: "Easy to read.", recommended: true },
    { label: "A database", description: "Faster." },
  ],
};
const NAME = {
  question: "What is it called?",
  header: "Name",
  options: [
    { label: "inbox", description: "" },
    { label: "question", description: "", recommended: true },
  ],
};
const NOTICE = "Inbox: 1 unread answer from the user.";

const change = async (id: string, workspace = "alpha"): Promise<string> => {
  expect((await api.post("/api/changes", { id, state: "Ideation", workspace })).status).toBe(201);
  return `/api/changes/${id}`;
};
const ask = async (path: string, ...questions: object[]): Promise<void> => {
  expect((await api.post(`${path}/questions`, { questions })).status).toBe(201);
};
const choose = (id: number, label: string): object => ({ id, kind: "option", label });
const answer = (path: string, ...answers: object[]): ReturnType<typeof api.post> =>
  api.post(`${path}/questions/answers`, { answers });

const steps = (questions: string): string =>
  `label: Mine\n${questions}start: plan\nsteps:\n  - id: plan\n    label: Plan\nedges:\n  - from: plan\n`;

test("questions are numbered as they are asked, and kept in the change's folder", async () => {
  const path = await change("Q-1");
  expect((await api.get(`${path}/questions`)).body).toEqual({ questions: [], unread: 0 });
  const stream = await corvi.events();
  const before = stream.received.length;
  const asked = await api.post(`${path}/questions`, { questions: [STORE, { ...NAME, wait: true }] });
  expect(asked.status).toBe(201);
  expect(asked.body.questions).toMatchObject([
    { ...STORE, id: 1, state: "open" },
    { ...NAME, id: 2, state: "open", wait: true },
  ]);
  await stream.next(({ event }) => event === "questions", before);
  await ask(path, STORE);
  const { questions, unread } = (await api.get(`${path}/questions`)).body;
  expect(questions.map(({ id }: { id: number }) => id)).toEqual([1, 2, 3]);
  expect(unread).toBe(0);
  expect(await corvi.file("changes", "Q-1", "questions.json")).toBe(
    `${JSON.stringify({ questions, inbox: [] }, null, 2)}\n`,
  );
});

test("a question that offers no clear choice is refused, with everything asked beside it", async () => {
  const path = await change("Q-2");
  const [first, second] = STORE.options;
  for (const questions of [
    [],
    [NAME, { ...STORE, options: [{ ...first, recommended: false }, second] }],
    [NAME, { ...STORE, options: [first, { ...second, recommended: true }] }],
    [NAME, { ...STORE, options: [first] }],
    [NAME, { ...STORE, options: [first, { ...second, label: "A file" }] }],
    [NAME, { ...STORE, header: "Far too long a header" }],
    [NAME, { ...STORE, question: " " }],
    [NAME, NAME, NAME, NAME, NAME],
  ])
    expect((await api.post(`${path}/questions`, { questions })).status).toBe(400);
  expect((await api.get(`${path}/questions`)).body.questions).toEqual([]);
  expect((await api.post("/api/changes/NOPE/questions", { questions: [STORE] })).status).toBe(404);
});

test("only an answer that changes what the agent does reaches its inbox", async () => {
  const path = await change("Q-3");
  await ask(path, STORE, NAME, { ...STORE, wait: true });
  // It works on what it recommended, so a yes is no news; it stopped for the last one.
  const answered = await answer(path, choose(1, "A file"), choose(2, "inbox"), choose(3, "A file"));
  expect(answered.status).toBe(200);
  expect(answered.body.unread).toBe(2);
  expect(answered.body.questions.map(({ state }: { state: string }) => state)).toEqual([
    "answered",
    "answered",
    "answered",
  ]);
  expect(answered.body.questions[1].answer).toMatchObject({ kind: "option", label: "inbox" });
  expect((await api.get(`${path}/inbox`)).body).toEqual({ unread: 2 });
  const read = async (): Promise<unknown> => (await api.post(`${path}/inbox/read`)).body.items;
  expect(await read()).toMatchObject([
    { kind: "answer", question: { id: 2, answer: { label: "inbox" } } },
    { kind: "answer", question: { id: 3, answer: { label: "A file" } } },
  ]);
  // Reading takes them out, and a later change of mind comes in as a new one.
  expect(await read()).toEqual([]);
  const changed = await answer(path, { id: 1, kind: "text", text: " Both, for now " });
  expect(changed.body.unread).toBe(1);
  expect(changed.body.questions[0].answer).toMatchObject({ kind: "text", text: "Both, for now" });
  // Changed again before it was read: the agent hears the last word only.
  await answer(path, choose(1, "A database"));
  expect(await read()).toMatchObject([{ question: { id: 1, answer: { label: "A database" } } }]);
  // Back to what it works on now is no news, back to its first proposal is.
  expect((await answer(path, choose(1, "A database"))).body.unread).toBe(0);
  expect((await answer(path, choose(1, "A file"))).body.unread).toBe(1);
});

test("an answer that is taken back before the agent read it never reaches the agent", async () => {
  const path = await change("Q-BACK");
  await ask(path, STORE);
  expect((await answer(path, choose(1, "A database"))).body.unread).toBe(1);
  const back = await answer(path, choose(1, "A file"));
  expect(back.body.unread).toBe(0);
  expect(back.body.questions[0]).toMatchObject({ state: "answered", answer: { label: "A file" } });
  expect((await api.post(`${path}/inbox/read`)).body.items).toEqual([]);
});

test("answers sent together are taken together or not at all", async () => {
  const path = await change("Q-4");
  await ask(path, STORE, NAME);
  const good = choose(1, "A database");
  for (const wrong of [
    choose(2, "elsewhere"),
    { id: 2, kind: "text", text: "  " },
    { id: 2, kind: "shrug" },
    choose(1, "A file"),
  ])
    expect((await answer(path, good, wrong)).status).toBe(400);
  expect((await answer(path, good, choose(9, "inbox"))).status).toBe(404);
  expect((await answer(path)).status).toBe(400);
  const { questions, unread } = (await api.get(`${path}/questions`)).body;
  expect(questions.map(({ state }: { state: string }) => state)).toEqual(["open", "open"]);
  expect(unread).toBe(0);
});

test("a question can be withdrawn until it is answered", async () => {
  const path = await change("Q-5");
  await ask(path, STORE, NAME);
  const withdrawn = await api.post(`${path}/questions/1/withdraw`);
  expect([withdrawn.status, withdrawn.body.state]).toEqual([200, "withdrawn"]);
  expect((await answer(path, choose(1, "A file"))).status).toBe(400);
  await answer(path, choose(2, "inbox"));
  expect((await api.post(`${path}/questions/2/withdraw`)).status).toBe(400);
  expect((await api.post(`${path}/questions/9/withdraw`)).status).toBe(404);
  expect((await api.post(`${path}/questions/first/withdraw`)).status).toBe(400);
});

test("questions asked and answered at the same moment are all kept", async () => {
  const path = await change("Q-6");
  await Promise.all(Array.from({ length: 6 }, () => ask(path, NAME)));
  const { questions } = (await api.get(`${path}/questions`)).body;
  const numbers = questions.map(({ id }: { id: number }) => id);
  expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
  await Promise.all(numbers.map((id: number) => answer(path, choose(id, "inbox"))));
  expect((await api.get(`${path}/questions`)).body.unread).toBe(6);
});

test("a file edited by hand is read as it is, and one that does not read is never replaced", async () => {
  const path = await change("Q-7");
  await ask(path, STORE);
  const file = await corvi.json("changes", "Q-7", "questions.json");
  file.questions[0].question = "Edited by hand?";
  file.questions[0].id = 4;
  await corvi.write("changes/Q-7/questions.json", file);
  expect((await api.get(`${path}/questions`)).body.questions[0].question).toBe("Edited by hand?");
  expect((await api.post(`${path}/questions`, { questions: [NAME] })).body.questions[0].id).toBe(5);
  await corvi.write("changes/Q-7/questions.json", "{ not json");
  expect((await api.get(`${path}/questions`)).status).toBe(500);
  expect((await api.post(`${path}/questions`, { questions: [NAME] })).status).toBe(500);
  expect(await corvi.file("changes", "Q-7", "questions.json")).toBe("{ not json");
});

test("the overview has the active changes of a workspace, and says which can ask at all", async () => {
  const asking = await change("Q-B1", "beta");
  await corvi.write("changes/Q-B1/workflow.yaml", steps("questions: corvi\n"));
  await ask(asking, STORE, NAME);
  await answer(asking, choose(1, "A database"));
  await change("Q-B2", "beta");
  await corvi.write("changes/Q-B2/workflow.yaml", steps(""));
  await change("Q-B3", "beta");
  const finished = await change("Q-B4", "beta");
  expect((await api.post(`${finished}/cancel`, {})).status).toBe(200);
  const overview = (await api.get("/api/questions?workspace=beta")).body;
  expect(overview.open).toBe(1);
  const modes = overview.changes.map(({ id, mode }: { id: string; mode: string }) => [id, mode]);
  expect(modes.sort()).toEqual([
    ["Q-B1", "corvi"],
    ["Q-B2", "harness"],
    ["Q-B3", "no-workflow"],
  ]);
  const listed = overview.changes.find(({ id }: { id: string }) => id === "Q-B1");
  expect(listed.questions).toEqual((await api.get(`${asking}/questions`)).body.questions);
  const everywhere = (await api.get("/api/questions?workspace=*")).body.changes;
  const all = everywhere.map(({ id }: { id: string }) => id);
  expect(all).toContain("Q-B1");
  expect(all).toContain("Q-1");
  // One file that does not read hides that change's questions, not the page.
  expect(everywhere.find(({ id }: { id: string }) => id === "Q-7").questions).toEqual([]);
});

test("an agent that waits for news gets an answer once, and only when it sits at its prompt", async () => {
  const path = await change("Q-PI");
  await corvi.write("changes/Q-PI/workflow.yaml", steps("questions: corvi\nsubagents: none\n"));
  const agent = await openAgent(corvi.root(), api, "Q-PI", "harness:pi");
  const { sessionId, incarnation } = agent.session;
  const next = `${path}/inbox/next?session=${sessionId}&incarnation=${incarnation}`;
  await api.post(`${path}/questions`, { questions: [STORE], session: agent.session });
  const item = async (): Promise<{ notifiedAt?: string; readAt?: string }> =>
    (await corvi.json("changes", "Q-PI", "questions.json")).inbox.at(-1);
  expect((await agent.report("working", { name: "pi" })).status).toBe(200);

  const parked = api.get(next);
  let settled = false;
  void parked.then(() => (settled = true));
  await answer(path, choose(1, "A database"));
  // It works, so nothing is handed out: the call waits, also after the server has answered another.
  await api.get(`${path}/questions`);
  expect(await item()).not.toHaveProperty("notifiedAt");
  expect(settled).toBe(false);
  await agent.report("waiting", { name: "pi" });
  expect((await parked).body).toEqual({
    status: "notice",
    text: "Inbox: 1 unread answer from the user. Read it with `corvi inbox read`, or with the read operation of the Corvi inbox tool where you have it.",
  });
  expect(await item()).toHaveProperty("notifiedAt");
  expect(await item()).not.toHaveProperty("readAt");

  // The next call waits for the next answer, though the first is still unread.
  const again = api.get(next);
  await api.post(`${path}/inbox/read`);
  expect(await item()).toHaveProperty("readAt");
  await answer(path, { id: 1, kind: "text", text: "Both" });
  expect((await again).body.status).toBe("notice");
  for (const query of ["", "?incarnation=1", `?session=${sessionId}&incarnation=x`])
    expect((await api.get(`${path}/inbox/next${query}`)).status).toBe(400);
}, 60_000);

test("an agent that cannot wait for news is told in its terminal, once, when it is done", async () => {
  const path = await change("Q-CL");
  await corvi.write("changes/Q-CL/workflow.yaml", steps("questions: corvi\nsubagents: none\n"));
  const agent = await openAgent(corvi.root(), api, "Q-CL", "harness:claude");
  // Its pane says where its questions and its helpers go.
  expect(agent.environment).toMatchObject({ CORVI_QUESTIONS: "corvi", CORVI_SUBAGENTS: "none" });
  const item = async (): Promise<object> =>
    (await corvi.json("changes", "Q-CL", "questions.json")).inbox.at(-1);
  const notices = async (): Promise<number> => (await agent.typed()).split(NOTICE).length - 1;

  await api.post(`${path}/questions`, { questions: [STORE, NAME], session: agent.session });
  await agent.report("working", { name: "claude" });
  await answer(path, choose(1, "A database"));
  // A prompt of its own would take what is typed as its answer.
  await agent.report("waiting", { name: "claude", reason: "input", blocked: true });
  expect(await item()).not.toHaveProperty("notifiedAt");
  expect(await notices()).toBe(0);
  await agent.report("working", { name: "claude" });
  await agent.report("waiting", { name: "claude", reason: "done" });
  await until(notices, 1);
  expect(await item()).toHaveProperty("notifiedAt");

  // It settles again with the answer still unread, then a second one comes: told of that one only.
  await agent.report("working", { name: "claude" });
  await agent.report("waiting", { name: "claude", reason: "done" });
  await api.post(`${path}/inbox/read`);
  await answer(path, choose(2, "inbox"));
  await agent.report("working", { name: "claude" });
  await agent.report("waiting", { name: "claude", reason: "done" });
  await until(notices, 2);
}, 60_000);

test("an agent that was started before the setting changed is named, for it still asks the old way", async () => {
  const stale = async (): Promise<unknown> =>
    (await api.get("/api/questions?workspace=alpha")).body.changes.find(
      ({ id }: { id: string }) => id === "Q-CL",
    ).staleWindows;
  expect(await stale()).toBeUndefined();
  await corvi.write("changes/Q-CL/workflow.yaml", steps(""));
  expect(await stale()).toMatchObject([{ label: "Claude Code" }]);
});

test("asked and answered are in the log", async () => {
  const kinds = async (): Promise<string[]> =>
    (await api.get("/api/event-log?change=Q-3")).body.events
      .map((event: { kind: string }) => event.kind)
      .filter((kind: string) => kind.startsWith("question."));
  await waitFor("the log", async () => new Set(await kinds()).size === 2);
  expect(new Set(await kinds())).toEqual(new Set(["question.answered", "question.asked"]));
});

test("a wait for news ends by itself, and claims nothing for a terminal that is not there", async () => {
  env.CORVI_INBOX_POLL_MS = "50";
  await corvi.restart();
  const path = await change("Q-END");
  await ask(path, STORE);
  await answer(path, choose(1, "A database"));
  const next = await api.get(`${path}/inbox/next?session=w-none&incarnation=1`);
  expect([next.status, next.body]).toEqual([200, { status: "none" }]);
  expect((await corvi.json("changes", "Q-END", "questions.json")).inbox[0]).not.toHaveProperty("notifiedAt");
}, 60_000);
