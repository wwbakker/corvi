import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir, until, waitFor } from "../helpers.ts";

/**
 * The Antigravity plugin's hooks and reporter, run for real under a stand-in for the agy process,
 * with a fake `corvi` on PATH that records every call.
 *
 * The stand-in is not a shell (as agy is not), and it runs each hook as its own child with the
 * input on stdin, as agy 1.5 does, so the hook finds the agy process by its ancestry. Each step
 * waits for the test's go-file, so every state is observed before the next one is written.
 */
const root = await testTempDir("antigravity-hook");
const hook = join(import.meta.dir, "..", "..", "integrations", "antigravity", "plugin", "bin", "hook");

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type Step = { readonly hook: string; readonly input: unknown };

/** The stand-in agy: runs its hooks in order, each when its go-file appears, collecting what each
 * answered, then waits for `go-exit`. */
const STAND_IN = `
const [dir, hook] = process.argv.slice(2);
const steps = JSON.parse(await Bun.file(dir + "/steps.json").text());
const go = async (name) => { while (!(await Bun.file(dir + "/go-" + name).exists())) await Bun.sleep(25); };
for (const [index, step] of steps.entries()) {
  await go(String(index));
  const child = Bun.spawn([hook, step.hook], { stdin: Bun.file(dir + "/input-" + index + ".json"), stdout: "pipe" });
  const answer = await new Response(child.stdout).text();
  await child.exited;
  await Bun.write(dir + "/answer-" + index, answer);
}
await go("exit");
`;

