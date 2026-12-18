/**
 * Corvi's opencode plugin and subagent launch against the opencode that is installed: no stable
 * package types the plugin API they use, so a release that changes it is noticed here. Skipped
 * where opencode is not installed.
 *
 * opencode runs with its own home, configuration and database, on a model this test serves and a
 * `corvi` that records its calls. Only that model's provider is enabled: a run that falls back to
 * another model fails here, rather than reaching opencode's hosted one.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { opencode } from "@corvi/opencode-harness/node";
import { budget, waitFor } from "@corvi/test-support/wait";
import { testTempDir } from "../helpers.ts";

const PLUGIN = resolve("integrations/opencode/src/index.ts");
const SESSION = "ses_corvicontract1";

const NOTICE = "Inbox: 1 unread answer";

/** What the model was asked: the fields read here. */
type ModelRequest = {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
};

let root = "";
const requests: ModelRequest[] = [];
let model: ReturnType<typeof Bun.serve> | undefined;

/** One streamed chat completion that says `text`. */
const completion = (text: string): Response => {
  const chunk = (delta: unknown, finish: string | null): string =>
    `data: ${JSON.stringify({
      id: "c",
      object: "chat.completion.chunk",
      created: 1,
      model: "fake",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
};

const calls = async (dir: string): Promise<readonly string[]> =>
  (await readFile(join(dir, "calls"), "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/** `corvi` for this test: it records its arguments, hands out one message to a subagent and, once a
 * turn is done, one inbox notice, and then has none. */
const CORVI = `#!/bin/sh
echo "$*" >> "$CONTRACT_ROOT/calls"
case "$1 $2" in
  "subagent next")
    if mkdir "$CONTRACT_ROOT/given" 2>/dev/null; then
      echo '{"status":"message","message":{"number":1,"body":"Review it"}}'
    else
      sleep 1; echo '{"status":"none"}'
    fi ;;
  "inbox next")
    if grep -q -- '--reason done' "$CONTRACT_ROOT/calls" && mkdir "$CONTRACT_ROOT/given" 2>/dev/null; then
      echo '{"status":"notice","text":"${NOTICE}"}'
    else
      sleep 1; echo '{"status":"none"}'
    fi ;;
  *) echo '{}' ;;
