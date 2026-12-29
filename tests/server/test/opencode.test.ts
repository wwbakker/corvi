/** Corvi's plugin and the commands it starts opencode with, against the opencode that is installed: nothing types the
 * interface for plugins that they use, so a version that changes it is noticed here. Skipped where there is none.
 *
 * opencode has a home, configuration and database of its own here, and only the model that this test plays: a run that
 * falls back to another one fails, and reaches nobody. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import { suite } from "../src/suite.ts";
import { shellEnv, windowsOf } from "../src/terminals.ts";

const opencode = Bun.which("opencode");
const withOpencode = test.skipIf(opencode === null);

/** What the model was asked, as far as it is read here. */
type Asked = {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
};
const asked: Asked[] = [];
const lastOf = ({ messages }: Asked): string => JSON.stringify(messages.at(-1)?.content);
/** The turn that this message began. opencode also asks for a title, with no tools. */
const askedWith = (text: string): Asked | undefined =>
  asked.find((one) => one.tools !== undefined && lastOf(one).includes(text));

const QUESTION = {
  question: "Which store?",
  header: "Store",
  options: [
    { label: "SQLite", description: "", recommended: true },
    { label: "Files", description: "" },
  ],
};
/** What the model does: at the start of the workflow it asks the user something with Corvi's tool, and else it is
 * satisfied. */
const played = (body: Asked): Response => {
  const isAsking = body.tools !== undefined && lastOf(body).includes("follows a Corvi workflow");
  const input = JSON.stringify({ operation: "ask", questions: [QUESTION] });
  const call = {
    index: 0,
    id: "call-1",
    type: "function",
    function: { name: "corvi_inbox", arguments: input },
  };
  return streamed(
    isAsking ? { tool_calls: [call] } : { content: "Looks good. Ship it." },
    isAsking ? "tool_calls" : "stop",
  );
};
/** An answer of the model, in the pieces that it streams. */
const streamed = (delta: object, reason: string): Response => {
  const piece = (part: object, finish: string | null): string => {
    const choices = [{ index: 0, delta: part, finish_reason: finish }];
    return `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fake", choices })}\n\n`;
  };
  return new Response(`${piece({ role: "assistant", ...delta }, null)}${piece({}, reason)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as Asked) : undefined;
    // opencode may also ask for the list of models.
    if (body?.messages === undefined) return new Response("not here", { status: 404 });
    asked.push(body);
    return played(body);
  },
});
afterAll(() => model.stop(true));

const corvi = suite("suite-opencode", {
  env: shellEnv,
  before: async (root) => {
    // opencode does not make the folder of its database.
    for (const folder of ["bin", "opencode"]) await mkdir(join(root, folder), { recursive: true });
    if (opencode !== null) await symlink(opencode, join(root, "bin", "opencode"));
    const settings = join(root, "home", ".config", "opencode");
    await mkdir(join(settings, "plugin"), { recursive: true });
    await symlink(resolve("integrations/opencode/src/index.ts"), join(settings, "plugin", "corvi.ts"));
    // Where the server looks for it.
    await symlink(join(settings, "plugin"), join(root, "opencode-plugins"));
    const limit = { context: 100_000, output: 1000 };
    const provider = {
      npm: "@ai-sdk/openai-compatible",
      name: "Fake",
      options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "none" },
      models: { fake: { name: "Fake", limit }, other: { name: "Other", limit } },
    };
    await writeFile(
      join(settings, "opencode.json"),
      JSON.stringify({ autoupdate: false, enabled_providers: ["fake"], provider: { fake: provider } }),
    );
    const workspace = join(root, "workspaces", "default");
    for (const [path, text] of [
      ["subagents/checker.subagent.md", "label: Checker\nharness: opencode\nmodel: fake/fake\n---\n{prompt}"],
      [
        "harnesses/other.harness.md",
        "label: Other\nbasedOnHarnessProfile: opencode\nmodel: fake/other\n---\nNotes.",
      ],
      [
        "mine.workflow.yaml",
        `label: Mine\nquestions: corvi\nsubagents: corvi\nstart: fix\nsteps:\n  - { id: fix, label: Fix, instructions: Fix it }\nedges: []`,
      ],
    ] as const) {
      await mkdir(join(workspace, path, ".."), { recursive: true });
      await writeFile(join(workspace, path), path.endsWith(".md") ? `---\n${text}\n` : text);
    }
  },
});
const { api } = corvi;

const change = async (id: string, more: object = {}): Promise<string> => {
  const made = await api.post("/api/changes", { id, title: `About ${id}`, state: "Ideation", ...more });
  expect(made.status).toBe(201);
  return `/api/changes/${id}`;
};

withOpencode(
  "a subagent takes the message, and its reply comes back",
  async () => {
    const path = await change("SUBAGENT");
    const made = await api.post(`${path}/subagents`, { profile: "checker", prompt: "Review it" });
    expect([made.status, made.body.error]).toEqual([201, undefined]);
    const { id } = made.body;
    const result = async (): Promise<string | undefined> =>
      (await api.get(`${path}/subagents/${id}/result?turn=1`)).body?.body;
    await waitFor("the reply", async () => (await result()) !== undefined, budget(40_000));
    expect(await result()).toBe("Looks good. Ship it.");
    expect(askedWith("Review it")?.model).toBe("fake");
    // It is this conversation that opencode shows, not its first screen.
    const windows = windowsOf(api, "changes/SUBAGENT");
    await waitFor(
      "the message on the screen",
      async () => (await windows.shown(made.body.paneId)).includes("Review it"),
      budget(10_000),
    );
  },
  90_000,
);

withOpencode(
  "a window has the model, the prompt and the tools that Corvi gives it, and hears of an answer",
  async () => {
    const path = await change("WINDOW", {
      userHarnessProfile: "workspace:harnesses/other",
      workflow: "workspace:mine",
      startAgent: true,
    });
    const windows = windowsOf(api, "changes/WINDOW");
    const isDone = async (): Promise<boolean> =>
      (await windows.list()).some((one) => one.attentionReason === "done");
    await waitFor("the end of its first turn", isDone, budget(40_000));
    // Its own prompt runs on the model of the profile too, and not on one that opencode chose while it was loading.
    expect(askedWith("follows a Corvi workflow")?.model).toBe("other");
    const tools = askedWith("follows a Corvi workflow")?.tools?.map((tool) => tool.function.name) ?? [];
    expect(tools).toContain("read");
    expect(tools.some((name) => name.includes("inbox"))).toBe(true);
    // Corvi asks the questions and starts the subagents.
    expect(tools).not.toContain("question");
    expect(tools).not.toContain("subagent");

    expect((await api.get(`${path}/questions`)).body.questions).toMatchObject([{ question: "Which store?" }]);
    // Another than it went on with: the one it recommends would be no news.
    const answers = [{ id: 1, kind: "option", label: "Files" }];
    expect((await api.post(`${path}/questions/answers`, { answers })).status).toBe(200);
    await waitFor("the notice", async () => askedWith("unread answer") !== undefined, budget(40_000));
    // In the session with the user's prompt, so that who asked reads the answer.
    expect(JSON.stringify(askedWith("unread answer")?.messages)).toContain("workflow");
  },
  120_000,
);