const lines = async (path: string): Promise<readonly string[]> =>
  (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/** One stand-in session in its own directory, with the environment a Corvi pane gives agy. */
const session = async (
  name: string,
  steps: readonly Step[],
  env: Record<string, string> = {},
): Promise<{
  readonly dir: string;
  readonly published: string;
  readonly state: string;
  readonly step: (index: number) => Promise<void>;
  readonly answer: (index: number) => Promise<string>;
  readonly exit: () => Promise<void>;
}> => {
  const dir = join(root, name);
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  const published = join(dir, "published.log");
  await writeFile(join(bin, "corvi"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${published}'\n`);
  await chmod(join(bin, "corvi"), 0o755);
  await writeFile(join(dir, "steps.json"), JSON.stringify(steps));
  for (const [index, step] of steps.entries()) {
    await writeFile(join(dir, `input-${index}.json`), JSON.stringify(step.input));
  }
  await writeFile(join(dir, "stand-in.ts"), STAND_IN);
  const state = join(dir, "state");
  const agy = Bun.spawn(["bun", join(dir, "stand-in.ts"), dir, hook], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      XDG_STATE_HOME: state,
      CORVI_SESSION_ID: `w-${name}`,
      CORVI_SESSION_INCARNATION: "0",
      CORVI_CHANGE_ID: "PROJ-9",
      CORVI_LOG: join(dir, "corvi.log"),
      CORVI_STATUS_HEARTBEAT_MS: "0",
      ...env,
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  return {
    dir,
    published,
    state,
    step: (index) => writeFile(join(dir, `go-${index}`), ""),
    answer: async (index) => {
      await waitFor(`hook ${index}'s answer`, async () =>
        readFile(join(dir, `answer-${index}`)).then(
          () => true,
          () => false,
        ),
      );
      return readFile(join(dir, `answer-${index}`), "utf8");
    },
    exit: async () => {
      await writeFile(join(dir, "go-exit"), "");
      await agy.exited;
    },
  };
};

/** Wait until `count` lines have been recorded, and answer them. */
const recordedAfter = async (path: string, count: number): Promise<readonly string[]> => {
  await until(async () => (await lines(path)).length, count);
  return lines(path);
};

/** A transcript as agy writes it: one step per line. */
const transcriptOf = async (name: string, answer: string): Promise<string> => {
  const path = join(root, `${name}.jsonl`);
  await writeFile(
    path,
    [
      {
        step_index: 0,
        type: "USER_INPUT",
        content:
          "<USER_REQUEST>\nFix the build. Then run the tests.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>",
      },
      { step_index: 1, type: "PLANNER_RESPONSE", content: "" },
      { step_index: 2, type: "GENERIC", content: "ran a tool" },
      { step_index: 3, type: "PLANNER_RESPONSE", content: answer },
    ]
      .map((step) => JSON.stringify(step))
      .join("\n"),
  );
  return path;
};

test("a session's states are published in order, with its answer and title, then cleared when agy is gone", async () => {
  const transcript = await transcriptOf("session", "Fixed it. The tests pass.");
  const run = await session("session", [
    { hook: "SessionStart", input: { conversationId: "c-1", transcriptPath: transcript } },
    { hook: "PreInvocation", input: { conversationId: "c-1", invocationNum: 0 } },
    { hook: "Stop", input: { conversationId: "c-1", fullyIdle: false, transcriptPath: transcript } },
    { hook: "PreInvocation", input: { conversationId: "c-1", invocationNum: 1 } },
    { hook: "Stop", input: { conversationId: "c-1", fullyIdle: true, transcriptPath: transcript } },
  ]);
  const expected = [
    "status working --name antigravity",
    // A second working with nothing new is still a new state: published, and harmless.
    "status working --name antigravity",
    // Background work is still running: the session will wake again, so it is not waiting. The
    // title is read at every stop, and kept from then on.
    "status working --name antigravity --session-name Fix the build. --message Waiting for background work to finish.",
    "status working --name antigravity --session-name Fix the build.",
    "status waiting --name antigravity --session-name Fix the build. --message Fixed it.",
  ];
  for (const index of [0, 1, 2, 3, 4]) {
    await run.step(index);
    // Every hook answers agy "nothing to change".
    expect((await run.answer(index)).trim()).toBe("{}");
    expect(await recordedAfter(run.published, index + 1)).toEqual(expected.slice(0, index + 1));
  }

  // agy has no hook for its own end: the reporter sees it go, clears the status and its files.
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  const files = join(run.state, "corvi", "antigravity-reporter");
  await waitFor("the reporter's files to go", async () => (await readdir(files)).length === 0);
  expect(await lines(run.published)).toEqual([...expected, "status clear"]);
  expect(await readFile(join(run.dir, "corvi.log"), "utf8").catch(() => "")).toBe("");
});

test("a subagent's settled turn is relayed with its whole answer, once agy is fully idle", async () => {
  const transcript = await transcriptOf("subagent", "Reviewed the diff. Two problems, both in the parser.");
  const run = await session(
    "subagent",
    [
      { hook: "PreInvocation", input: { conversationId: "c-2", rootConversationId: "c-2" } },
      {
        hook: "Stop",
        input: {
          conversationId: "c-2",
          rootConversationId: "c-2",
          fullyIdle: false,
          transcriptPath: transcript,
        },
      },
      // One of agy's own subagents settles while the session's turn goes on: it says nothing.
      {
        hook: "Stop",
        input: {
          conversationId: "child",
          rootConversationId: "c-2",
          fullyIdle: true,
          transcriptPath: transcript,
        },
      },
      {
        hook: "Stop",
        input: {
          conversationId: "c-2",
          rootConversationId: "c-2",
          fullyIdle: true,
          transcriptPath: transcript,
        },
      },
    ],
    { CORVI_SUBAGENT_ID: "reviewer-1" },
  );
  await run.step(0);
  await run.step(1);
  await recordedAfter(run.published, 2);
  // Not idle yet: no turn is relayed.
  expect((await lines(run.published)).some((line) => line.startsWith("subagent"))).toBe(false);
  await run.step(2);
  expect((await run.answer(2)).trim()).toBe("{}");
  await Bun.sleep(600);
  // The child's idle stop neither reports the session waiting nor relays a turn.
  expect(await lines(run.published)).toEqual([
    "status working --name antigravity",
    "status working --name antigravity --session-name Fix the build. --message Waiting for background work to finish.",
  ]);
  await run.step(3);
  // The hook waits for the relay before it answers, so the turn is recorded by then.
  expect((await run.answer(3)).trim()).toBe("{}");
  expect((await lines(run.published)).filter((line) => line.startsWith("subagent"))).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key agy-c-2-3 --json -- Reviewed the diff. Two problems, both in the parser.",
  ]);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
});

test("outside a Corvi terminal the hook answers at once and does nothing", async () => {
  const child = Bun.spawn([hook, "Stop"], {
    stdin: new TextEncoder().encode("{}"),
    stdout: "pipe",
    env: { PATH: process.env.PATH ?? "" },
  });
  expect((await new Response(child.stdout).text()).trim()).toBe("{}");
  expect(await child.exited).toBe(0);
});

test("the hook finds its code when agy runs it through the installed symlink", async () => {
  // `extension:install:antigravity` links the plugin folder; agy may run the hook by that path. An
  // event the plugin does not subscribe to still loads the code, and so proves it was found.
  const plugins = join(root, "plugins");
  await mkdir(plugins, { recursive: true });
  const installed = join(plugins, "corvi");
  await symlink(join(hook, "..", ".."), installed);
  const run = Bun.spawn([join(installed, "bin", "hook"), "NotAnEvent"], {
    cwd: installed,
    env: { ...process.env, CORVI_SESSION_ID: "w-linked", CORVI_LOG: join(root, "linked.log") },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  expect({ code, out, err }).toEqual({ code: 0, out: "{}\n", err: "" });
});