esac
`;

beforeAll(async () => {
  root = await testTempDir("opencode-contract");
  model = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      // Only chat completions are served; opencode may also list the models.
      const asked =
        request.method === "POST"
          ? ((await request.json().catch(() => undefined)) as ModelRequest | undefined)
          : undefined;
      if (asked?.messages === undefined) return new Response("not served here", { status: 404 });
      requests.push(asked);
      // The notice's run fails, so the test sees a failed run as well.
      return JSON.stringify(asked.messages.at(-1)?.content).includes(NOTICE)
        ? Response.json({ error: { message: "quota exceeded" } }, { status: 400 })
        : completion("Looks good. Ship it.");
    },
  });
  for (const dir of ["bin", "config/opencode/plugin"]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "bin", "corvi"), CORVI);
  await chmod(join(root, "bin", "corvi"), 0o755);
  await symlink(PLUGIN, join(root, "config/opencode/plugin/corvi.ts"));
  await writeFile(
    join(root, "config/opencode/opencode.json"),
    JSON.stringify({
      autoupdate: false,
      enabled_providers: ["fake"],
      provider: {
        fake: {
          npm: "@ai-sdk/openai-compatible",
          name: "Fake",
          options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "none" },
          models: {
            fake: { name: "Fake", limit: { context: 100_000, output: 1000 } },
            other: { name: "Other", limit: { context: 100_000, output: 1000 } },
          },
        },
      },
    }),
  );
});

afterAll(async () => {
  await model?.stop(true);
  if (root !== "") await rm(root, { recursive: true, force: true });
});

/** Run `command` as a pane of its own, with its own home and database under `name`, do `work`, and
 * close it as Corvi closes a window. */
const inPane = async (
  name: string,
  command: (cwd: string) => readonly string[],
  variables: Readonly<Record<string, string>>,
  work: (pane: { readonly dir: string; readonly screen: () => string }) => Promise<void>,
): Promise<void> => {
  const dir = join(root, name);
  const cwd = join(dir, "work");
  await mkdir(cwd, { recursive: true });
  await mkdir(join(dir, "home"));
  let screen = "";
  const pane = Bun.spawn([...command(cwd)], {
    cwd,
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      TERM: "xterm-256color",
      HOME: join(dir, "home"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(dir, "data"),
      XDG_STATE_HOME: join(dir, "state"),
      XDG_CACHE_HOME: join(dir, "cache"),
      OPENCODE_DB: join(dir, "opencode.db"),
      CONTRACT_ROOT: dir,
      CORVI_SESSION_ID: "w-contract",
      CORVI_LOG: join(dir, "log"),
      ...variables,
    },
    terminal: {
      cols: 120,
      rows: 40,
      data: (_terminal, data) => {
        screen += new TextDecoder().decode(data);
      },
    },
  });
  try {
    await work({ dir, screen: () => screen });
    expect(await readFile(join(dir, "log"), "utf8").catch(() => "")).toBe("");
  } finally {
    pane.kill("SIGHUP");
    await pane.exited;
  }
  await waitFor("the cleared status", async () => (await calls(dir)).includes("status clear"), budget(5000));
};

const withOpencode = test.skipIf(Bun.which("opencode") === null);

withOpencode(
  "a subagent's opencode loads the plugin, runs the relayed message and reports",
  () =>
    inPane(
      "subagent",
      (cwd) => {
        const launch = opencode.subagent.launch({
          sessionId: SESSION,
          label: "Reviewer",
          cwd,
          model: "fake/fake",
        });
        return [launch.command, ...launch.args];
      },
      { CORVI_SUBAGENT_ID: "reviewer-1" },
      async ({ dir, screen }) => {
        const turn = "subagent turn --subagent reviewer-1";
        await waitFor(
          "the relayed turn",
          async () => (await calls(dir)).some((call) => call.startsWith(turn)),
          budget(40_000),
        );
        const done = `status waiting --reason done --name opencode --session-name Reviewer --agent-session ${SESSION} --message Looks good.`;
        await waitFor("the done status", async () => (await calls(dir)).includes(done), budget(10_000));
        const made = await calls(dir);
        expect(made.find((call) => call.startsWith(turn))).toEndWith("-- Looks good. Ship it.");
        expect(made).toContain(
          `status working --name opencode --session-name Reviewer --agent-session ${SESSION}`,
        );
        // The pane shows the subagent's conversation, not opencode's home screen.
        await waitFor("the message on screen", async () => screen().includes("Review it"), budget(10_000));
      },
    ),
  90_000,
);

withOpencode(
  "a window's opencode takes its model, question and subagent settings from the pane, and runs an inbox notice",
  async () => {
    const questions = { CORVI_QUESTIONS: "corvi" };
    // The model's config layer, as a profile with `model:` gives it (`profileVariables`).
    const layer = JSON.stringify({ model: "fake/other" });
    requests.length = 0;
    await inPane(
      "window",
      (cwd) => {
        // As Corvi opens a window that starts on a prompt (`harnessWindowCommand`).
        const command = opencode.windowCommand({
          directory: cwd,
          model: "fake/other",
          prompt: "Fix the login",
          tools: { questions: "corvi", ownSubagents: false },
          // The plugin is linked here, as `bun run extension:install:opencode` links it.
          newSession: { id: "ses_corvicontractwindow", extensionInstalled: true },
        });
        return ["sh", "-c", command];
      },
      {
        ...questions,
        // As every pane's environment is made: the layer, with Corvi's MCP server and the pane's
        // tools over it.
        OPENCODE_CONFIG_CONTENT:
          opencode.paneEnvironment(
            { OPENCODE_CONFIG_CONTENT: layer },
            { ownSubagents: false, mcpEnvironment: questions },
          ).OPENCODE_CONFIG_CONTENT ?? "",
      },
      async ({ dir }) => {
        await waitFor(
          "the notice's failed run",
          async () =>
            (await calls(dir)).some(
              (call) => call.startsWith("status waiting --reason input") && call.endsWith("quota exceeded"),
            ),
          budget(40_000),
        );
      },
    );
    // The user's own prompt runs on the pane's model too, not on one opencode picked while loading.
    const first = requests.find((asked) => JSON.stringify(asked.messages.at(-1)).includes("Fix the login"));
    expect(first?.model).toBe("other");
    const notice = requests.find((asked) => JSON.stringify(asked.messages.at(-1)).includes(NOTICE));
    expect(notice?.model).toBe("other");
    // In the session of the user's own prompt, so the agent that asked reads the answers.
    expect(JSON.stringify(notice?.messages)).toContain("Fix the login");
    const tools = notice?.tools?.map((tool) => tool.function.name) ?? [];
    expect(tools).toContain("read");
    expect(tools).not.toContain("question");
    expect(tools).not.toContain("subagent");
  },
  90_000,
);
