import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { poll, until, waitFor } from "@corvi/test-support/wait";

/**
 * The Antigravity plugin's hooks and reporter, run for real under a stand-in for the agy process,
 * with a fake `corvi` on PATH that records every call.
 *
 * The stand-in is not a shell (as agy is not), and it runs each hook as its own child with the
 * input on stdin, as agy 1.5 does, so the hook finds the agy process by its ancestry. Each step
 * waits for the test's go-file, so every state is observed before the next one is written.
 */
const root = await testTempDir("antigravity-hook");
const hook = join(import.meta.dir, "..", "plugin", "bin", "hook");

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
  readonly name: string;
  /** The stand-in's pid: the pid its reporter is started for. */
  readonly pid: number;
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
  // While the session's `down` file exists, `subagent` calls are refused as an unreachable server
  // refuses them (recorded in `refused.log`). While `old-cli` exists, a `status` with `--reason`
  // is refused as a `corvi` older than the plugin refuses it.
  await writeFile(
    join(bin, "corvi"),
    `#!/bin/sh
if [ "$1" = status ] && [ -e '${dir}/old-cli' ]; then
  case " $* " in *" --reason "*)
    printf '%s\\n' "$*" >> '${dir}/refused.log'
    echo '{"error":"unknown option --reason","exitCode":2}' >&2
    exit 2
  ;; esac
fi
if [ "$1" = subagent ] && [ -e '${dir}/down' ]; then
  printf '%s\\n' "$*" >> '${dir}/refused.log'
  echo '{"error":"no Corvi server answered","exitCode":3}' >&2
  exit 3
fi
printf '%s\\n' "$*" >> '${published}'
`,
  );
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
    name,
    pid: agy.pid,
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

/** The pids of the reporters running for one stand-in session, read from `ps` by their command
 * line: the reporter, the session id and the stand-in's pid it was started for, so only this
 * run's reporters for this test are counted. */
const reportersOf = async (run: {
  readonly name: string;
  readonly pid: number;
}): Promise<readonly number[]> => {
  const ps = Bun.spawn(["ps", "-Aww", "-o", "pid=,command="], { stdout: "pipe" });
  const text = await new Response(ps.stdout).text();
  await ps.exited;
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match !== null &&
      match[2]?.includes("reporter.ts") &&
      match[2].endsWith(` w-${run.name} ${run.pid}`)
      ? [Number(match[1])]
      : [];
  });
};

/** Wait until at least `count` lines have been recorded, and answer them all: one too many (a stray
 * `clear`) then fails on the check that follows, naming it, not on a timeout. */
