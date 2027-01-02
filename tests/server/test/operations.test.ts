/** Every operation of the `corvi` command and of its MCP server, once, by an agent's whole day in one
 * change; and the texts agents learn them from. What each does in detail is in the subject's own file. */
import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { until } from "@corvi/test-support/wait";
import { corviIn, mcpIn } from "../src/cli.ts";
import { repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";
import { agentIn, shellEnv, standInAgents, windowsOf } from "../src/terminals.ts";

const corvi = suite("suite-operations", {
  env: { ...shellEnv, CORVI_SUBAGENT_POLL_MS: "500", CORVI_ORCHESTRATOR_AWAIT_MS: "300" },
  config: {
    workspaces: [
      {
        id: "main",
        name: "Main",
        settings: { orchestratorMaxActive: 5 },
      },
      { id: "other", name: "Other" },
    ],
    harnessProfileDefaults: { user: "harness:pi" },
  },
  before: async (root) => {
    await standInAgents(root);
    const files: Record<string, string> = {
      "lint.script.md": "---\nlabel: Lint\n---\ntrue\n",
      "check.script.md": "---\nlabel: Check\ntarget: new\nnotify: true\nkeepOpen: false\n---\ntrue\n",
      "ask.prompt.md": "---\nlabel: Ask\n---\nHow is {id}?\n",
      "checker.subagent.md": "---\nlabel: Checker\nharness: pi\n---\nCheck.\n",
    };
    for (const [name, text] of Object.entries(files))
      await Bun.write(join(root, "workspaces", "main", name), text);
  },
});
const { api } = corvi;
const run = corviIn(() => corvi.root());

/** The operations by their words on the command line: `repository add` of `change` is `change repository add`. */
const used = new Set<string>();
let known: readonly string[] = [];
const noted = (args: readonly string[]): void => {
  const words = args.join(" ");
  // The longest that fits: `project schedule run` is not `project`.
  const [name] = known
    .filter((one) => words === one || words.startsWith(`${one} `))
    .sort((a, b) => b.length - a.length);
  if (name === undefined) throw new Error(`no such operation: ${words}`);
  used.add(name);
};
type Options = Parameters<typeof run>[1];
/** Run a command about the change, that has to succeed. */
const said = async (args: readonly string[], options: Options = {}): Promise<string> => {
  noted(args);
  const { code, out, err } = await run(["--change", "OP-1", ...args], options);
  expect([args, code, code === 0 ? "" : err]).toEqual([args, 0, ""]);
  return out;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (args: readonly string[], options: Options = {}): Promise<any> =>
  JSON.parse(await said([...args, "--json"], options));

const GROUPS = [
  "change",
  "workflow",
  "script",
  "prompt",
  "terminal",
  "subagent",
  "checks",
  "setup",
  "harness",
];
const MORE = ["workspace", "feedback", "inbox", "orchestrator", "project", "events", "status"];
/** The commands a group's help lists. */
const commandsIn = (group: string, help: string): string[] =>
  group === "status"
    ? ["status"]
    : help
        .split("\n")
        .slice(4)
        .flatMap(
          (line) => /^ {2}((?:[a-z][a-z-]*)(?: [a-z][a-z-]*)*)(?: {2,}| [<[-]|$)/.exec(line)?.[1] ?? [],
        )
        .map((words) => `${group} ${words}`);

let shop = "";
let helps: Record<string, string> = {};
beforeAll(async () => {
  shop = await repositoryWithRemote(corvi.root(), "shop");
  await api.post("/api/projects", { title: "Shop", repositories: [shop] });
  helps = Object.fromEntries(
    await Promise.all(
      ["", ...GROUPS, ...MORE].map(async (group) => {
        const args = group === "" ? ["--help"] : [group, "--help"];
        return [group === "" ? "corvi" : group, (await run(args)).out] as const;
      }),
    ),
  );
  known = [...GROUPS, ...MORE].flatMap((group) => {
    const text = helps[group] ?? "";
    const end = text.search(/\n\n(?! {2}[a-z])/);
    return commandsIn(group, text.slice(0, text.indexOf("\n\n", end === -1 ? 0 : text.indexOf("\n  "))));
  });
});

/** Compare a text with the file it is kept in, or write that file: `CORVI_SUITE_WRITE=1`. */
const kept = async (name: string, text: string): Promise<void> => {
  const path = join(import.meta.dirname, "..", "expected", name);
  if (process.env.CORVI_SUITE_WRITE) await Bun.write(path, text);
  expect(text).toBe(await Bun.file(path).text());
};

test("the help says what it said", async () => {
  await kept(
    "help.txt",
    Object.entries(helps)
      .map(([group, text]) => `=== ${group}\n${text}`)
      .join("\n"),
  );
});

test("the tools of each kind of pane are described as they were", async () => {
  const project = { CORVI_PROJECT_ID: "shop", CORVI_PROJECT_WORKSPACE: "main" };
  const panes = {
    change: { CORVI_CHANGE_ID: "OP-1", CORVI_QUESTIONS: "corvi" },
    project,
    none: {},
  };
  const answers: Record<string, unknown> = {};
  for (const [name, env] of Object.entries(panes)) {
    const mcp = mcpIn(corvi.root(), { env });
    const { instructions } = (await mcp.initialize()).result;
    const { tools } = (await mcp.request("tools/list", {})).result;
    answers[name] = {
      instructions,
      tools,
    };
    await mcp.end();
  }
  await kept("mcp-tools.json", `${JSON.stringify(answers, null, 2).replaceAll(corvi.root(), "<root>")}\n`);
});

// The ones about one subject each do not wait for one another: every command starts a program.
test("a change is made, seen and moved", async () => {
  await said(["change", "create", "OP-1", "--title", "A day", "--repositories", shop]);
  expect((await json(["change", "show"])).title).toBe("A day");
  expect(JSON.stringify(await json(["change", "list"]))).toContain("OP-1");
  await said(["change", "start"]);
  const other = await repository(corvi.root(), "other");
  await said(["change", "repository", "add", other, "--location", "original", "--branch", "current"]);
  expect(await said(["change", "repository", "list"])).toContain("other");
  await said(["change", "repository", "remove", "other"]);
});

test.concurrent("its workflow is attached, changed, followed, and taken off", async () => {
  expect(await said(["workflow", "library"])).toContain("feature");
  await said(["workflow", "attach", "feature"]);
  expect(await said(["workflow", "export"])).toContain("steps:");
  const text =
    "label: Small\nstart: a\nsteps:\n  - { id: a, label: One }\n  - { id: b, label: Two }\nedges:\n  - { from: a, to: b }\n";
  await said(["workflow", "import"], { input: text });
  expect(await said(["workflow", "step"])).toContain("One");
  await said(["workflow", "add", "human-review", "--after", "a"]);
  const { steps } = await json(["workflow", "show"]);
  expect(steps.map(({ id }: { id: string }) => id)).toContain("human-review");
  await said(["workflow", "remove", "human-review"]);
  await said(["workflow", "connect", "b", "a"]);
  await said(["workflow", "disconnect", "b", "a"]);
  await said(["workflow", "instructions", "--step", "b"], { input: "Do it well.\n" });
  await said(["workflow", "halt", "b", "on"]);
  await said(["workflow", "jump", "a"]);
  await said(["workflow", "done", "It is planned"]);
  expect(await said(["workflow", "proceed"])).toContain("Do it well.");
  expect(await said(["workflow", "await", "--wait-seconds", "0"])).toContain("Do it well.");
  await said(["workflow", "off"]);
  await said(["workflow", "on"]);
  await said(["workflow", "save-as", "mine", "--scope", "workspace"]);
  expect(await said(["setup", "workflow-templates", "list"])).toContain("mine");
  await said(["workflow", "save-as", "a-step", "--scope", "workspace", "--step", "b"]);
  expect(await said(["setup", "workflow-steps", "list"])).toContain("a-step");
  await said(["workflow", "detach", "--force"]);
});

test.concurrent("scripts and prompts are listed and run, and terminals are read", async () => {
  expect(await said(["script", "list"])).toContain("Lint");
  expect(await said(["script", "files"])).toContain("workspace:lint");
  await said(["script", "run", "workspace:lint"]);
  await said(["script", "run", "workspace:check"]);
  const { list } = windowsOf(api, "changes/OP-1");
  await until(async () => (await list()).length > 0, true);
  expect(await said(["prompt", "list"])).toContain("Ask");
  expect(await said(["prompt", "files"])).toContain("workspace:ask");
  const agent = { harnessProfile: "harness:pi", directory: "change" };
  const { window } = (await api.post("/api/changes/OP-1/harness-window", agent)).body;
  const { typed } = await agentIn(corvi.root(), "pi", window);
  await said(["prompt", "run", "workspace:ask", "--window", window]);
  await until(async () => (await typed()).includes("How is OP-1?"), true);
  const windows = await json(["terminal", "list"]);
  expect(JSON.stringify(windows)).toContain(window);
  await said(["terminal", "screen", "--lines", "5"]);
});

test.concurrent("what an agent can be started with is listed", async () => {
  expect(await said(["harness", "list"])).toContain("pi");
  expect(await said(["harness", "profile", "list"])).toContain("harness:pi");
  expect(await said(["harness", "profile", "show", "harness:pi"])).toContain("pi");
  expect(await said(["subagent", "profile", "list"])).toContain("Checker");
  expect(await said(["workspace", "list"])).toContain("Main");
});

test.concurrent("a subagent is made, asked, and answers", async () => {
  const made = await json(["subagent", "create", "workspace:checker", "--prompt", "Look"]);
  const id = made.id ?? made.instance?.id;
  expect(id).toBeString();
  expect(await said(["subagent", "list"])).toContain(id);
  const { paneId } = await json(["subagent", "show", id]);
  const agent = await agentIn(corvi.root(), "pi", paneId);
  const pane = {
    env: {
      CORVI_SESSION_ID: agent.env.CORVI_SESSION_ID ?? "",
      CORVI_SESSION_INCARNATION: agent.env.CORVI_SESSION_INCARNATION ?? "",
    },
  };
  await said(["status", "working"], pane);
  expect(JSON.stringify(await json(["subagent", "next", id]))).toContain("Look");
  await said(["subagent", "turn", id, "Seen it", "--in-reply-to", "1"]);
  expect(await said(["subagent", "await", id, "--turn", "1"])).toContain("Seen it");
  expect(await said(["subagent", "result", id])).toContain("Seen it");
  await said(["subagent", "send", id, "And now?"]);
  await said(["subagent", "screen", id]);
  await said(["subagent", "close", id]);
  await said(["subagent", "open", id]);
  await said(["subagent", "close", id]);
});

test.concurrent("feedback is written down, sorted out, and becomes a change", async () => {
  const one = (await json(["feedback", "create", "It is slow", "--kind", "issue", "--tags", "speed"])).id;
  const two = (await json(["feedback", "create", "It is slow too"])).id;
  await said(["feedback", "update", one, "--details", "Very.", "--project", "shop"]);
  expect(await said(["feedback", "get", one])).toContain("project=shop");
  const three = (await json(["feedback", "create", "It waits", "--waits-for", "OP-1", "--waits-for", two]))
    .id;
  expect(await said(["feedback", "get", three])).toContain(`waits for: ${two} "It is slow too" is open`);
  expect(await said(["feedback", "list", "--search", "waits"])).toContain(`(waits for OP-1, ${two})`);
  await said(["feedback", "update", three, "--waits-for", ""]);
  expect(await said(["feedback", "get", three])).not.toContain("waits for:");
  await said(["feedback", "comment", one, "Since when?"]);
  await said(["feedback", "merge", one, two]);
  expect(await said(["feedback", "get", one])).toContain("Since when?");
  expect(await said(["feedback", "list", "--search", "slow", "--status", "open"])).toContain(one);
  await said(["feedback", "set-status", two, "dismissed", "--note", "The same"]);
  await said(["feedback", "delete", two]);
  // Who gives something up hears which entries wait for it.
  const four = (await json(["feedback", "create", "To be given up"])).id;
  expect(await said(["feedback", "set-status", four, "dismissed"])).not.toContain("stuck");
  await said(["feedback", "set-status", four, "open"]);
  await said(["feedback", "update", three, "--waits-for", four]);
  const stuck = `stuck now, for they wait for it: ${three}.`;
  expect(await said(["feedback", "set-status", four, "dismissed"])).toContain(stuck);
  expect(await said(["feedback", "delete", four])).toContain(stuck);
  await said(["feedback", "convert", one]);
  expect(JSON.stringify((await api.get("/api/changes")).body)).toContain("It is slow");
});

test.concurrent("questions are asked, answered, read and taken back", async () => {
  const question = {
    question: "Which store?",
    header: "Store",
    options: [
      { label: "SQLite", description: "One file.", recommended: true },
      { label: "Postgres", description: "A server." },
    ],
  };
  await said(["inbox", "ask"], { input: JSON.stringify([question, { ...question, header: "Other" }]) });
  expect(await said(["inbox", "questions"])).toContain("Which store?");
  const answers = [{ id: 1, kind: "option", label: "Postgres" }];
  expect((await api.post("/api/changes/OP-1/questions/answers", { answers })).status).toBe(200);
  // Whatever command comes next says that there is one.
  const noticed = await run(["--change", "OP-1", "change", "show"], {
    env: { CORVI_CHANGE_ID: "OP-1", CORVI_QUESTIONS: "corvi" },
  });
  expect(noticed.out + noticed.err).toContain("inbox read");
  const first = await said(["inbox", "read"]);
  expect(first).toContain("the user's answer: Postgres");
  expect(first).not.toContain("you were working on:");
  // Back to the recommendation: what changes is said, or it would look as if nothing did.
  const back = { answers: [{ id: 1, kind: "option", label: "SQLite" }] };
  expect((await api.post("/api/changes/OP-1/questions/answers", back)).status).toBe(200);
  expect(await said(["inbox", "read"])).toContain(
    "you recommended: SQLite\n  you were working on: Postgres\n  the user's answer: SQLite",
  );
  await said(["inbox", "withdraw", "2"]);
});

test.concurrent("a project has its schedules and its queue", async () => {
  await said(["project", "create", "Second", "--about", "More."]);
  expect(await said(["project", "list"])).toContain("Second");
  expect(await said(["project", "show", "shop"])).toContain(join(corvi.root(), "projects"));
  // The user makes a schedule in the window, and only they can approve what it runs.
  await corvi.write("projects/main/shop/tidy.prompt.md", "---\nlabel: Tidy\n---\nTidy up.\n");
  const target = { kind: "prompt", key: "project:tidy" };
  const made = await api.post("/api/projects/shop/schedules", { title: "Tidy", cron: "0 0 1 1 *", target });
  expect(await said(["project", "schedule", "list", "shop"])).toContain("needs the user's approval");
  const schedule = ["project", "schedule", "run", "tidy", "--project", "shop"];
  expect((await run(schedule)).code).not.toBe(0);
  const revision = made.body.contentRevision;
  await api.post("/api/projects/shop/schedule-approvals", { target, revision });
  await said(schedule);

  // Its agent can choose what a change is made with.
  await corvi.write(
    "projects/main/shop/quick.harness.md",
    "---\nlabel: Quick\nharness: claude\nmodel: small\neffort: low\n---\n",
  );
  const pane = { env: { CORVI_PROJECT_ID: "shop", CORVI_PROJECT_WORKSPACE: "main" } };
  const listed = await run(["harness", "profile", "list"], pane);
  expect([listed.code, listed.out]).toEqual([
    0,
    expect.stringContaining("project:quick\tclaude\tQuick\t(model: small, effort: low)"),
  ]);
  const one = await run(["harness", "profile", "show", "quick"], pane);
  expect([one.code, one.out]).toEqual([
    0,
    expect.stringContaining("Quick\tclaude\t(model: small, effort: low)"),
  ]);
  // Pi's has a resolved view, and says the same of itself.
  await corvi.write(
    "projects/main/shop/deep.harness.md",
    "---\nlabel: Deep\nharness: pi\nmodel: some/large\neffort: high\n---\n",
  );
  const deep = await run(["harness", "profile", "show", "deep"], pane);
  expect([deep.code, deep.out]).toEqual([
    0,
    expect.stringContaining("Deep\tpi\t(model: some/large, effort: high)"),
  ]);
  expect(deep.out).toContain("chain: deep");
  expect((await run(["harness", "profile", "show", "slow"], pane)).code).toBe(4);
  // A change that is named goes before the pane's project, and OP-1 is of none.
  const ofChange = await run(["--change", "OP-1", "harness", "profile", "list"], pane);
  expect([ofChange.code, ofChange.out]).toEqual([0, expect.stringContaining("harness:pi")]);
  expect(ofChange.out).not.toContain("project:");

  const repositories = [{ path: shop, location: "new", branch: { kind: "change" } }];
  const { id } = (await api.post("/api/feedback", { description: "Pick me", repositories })).body;
  await api.patch(`/api/feedback/${id}`, { pickup: { workflow: "feature" } });
  const about = ["--project", "shop"];
  expect(await said(["orchestrator", "queue", ...about])).toMatch(/\tcan start\t.*Pick me/);
  await api.patch(`/api/feedback/${id}`, { waitsFor: ["OP-1"] });
  expect(await said(["orchestrator", "queue", ...about])).toMatch(
    /\twaits for OP-1 "A day" is not comp.*Pick me/,
  );
  expect(await said(["orchestrator", "status", ...about])).toContain("1 queued, 1 of them waiting for other");
  expect((await run(["orchestrator", "start", id, ...about])).code).toBe(4);
  await api.patch(`/api/feedback/${id}`, { waitsFor: [] });
  await said(["orchestrator", "start", id, ...about]);
  expect(await said(["orchestrator", "status", ...about])).toContain("Pick me");
  noted(["orchestrator", "await"]);
  expect((await run(["orchestrator", "await", ...about])).code).toBeOneOf([0, 6]);
});

test("a trial is scored", async () => {
  const names = ["--benchmark", "efforts", "--task", "login", "--approach", "high"];
  await said(["change", "create", "OP-TRIAL", "--title", "Login", ...names]);
  noted(["change", "score"]);
  expect((await run(["--change", "OP-TRIAL", "change", "score", "7"])).code).toBe(0);
});

test("what happened is all in the events, and then the change ends", async () => {
  await api.post("/api/changes", { id: "OP-2" });
  noted(["change", "complete"]);
  noted(["change", "cancel"]);
  const cancel = ["--change", "OP-2", "change", "cancel", "--force"];
  const plain = await run(cancel);
  expect([plain.code, plain.out.includes("stuck")]).toEqual([0, false]);
  expect((await api.post("/api/changes/OP-2/reopen")).status).toBe(200);
  noted(["change", "deactivate"]);
  noted(["change", "activate"]);
  expect((await run(["--change", "OP-2", "change", "deactivate"])).out).toStartWith("made OP-2 inactive");
  expect(await said(["change", "list"])).not.toContain("OP-2\t");
  expect(await said(["change", "list", "--state", "Inactive"])).toContain("OP-2\tInactive\t");
  expect((await run(["--change", "OP-2", "change", "activate"])).out).toStartWith("activated OP-2");
  const waiting = (await json(["feedback", "create", "After that", "--waits-for", "OP-2"])).id;
  await api.post("/api/projects?workspace=other", { title: "There" });
  const draft = { description: "There too", project: "there", waitsFor: ["OP-2"] };
  const there = (await api.post("/api/feedback?workspace=other", draft)).body.id;
  expect((await run(cancel)).out).toContain(`stuck now, for they wait for it: ${waiting}, ${there}.`);
  expect((await api.post("/api/changes/OP-2/reopen")).status).toBe(200);
  expect((await run(["--change", "OP-2", "change", "complete", "--force"])).code).toBe(0);
  const { list } = windowsOf(api, "changes/OP-1");
  for (const { id } of await list())
    await api.post("/api/changes/OP-1/terminal/windows", { action: "kill", window: id });
  const kinds = async (): Promise<string[]> => {
    const events = await json(["events", "list", "--everything", "--limit", "500"]);
    return (events.events ?? events).map((event: { kind: string }) => event.kind);
  };
  const expected = [
    ...["subagent.created", "subagent.replied", "terminal.opened", "terminal.ended"],
    ...["script.ended", "change.created", "change.started", "change.completed", "change.cancelled"],
    ...["change.reopened", "change.deactivated", "change.activated", "workflow.step", "workflow.halted"],
    ...["question.asked", "question.answered"],
    ...["feedback.created", "feedback.converted", "schedule.started", "server.started"],
  ];
  // Of the terminals that were closed just now it is written a moment later.
  const missing = async (): Promise<string[]> => {
    const seen = await kinds();
    return expected.filter((kind) => !seen.includes(kind));
  };
  await until(missing, []);
});

test("no operation is left out", () => {
  // What needs GitHub, and the long poll of an agent's own extension, are in the tests of review threads and questions.
  expect(known.filter((name) => !used.has(name))).toEqual([
    "change review-threads",
    "checks await",
    "inbox next",
  ]);
});
