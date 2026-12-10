/**
 * Corvi's opencode plugin and subagent launch against the opencode that is installed: no stable
 * package types the plugin API they use, so a release that changes it is noticed here. Skipped
 * where opencode is not installed.
 *
 * opencode runs with its own home, configuration and database, on a model this test serves and a
 * `corvi` that records its calls.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { launchOf } from "@corvi/agents/harness";
import { budget, waitFor } from "@corvi/test-support/wait";
import { testTempDir } from "../helpers.ts";

const PLUGIN = resolve("integrations/opencode/src/index.ts");
const SESSION = "ses_corvicontract1";

let root = "";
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

const calls = async (): Promise<readonly string[]> =>
  (await readFile(join(root, "calls"), "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/** `corvi` for this test: it records its arguments, hands out one message, and then has none. */
const CORVI = `#!/bin/sh
echo "$*" >> "$CONTRACT_ROOT/calls"
case "$1 $2" in
  "subagent next")
    if mkdir "$CONTRACT_ROOT/given" 2>/dev/null; then
      echo '{"status":"message","message":{"number":1,"body":"Review it"}}'
    else
      sleep 1; echo '{"status":"none"}'
    fi ;;
  *) echo '{}' ;;
esac
`;

beforeAll(async () => {
  root = await testTempDir("opencode-contract");
  model = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => completion("Looks good. Ship it.") });
  for (const dir of ["bin", "work", "home", "config/opencode/plugin"])
    await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "bin", "corvi"), CORVI);
  await chmod(join(root, "bin", "corvi"), 0o755);
  await symlink(PLUGIN, join(root, "config/opencode/plugin/corvi.ts"));
  await writeFile(
    join(root, "config/opencode/opencode.json"),
    JSON.stringify({
      autoupdate: false,
      provider: {
        fake: {
          npm: "@ai-sdk/openai-compatible",
          name: "Fake",
          options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: "none" },
          models: { fake: { name: "Fake", limit: { context: 100_000, output: 1000 } } },
        },
      },
    }),
  );
});

afterAll(async () => {
  await model?.stop(true);
  if (root !== "") await rm(root, { recursive: true, force: true });
});

test.skipIf(Bun.which("opencode") === null)(
  "a subagent's opencode loads the plugin, runs the relayed message and reports",
  async () => {
    const cwd = join(root, "work");
    const launch = launchOf({
      harness: "opencode",
      sessionId: SESSION,
      label: "Reviewer",
      cwd,
      model: "fake/fake",
    });
    let screen = "";
    const pane = Bun.spawn([launch.command, ...launch.args], {
      cwd,
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
        TERM: "xterm-256color",
        HOME: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state"),
        XDG_CACHE_HOME: join(root, "cache"),
        OPENCODE_DB: join(root, "opencode.db"),
        CONTRACT_ROOT: root,
        CORVI_SESSION_ID: "w-contract",
        CORVI_SUBAGENT_ID: "reviewer-1",
        CORVI_LOG: join(root, "log"),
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
      const turn = "subagent turn --subagent reviewer-1";
      await waitFor(
        "the relayed turn",
        async () => (await calls()).some((call) => call.startsWith(turn)),
        budget(40_000),
      );
      const done =
        "status waiting --reason done --name opencode --session-name Reviewer --message Looks good.";
      await waitFor("the done status", async () => (await calls()).includes(done), budget(10_000));
      const made = await calls();
      expect(made.find((call) => call.startsWith(turn))).toEndWith("-- Looks good. Ship it.");
      expect(made).toContain("status working --name opencode --session-name Reviewer");
      // The pane shows the subagent's conversation, not opencode's home screen.
      await waitFor("the message on screen", async () => screen.includes("Review it"), budget(10_000));
      expect(await readFile(join(root, "log"), "utf8").catch(() => "")).toBe("");
    } finally {
      pane.kill("SIGHUP");
      await pane.exited;
    }
    await waitFor("the cleared status", async () => (await calls()).includes("status clear"), budget(5000));
  },
  90_000,
);