const recordedAfter = async (path: string, count: number): Promise<readonly string[]> => {
  const recorded = await poll(
    () => lines(path),
    (read) => read.length >= count,
  );
  // Most callers only wait: too few must fail here, as `poll` itself does not.
  expect(recorded.length).toBeGreaterThanOrEqual(count);
  return recorded;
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
    "status waiting --reason done --name antigravity --session-name Fix the build. --message Fixed it.",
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
  // The reporter publishes the newest state it finds: one that starts only after the next hook has
  // written (a loaded machine) would publish that state alone, and the first would never arrive.
  await recordedAfter(run.published, 1);
  await run.step(1);
  await recordedAfter(run.published, 2);
  // Not idle yet: no turn is relayed.
  expect((await lines(run.published)).some((line) => line.startsWith("subagent"))).toBe(false);
  await run.step(2);
  expect((await run.answer(2)).trim()).toBe("{}");
  await Bun.sleep(600); // past two of the reporter's ticks (250 ms), which would publish it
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

test("a run that ends on an error relays the error in place of a reply, and waits for the user", async () => {
  // As agy leaves it when a model call fails at once: the request, and no response after it.
  const transcript = join(root, "quota.jsonl");
  await writeFile(
    transcript,
    JSON.stringify({
      step_index: 0,
      type: "USER_INPUT",
      content: "<USER_REQUEST>\nReview it.\n</USER_REQUEST>",
    }),
  );
  const error = "transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 1h5m.";
  const run = await session(
    "quota",
    [
      { hook: "PreInvocation", input: { conversationId: "c-3" } },
      {
        hook: "Stop",
        input: {
          conversationId: "c-3",
          fullyIdle: true,
          terminationReason: "ERROR",
          error,
          transcriptPath: transcript,
        },
      },
    ],
    { CORVI_SUBAGENT_ID: "reviewer-2" },
  );
  await run.step(0);
  await recordedAfter(run.published, 1);
  await run.step(1);
  expect((await run.answer(1)).trim()).toBe("{}");
  await waitFor("the waiting state", async () => (await lines(run.published)).length >= 3);
  expect((await lines(run.published)).toSorted()).toEqual(
    [
      "status working --name antigravity",
      "status waiting --reason input --name antigravity --session-name Review it. --message The run ended on an error: transport error (ResourceExhausted, HTTP 429): Individual quota reached.",
      `subagent turn --subagent reviewer-2 --idempotency-key agy-c-3-0 --failed=transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 1h5m. --json -- (the run ended on an error, without a reply: ${error})`,
    ].toSorted(),
  );
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
});

test("a corvi older than the plugin still hears the wait, without why", async () => {
  const transcript = await transcriptOf("old-cli", "Fixed it. The tests pass.");
  const run = await session("old-cli", [
    { hook: "PreInvocation", input: { conversationId: "c-1" } },
    { hook: "Stop", input: { conversationId: "c-1", fullyIdle: true, transcriptPath: transcript } },
  ]);
  await writeFile(join(run.dir, "old-cli"), "");
  await run.step(0);
  await recordedAfter(run.published, 1);
  await run.step(1);
  expect(await recordedAfter(run.published, 2)).toEqual([
    "status working --name antigravity",
    "status waiting --name antigravity --session-name Fix the build. --message Fixed it.",
  ]);
  expect(await lines(join(run.dir, "refused.log"))).toEqual([
    "status waiting --reason done --name antigravity --session-name Fix the build. --message Fixed it.",
  ]);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
});

test("a reporter whose pid file another reporter took steps aside, leaving the files to it", async () => {
  const run = await session("displaced", [
    { hook: "PreInvocation", input: { conversationId: "c-1", invocationNum: 0 } },
  ]);
  await run.step(0);
  expect(await recordedAfter(run.published, 1)).toEqual(["status working --name antigravity"]);
  const state = join(run.state, "corvi", "antigravity-reporter");
  const pidFile = join(state, (await readdir(state)).find((name) => name.endsWith(".pid")) ?? "");
  const reporter = Number(await readFile(pidFile, "utf8"));
  expect(await reportersOf(run)).toEqual([reporter]);

  // A pid file briefly gone (a takeover between its remove and its link) is not a takeover: the
  // reporter keeps running past several ticks (250 ms each).
  await rm(pidFile);
  await Bun.sleep(1_000);
  expect(await reportersOf(run)).toEqual([reporter]);

  // Another pid owns the file now, as after a takeover that wrongly judged this reporter dead.
  const successor = reporter + 1;
  await writeFile(pidFile, String(successor));
  await waitFor("the displaced reporter to exit", async () => (await reportersOf(run)).length === 0);
  expect(await lines(join(run.dir, "corvi.log"))).toEqual([
    expect.stringContaining(`antigravity reporter: reporter ${successor} took over agy`),
  ]);
  // It published nothing more (no `clear` over its successor's state) and removed nothing.
  expect(await lines(run.published)).toEqual(["status working --name antigravity"]);
  expect(await readFile(pidFile, "utf8")).toBe(String(successor));
  expect((await readdir(state)).some((name) => name.endsWith(".json"))).toBe(true);
  await run.exit();
});

test("a run of failed publishes is logged once, and once more when a publish lands again", async () => {
  const run = await session(
    "failing",
    [{ hook: "PreInvocation", input: { conversationId: "c-1", invocationNum: 0 } }],
    { CORVI_STATUS_HEARTBEAT_MS: "50" },
  );
  // The fake `corvi` fails each call while the `fail` file exists, as the CLI does when no Corvi
  // server answers, recording it as failed; otherwise it records it as published. Each call is
  // recorded only once its outcome is settled, so no call counts as both.
  const fail = join(run.dir, "fail");
  const failures = join(run.dir, "failed.log");
  await writeFile(fail, "");
  await writeFile(
    join(run.dir, "bin", "corvi"),
    `#!/bin/sh\nif [ -e '${fail}' ]; then printf '%s\\n' "$*" >> '${failures}'; ` +
      `echo 'no Corvi server answered' >&2; exit 1; fi\nprintf '%s\\n' "$*" >> '${run.published}'\n`,
  );
  const log = join(run.dir, "corvi.log");
  await run.step(0);
  // The first state and several heartbeats, every one failed.
  await until(async () => Math.min((await lines(failures)).length, 5), 5);
  expect(await lines(log)).toEqual([
    expect.stringContaining("antigravity reporter: status working failed: no Corvi server answered"),
  ]);

  const failed = (await lines(failures)).length;
  await rm(fail);
  await waitFor("the recovery line", async () => (await lines(log)).length >= 2);
  const recovered = /antigravity reporter: status published again after (\d+) failed$/.exec(
    (await lines(log))[1] ?? "",
  );
  expect(Number(recovered?.[1])).toBeGreaterThanOrEqual(failed);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(log)).toEqual([
    expect.stringContaining("antigravity reporter: status working failed"),
    expect.stringContaining("antigravity reporter: status published again"),
  ]);
});

test("a turn the hook cannot deliver waits in the outbox until the reporter delivers it", async () => {
  const transcript = await transcriptOf("queued", "Reviewed it.");
  const run = await session(
    "queued",
    [
      { hook: "PreInvocation", input: { conversationId: "c-3", rootConversationId: "c-3" } },
      {
        hook: "Stop",
        input: {
          conversationId: "c-3",
          rootConversationId: "c-3",
          fullyIdle: true,
          transcriptPath: transcript,
        },
      },
    ],
    { CORVI_SUBAGENT_ID: "reviewer-1", CORVI_RELAY_BUDGET_MS: "0" },
  );
  const outbox = join(run.state, "corvi", "antigravity-reporter", "outbox", "reviewer-1");
  const queued = async (): Promise<number> =>
    (await readdir(outbox).catch(() => [])).filter((name) => name.endsWith(".json")).length;
  const relayed = async (): Promise<readonly string[]> =>
    (await lines(run.published)).filter((line) => line.startsWith("subagent"));
  await writeFile(join(run.dir, "down"), "");
  await run.step(0);
  await recordedAfter(run.published, 1);
  await run.step(1);
  expect((await run.answer(1)).trim()).toBe("{}");
  expect(await queued()).toBe(1);
  expect(await readFile(join(run.dir, "corvi.log"), "utf8")).toContain("queued for the reporter");
  await rm(join(run.dir, "down"));
  await waitFor("the queued turn relayed", async () => (await relayed()).length >= 1);
  await waitFor("the outbox emptied", async () => (await queued()) === 0);
  await run.exit();
  expect(await relayed()).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key agy-c-3-3 --json -- Reviewed it.",
  ]);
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
