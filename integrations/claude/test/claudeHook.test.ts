import { afterAll, expect, test } from "bun:test";
import { appendFile, chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { poll, until, waitFor } from "@corvi/test-support/wait";

/**
 * The Claude Code plugin's hooks and reporter, run for real under a stand-in for the Claude
 * process, with a fake `corvi` on PATH that records every call (`corvi status`, and a subagent's
 * `corvi subagent turn`).
 *
 * The stand-in is not a shell (as Claude is not), and it runs every hook through a wrapper shell
 * that stays alive around it (`sh -c '…; true'` cannot replace itself), so the test proves the
 * hook finds the Claude process past a wrapper instead of assuming its parent is Claude. Each step
 * waits for the test's go-file, so every state is observed before the next one is written.
 */
const root = await testTempDir("claude-hook");
const hook = join(import.meta.dir, "..", "bin", "hook");

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type Step =
  | { readonly hook: string; readonly input: unknown }
  | { readonly child: true }
  | { readonly endChild: true }
  | { readonly together: readonly { readonly hook: string; readonly input: unknown }[] };

/** The stand-in Claude: runs its steps in order, each when its go-file appears, then waits for
 * `go-exit`. A `child` step starts a long-lived child (an approved command); `endChild` ends it. */
const STAND_IN = `
const [dir, hook] = process.argv.slice(2);
const steps = JSON.parse(await Bun.file(dir + "/steps.json").text());
const go = async (name) => { while (!(await Bun.file(dir + "/go-" + name).exists())) await Bun.sleep(25); };
const run = (one, index) => Bun.spawn(["sh", "-c", "sh '" + hook + "' " + one.hook + " < '" + dir + "/input-" + index + ".json' >> '" + dir + "/stdout'; true"]).exited;
let child;
for (const [index, step] of steps.entries()) {
  await go(String(index));
  if (step.hook) await run(step, index);
  else if (step.child) child = Bun.spawn(["sleep", "30"]);
  else if (step.endChild) { child?.kill(); await child?.exited; }
  else if (step.together) await Promise.all(step.together.map((one, inner) => run(one, index + "-" + inner)));
  await Bun.write(dir + "/done-" + index, "");
}
await go("exit");
`;

/** The fake `corvi`: records every call it takes in `published`. While the session's `down` file
 * exists it refuses `subagent` calls as an unreachable server does (recorded in `refused.log`):
 * `always`, or as many times as the file says. While `status-down` exists it refuses every
 * `status` call likewise. While `old-cli` exists it refuses `--reason` and `--agent-session`, as a `corvi` older than the
 * plugin does. While `slow-blocked` exists a blocked status takes a second to land after it is
 * recorded, as a busy server's does. */
const fakeCorvi = (dir: string, published: string): string => `#!/bin/sh
if [ "$1" = status ] && [ -e '${dir}/old-cli' ]; then
  case " $* " in *" --reason "*|*" --agent-session "*)
    printf '%s\\n' "$*" >> '${dir}/refused.log'
    echo '{"error":"unknown option","exitCode":2}' >&2
    exit 2
  ;; esac
fi
if [ "$1" = status ] && [ -e '${dir}/status-down' ]; then
  printf '%s\\n' "$*" >> '${dir}/refused.log'
  echo '{"error":"no Corvi server answered","exitCode":3}' >&2
  exit 3
fi
if [ "$1" = subagent ] && [ -e '${dir}/down' ]; then
  left=$(cat '${dir}/down')
  if [ "$left" != always ]; then
    if [ "$left" -le 1 ]; then rm -f '${dir}/down'; else echo $((left - 1)) > '${dir}/down'; fi
  fi
  printf '%s\\n' "$*" >> '${dir}/refused.log'
  echo '{"error":"no Corvi server answered","exitCode":3}' >&2
  exit 3
fi
printf '%s\\n' "$*" >> '${published}'
if [ -e '${dir}/slow-blocked' ]; then
  case " $* " in *" --blocked "*) sleep 1 ;; esac
fi
`;

const realPs = Bun.which("ps") ?? "/bin/ps";

/** A `ps` in front of the real one: while the session's `ps-down` file exists, a lookup of one
 * process (`-p`) fails as many times as the file says, as `ps` can on a busy machine. */
const fakePs = (dir: string): string => `#!/bin/sh
case " $* " in *" -p "*)
  if [ -e '${dir}/ps-down' ]; then
    left=$(cat '${dir}/ps-down')
    if [ "$left" -le 1 ]; then rm -f '${dir}/ps-down'; else echo $((left - 1)) > '${dir}/ps-down'; fi
    exit 1
  fi
;; esac
exec '${realPs}' "$@"
`;

const lines = async (path: string): Promise<readonly string[]> =>
  (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/** One stand-in session in its own directory, with the environment a Corvi pane gives Claude. */
const session = async (
  name: string,
  steps: readonly Step[],
  env: Readonly<Record<string, string>> = {},
): Promise<{
  readonly name: string;
  /** The stand-in's pid: the pid its reporter is started for. */
  readonly pid: number;
  readonly dir: string;
  readonly published: string;
  readonly state: string;
  readonly step: (index: number) => Promise<void>;
  readonly exit: () => Promise<void>;
}> => {
  const dir = join(root, name);
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  const published = join(dir, "published.log");
  await writeFile(join(bin, "corvi"), fakeCorvi(dir, published));
  await chmod(join(bin, "corvi"), 0o755);
  await writeFile(join(bin, "ps"), fakePs(dir));
  await chmod(join(bin, "ps"), 0o755);
  await writeFile(join(dir, "steps.json"), JSON.stringify(steps));
  for (const [index, step] of steps.entries()) {
    if ("hook" in step) await writeFile(join(dir, `input-${index}.json`), JSON.stringify(step.input));
    if ("together" in step)
      for (const [inner, one] of step.together.entries())
        await writeFile(join(dir, `input-${index}-${inner}.json`), JSON.stringify(one.input));
  }
  await writeFile(join(dir, "stand-in.ts"), STAND_IN);
  const state = join(dir, "state");
  const claude = Bun.spawn(["bun", join(dir, "stand-in.ts"), dir, hook], {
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
    pid: claude.pid,
    dir,
    published,
    state,
    step: (index) => writeFile(join(dir, `go-${index}`), ""),
    exit: async () => {
      await writeFile(join(dir, "go-exit"), "");
      await claude.exited;
    },
  };
};

/** The pids of the reporters running for one stand-in session, read from `ps` by their command
 * line: the reporter, the session id and (when given) the stand-in's pid it was started for, so
 * only this run's reporters for this test are counted. */
const reportersOf = async (run: {
  readonly name: string;
  /** Only the reporters started for this pid; all of the session's when left out. */
  readonly pid?: number;
}): Promise<readonly number[]> => {
  const ps = Bun.spawn(["ps", "-Aww", "-o", "pid=,command="], { stdout: "pipe" });
  const text = await new Response(ps.stdout).text();
  await ps.exited;
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match !== null &&
      match[2]?.includes("reporter.ts") &&
      (run.pid === undefined
        ? match[2].includes(` w-${run.name} `)
        : match[2].endsWith(` w-${run.name} ${run.pid}`))
      ? [Number(match[1])]
      : [];
  });
};

/** Wait until at least `count` statuses have been published, and answer them all: one too many
 * (a stray `clear`) then fails on the check that follows, naming it, not on a timeout. */
const publishedAfter = async (path: string, count: number): Promise<readonly string[]> => {
  const published = await poll(
    () => lines(path),
    (read) => read.length >= count,
  );
  // Most callers only wait: too few must fail here, as `poll` itself does not.
  expect(published.length).toBeGreaterThanOrEqual(count);
  return published;
};

test("a session's states are published in order, with its answer and title, then cleared when Claude is gone", async () => {
  const transcript = join(root, "transcript.jsonl");
  await writeFile(
    transcript,
    [
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "From the file." }] } }),
      JSON.stringify({ type: "ai-title", aiTitle: "Fix the build" }),
    ].join("\n"),
  );
  const run = await session("session", [
    { hook: "SessionStart", input: { source: "startup", transcript_path: transcript } },
    { hook: "UserPromptSubmit", input: { prompt: "go" } },
    {
      hook: "Stop",
      input: { last_assistant_message: "All done. Details follow.", transcript_path: transcript },
    },
  ]);
  const expected = [
    "status waiting --name claude --session-name Fix the build",
    "status working --name claude --session-name Fix the build",
    "status waiting --reason done --name claude --session-name Fix the build --message All done.",
  ];
  for (const index of [0, 1, 2]) {
    await run.step(index);
    expect(await publishedAfter(run.published, index + 1)).toEqual(expected.slice(0, index + 1));
  }
  // The hook prints nothing: Corvi's guidance comes with its MCP tools, not as session context.
  expect((await readFile(join(run.dir, "stdout"), "utf8")).trim()).toBe("");

  // Claude ends without a SessionEnd (a crash): the reporter clears the status and its files.
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  const files = join(run.state, "corvi", "claude-reporter");
  await waitFor("the reporter's files to go", async () => (await readdir(files)).length === 0);
  expect(await lines(run.published)).toEqual([...expected, "status clear"]);
  expect(await readFile(join(run.dir, "corvi.log"), "utf8").catch(() => "")).toBe("");
});

test("a turn blocked on a permission prompt is waiting, and working again once the approved command runs", async () => {
  const run = await session("prompt", [
    { hook: "UserPromptSubmit", input: { prompt: "run the tests" } },
    {
      hook: "Notification",
      input: { notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" },
    },
    { child: true },
    { endChild: true },
    { hook: "PostToolUse", input: {} },
  ]);
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  // Blocked on you: nothing is happening, so the pane says so (and a power-off may proceed).
  expect((await publishedAfter(run.published, 2)).at(-1)).toBe(
    "status waiting --reason input --name claude --message Claude needs your permission to use Bash --blocked",
  );
  // Approved: the command starts as Claude's child, with no hook to say so.
  await run.step(2);
  expect((await publishedAfter(run.published, 3)).at(-1)).toBe("status working --name claude");
  await run.step(3);
  // The tool finishing changes nothing more: the turn already reads as working. The stand-in runs
  // that hook before it looks for its exit.
  await run.step(4);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(run.published)).toEqual([
    "status working --name claude",
    "status waiting --reason input --name claude --message Claude needs your permission to use Bash --blocked",
    "status working --name claude",
    "status clear",
  ]);
});

test("an approval that lands while the prompt is still being published still turns the pane working", async () => {
  const run = await session("prompt-slow", [
    { hook: "UserPromptSubmit", input: { prompt: "run the tests" } },
    {
      hook: "Notification",
      input: { notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" },
    },
    { child: true },
    { endChild: true },
  ]);
  await run.step(0);
  await publishedAfter(run.published, 1);
  // The blocked status lands a second after Corvi records it: the command is approved, and starts,
  // in that second. The prompt's baseline is the hook's, from before, so the command is new to it.
  await writeFile(join(run.dir, "slow-blocked"), "");
  await run.step(1);
  await publishedAfter(run.published, 2);
  await run.step(2);
  expect((await publishedAfter(run.published, 3)).at(-1)).toBe("status working --name claude");
  await run.step(3);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(run.published)).toEqual([
    "status working --name claude",
    "status waiting --reason input --name claude --message Claude needs your permission to use Bash --blocked",
    "status working --name claude",
    "status clear",
  ]);
});

test("a process lookup that fails does not key a hook on its wrapper shell", async () => {
  // Named for this test process: its reporters are counted by name, machine-wide.
  const run = await session(`owner-lookup-${process.pid}`, [
    { hook: "UserPromptSubmit", input: { prompt: "run the tests" } },
    {
      hook: "Notification",
      input: { notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" },
    },
    { child: true },
    { endChild: true },
  ]);
  await run.step(0);
  await publishedAfter(run.published, 1);
  // The next lookup of one process fails. Taken for the hook's owner, the wrapper shell got a
  // reporter of its own, which said the prompt and then cleared the pane when the shell exited.
  await writeFile(join(run.dir, "ps-down"), "1");
  await run.step(1);
  await publishedAfter(run.published, 2);
  await run.step(2);
  expect((await publishedAfter(run.published, 3)).at(-1)).toBe("status working --name claude");
  await run.step(3);
  // One reporter for this session, whatever pid it was started for. (A stray keyed on the wrapper
  // shell exits with that shell, before this count: the published sequence is what catches it.)
  expect(await reportersOf({ name: run.name })).toHaveLength(1);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(run.published)).toEqual([
    "status working --name claude",
    "status waiting --reason input --name claude --message Claude needs your permission to use Bash --blocked",
    "status working --name claude",
    "status clear",
  ]);
  const files = join(run.state, "corvi", "claude-reporter");
  await waitFor("the reporter's files to go", async () => (await readdir(files)).length === 0);
});

test("a stop that left background work running stays working until the turn it wakes stops", async () => {
  const run = await session("background", [
    { hook: "UserPromptSubmit", input: { prompt: "run the suite in the background" } },
    {
      hook: "Stop",
      input: {
        last_assistant_message: "Started the suite.",
        background_tasks: [{ id: "b1", type: "shell", status: "running", description: "Run the suite" }],
      },
    },
    { hook: "Stop", input: { last_assistant_message: "The suite passed.", background_tasks: [] } },
  ]);
  for (const index of [0, 1, 2]) {
    await run.step(index);
    await publishedAfter(run.published, index + 1);
  }
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  // No waiting (and so no notification, and no power-off) while the suite ran.
  expect(await lines(run.published)).toEqual([
    "status working --name claude",
    "status working --name claude --message Waiting on 1 background task: Run the suite",
    "status waiting --reason done --name claude --message The suite passed.",
    "status clear",
  ]);
});

test("in a subagent's pane, each settled turn is relayed once, with its answer", async () => {
  const transcript = join(root, "subagent-transcript.jsonl");
  await writeFile(
    transcript,
    JSON.stringify({ type: "assistant", uuid: "a1", message: { content: "Old." } }),
  );
  const run = await session(
    "subagent",
    [
      { hook: "UserPromptSubmit", input: { prompt: "review it" } },
      {
        hook: "Stop",
        input: {
          session_id: "s1",
          transcript_path: transcript,
          last_assistant_message: "Started the suite.",
          background_tasks: [{ id: "b1", type: "shell", status: "running", description: "Run the suite" }],
        },
      },
      {
        hook: "Stop",
        input: { session_id: "s1", transcript_path: transcript, last_assistant_message: "Looks good." },
      },
      { hook: "StopFailure", input: { session_id: "s1", transcript_path: transcript, error: "rate_limit" } },
    ],
    { CORVI_SUBAGENT_ID: "reviewer-1" },
  );
  const relayed = async (): Promise<readonly string[]> =>
    (await lines(run.published)).filter((line) => line.startsWith("subagent "));
  for (const index of [0, 1]) {
    await run.step(index);
    await publishedAfter(run.published, index + 1);
  }
  for (const [index, count] of [
    [2, 1],
    [3, 2],
  ] as const) {
    await run.step(index);
    await waitFor(`relay ${count}`, async () => (await relayed()).length >= count);
  }
  await run.exit();
  // The stop that left work running relays nothing; the last stop and the failure each relay once.
  expect(await relayed()).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key claude-stop-s1-a1 --json -- Looks good.",
    "subagent turn --subagent reviewer-1 --idempotency-key claude-failure-s1-a1 --failed=rate_limit --json -- (the turn failed: rate_limit)",
  ]);
  expect(await readFile(join(run.dir, "corvi.log"), "utf8").catch(() => "")).toBe("");
});

test("a corvi older than the plugin still hears the state, without why or which session", async () => {
  const run = await session("old-cli", [
    { hook: "UserPromptSubmit", input: { session_id: "c-1", prompt: "go" } },
    { hook: "Stop", input: { session_id: "c-1", last_assistant_message: "Done." } },
  ]);
  await writeFile(join(run.dir, "old-cli"), "");
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  expect(await publishedAfter(run.published, 2)).toEqual([
    "status working --name claude",
    "status waiting --name claude --message Done.",
  ]);
  // Newest first: the session's id goes, then the reason.
  expect(await lines(join(run.dir, "refused.log"))).toEqual([
    "status working --name claude --agent-session c-1",
    "status waiting --reason done --name claude --agent-session c-1 --message Done.",
    "status waiting --reason done --name claude --message Done.",
  ]);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
});

test("a status Corvi did not take is published again once Corvi answers", async () => {
  const run = await session("status-retry", [
    { hook: "UserPromptSubmit", input: { prompt: "go" } },
    { hook: "Stop", input: { last_assistant_message: "Done." } },
  ]);
  await run.step(0);
  await publishedAfter(run.published, 1);
  await writeFile(join(run.dir, "status-down"), "");
  await run.step(1);
  // A `waiting` has no heartbeat: without a retry Corvi would never hear it.
  await waitFor("the refused waiting", async () =>
    (await lines(join(run.dir, "refused.log"))).some((line) => line.startsWith("status waiting")),
  );
  await rm(join(run.dir, "status-down"));
  expect(await publishedAfter(run.published, 2)).toEqual([
    "status working --name claude",
    "status waiting --reason done --name claude --message Done.",
  ]);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
});

/** A subagent session whose turns stop with these answers, one `Stop` per answer. */
const subagentSession = async (
  name: string,
  answers: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<
  Awaited<ReturnType<typeof session>> & {
    readonly transcript: string;
    readonly relayed: () => Promise<readonly string[]>;
  }
> => {
  const transcript = join(root, `${name}-transcript.jsonl`);
  await writeFile(
    transcript,
    JSON.stringify({ type: "assistant", uuid: "a1", message: { content: "Old." } }),
  );
  const run = await session(
    name,
    answers.flatMap((answer, index) => [
      { hook: "UserPromptSubmit", input: { prompt: `turn ${index}` } },
      {
        hook: "Stop",
        input: { session_id: `s-${name}`, transcript_path: transcript, last_assistant_message: answer },
      },
    ]),
    { CORVI_SUBAGENT_ID: "reviewer-1", ...env },
  );
  return {
    ...run,
    transcript,
    relayed: async () => (await lines(run.published)).filter((line) => line.startsWith("subagent ")),
  };
};

const outboxOf = (run: { readonly state: string }): string =>
  join(run.state, "corvi", "claude-reporter", "outbox", "reviewer-1");

const queuedTurns = async (run: { readonly state: string }): Promise<readonly string[]> =>
  (await readdir(outboxOf(run)).catch(() => [])).filter((name) => name.endsWith(".json"));

test("a turn Corvi refuses at first is retried by the hook until it is recorded", async () => {
  const run = await subagentSession("relay-retry", ["Looks good."]);
  await writeFile(join(run.dir, "down"), "2");
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  await waitFor("the relayed turn", async () => (await run.relayed()).length >= 1);
  await run.exit();
  expect(await lines(join(run.dir, "refused.log"))).toHaveLength(2);
  expect(await run.relayed()).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key claude-stop-s-relay-retry-a1 --json -- Looks good.",
  ]);
  expect(await queuedTurns(run)).toEqual([]);
});

test("a turn the hook cannot deliver in its budget waits in the outbox, and the reporter delivers it in order", async () => {
  const run = await subagentSession("relay-queued", ["First answer.", "Second answer."], {
    CORVI_RELAY_BUDGET_MS: "0",
  });
  await writeFile(join(run.dir, "down"), "always");
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  await waitFor("the first turn queued", async () => (await queuedTurns(run)).length === 1);
  // The second turn writes its own entry, so it is named apart from the first.
  await appendFile(
    run.transcript,
    `\n${JSON.stringify({ type: "assistant", uuid: "a2", message: { content: "Second answer." } })}`,
  );
  await run.step(2);
  await run.step(3);
  await waitFor("the second turn queued", async () => (await queuedTurns(run)).length === 2);
  // The second turn queued behind the first without an attempt of its own: the hook only tried
  // the first, and the reporter only ever sends the oldest.
  const refused = await lines(join(run.dir, "refused.log"));
  expect(refused.every((line) => line.endsWith("-- First answer."))).toBe(true);
  expect(await readFile(join(run.dir, "corvi.log"), "utf8")).toContain("queued for the reporter");

  await rm(join(run.dir, "down"));
  await waitFor("both turns relayed", async () => (await run.relayed()).length >= 2);
  await waitFor("the outbox emptied", async () => (await queuedTurns(run)).length === 0);
  await run.exit();
  expect(await run.relayed()).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key claude-stop-s-relay-queued-a1 --json -- First answer.",
    "subagent turn --subagent reviewer-1 --idempotency-key claude-stop-s-relay-queued-a2 --json -- Second answer.",
  ]);
});

test("a reporter whose Claude is gone still delivers a queued turn within its grace period", async () => {
  const run = await subagentSession("relay-grace", ["Last words."], {
    CORVI_RELAY_BUDGET_MS: "0",
    CORVI_RELAY_GRACE_MS: "60000",
  });
  await writeFile(join(run.dir, "down"), "always");
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  await waitFor("the turn queued", async () => (await queuedTurns(run)).length === 1);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).includes("status clear"));
  await rm(join(run.dir, "down"));
  await waitFor("the queued turn relayed", async () => (await run.relayed()).length >= 1);
  await waitFor("the outbox emptied", async () => (await queuedTurns(run)).length === 0);
  expect(await run.relayed()).toEqual([
    "subagent turn --subagent reviewer-1 --idempotency-key claude-stop-s-relay-grace-a1 --json -- Last words.",
  ]);
});

test("a stopped session that a finished task wakes is working again before any hook fires", async () => {
  const line = (entry: unknown): string => `${JSON.stringify(entry)}\n`;
  const transcript = join(root, "resume-transcript.jsonl");
  await writeFile(
    transcript,
    line({ type: "user", message: { content: "go" }, turnPosition: { promptIndex: 1, turnIndex: 1 } }) +
      line({ type: "assistant", message: { content: [{ type: "text", text: "Done for now." }] } }),
  );
  const run = await session("resume", [
    { hook: "UserPromptSubmit", input: { prompt: "go" } },
    { hook: "Stop", input: { last_assistant_message: "Done for now.", transcript_path: transcript } },
    { hook: "Stop", input: { last_assistant_message: "Handled it.", transcript_path: transcript } },
  ]);
  await run.step(0);
  await publishedAfter(run.published, 1);
  await run.step(1);
  expect((await publishedAfter(run.published, 2)).at(-1)).toBe(
    "status waiting --reason done --name claude --message Done for now.",
  );
  // A local command's output and the stop hook's own entries start nothing.
  await appendFile(
    transcript,
    line({ type: "attachment", attachment: { type: "hook_success" } }) +
      line({ type: "user", message: { content: "<command-name>/config</command-name>" } }),
  );
  // Past two of the reporter's transcript checks (one a second).
  await Bun.sleep(2_500);
  expect(await lines(run.published)).toHaveLength(2);
  // The task's notification opens a turn, and no hook says so.
  await appendFile(
    transcript,
    line({
      type: "user",
      message: { content: "<task-notification>…</task-notification>" },
      turnOrigin: "task_notification",
      turnPosition: { promptIndex: 1, turnIndex: 2 },
    }),
  );
  expect((await publishedAfter(run.published, 3)).at(-1)).toBe("status working --name claude");
  // The woken turn answers, and stops: done, and watched again from after this answer.
  await appendFile(
    transcript,
    line({ type: "assistant", message: { content: [{ type: "text", text: "Handled it." }] } }),
  );
  await run.step(2);
  expect((await publishedAfter(run.published, 4)).at(-1)).toBe(
    "status waiting --reason done --name claude --message Handled it.",
  );
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(run.published)).toHaveLength(5);
});

test("hooks that run at once each get their own state: none is lost", async () => {
  const count = 6;
  const run = await session("together", [
    {
      together: Array.from({ length: count }, () => ({ hook: "UserPromptSubmit", input: { prompt: "go" } })),
    },
  ]);
  await run.step(0);
  const state = join(run.state, "corvi", "claude-reporter");
  await waitFor("every hook's write", async () => {
    const names = await readdir(state).catch(() => []);
    const file = names.find((name) => name.endsWith(".json"));
    if (file === undefined) return false;
    const written = JSON.parse(await readFile(join(state, file), "utf8").catch(() => "{}")) as {
      seq?: number;
    };
    return written.seq === count;
  });
  // Every hook found no reporter and started one: exactly one claimed the pid file, and the rest
  // stepped aside.
  await waitFor("every hook to finish", async () => Bun.file(join(run.dir, "done-0")).exists());
  await until(async () => (await reportersOf(run)).length, 1);
  const pidFile = join(state, (await readdir(state)).find((name) => name.endsWith(".pid")) ?? "");
  expect(await reportersOf(run)).toEqual([Number(await readFile(pidFile, "utf8"))]);
  await run.exit();
  await waitFor("the reporter's files to go", async () => (await readdir(state)).length === 0);
});

test("a reporter whose pid file another reporter took steps aside, leaving the files to it", async () => {
  const run = await session("displaced", [{ hook: "UserPromptSubmit", input: { prompt: "go" } }]);
  await run.step(0);
  expect(await publishedAfter(run.published, 1)).toEqual(["status working --name claude"]);
  const state = join(run.state, "corvi", "claude-reporter");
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
    expect.stringContaining(`claude reporter: reporter ${successor} took over Claude`),
  ]);
  // It published nothing more (no `clear` over its successor's state) and removed nothing.
  expect(await lines(run.published)).toEqual(["status working --name claude"]);
  expect(await readFile(pidFile, "utf8")).toBe(String(successor));
  expect((await readdir(state)).some((name) => name.endsWith(".json"))).toBe(true);
  await run.exit();
});

test("a run of failed publishes is logged once, and once more when a publish lands again", async () => {
  const run = await session("failing", [{ hook: "UserPromptSubmit", input: { prompt: "go" } }], {
    CORVI_STATUS_HEARTBEAT_MS: "50",
  });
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
    expect.stringContaining("claude reporter: status working failed: no Corvi server answered"),
  ]);

  const failed = (await lines(failures)).length;
  await rm(fail);
  await waitFor("the recovery line", async () => (await lines(log)).length >= 2);
  const recovered = /claude reporter: status published again after (\d+) failed$/.exec(
    (await lines(log))[1] ?? "",
  );
  expect(Number(recovered?.[1])).toBeGreaterThanOrEqual(failed);
  await run.exit();
  await waitFor("the reporter's clear", async () => (await lines(run.published)).at(-1) === "status clear");
  expect(await lines(log)).toEqual([
    expect.stringContaining("claude reporter: status working failed"),
    expect.stringContaining("claude reporter: status published again"),
  ]);
});

test("outside a Corvi terminal the hook prints nothing and writes nothing", async () => {
  const dir = join(root, "outside");
  await mkdir(dir, { recursive: true });
  const env: Record<string, string | undefined> = { ...process.env, XDG_STATE_HOME: join(dir, "state") };
  delete env.CORVI_SESSION_ID;
  const run = Bun.spawn(["sh", hook, "SessionStart"], {
    env,
    stdin: new TextEncoder().encode("{}"),
    stdout: "pipe",
  });
  expect(await run.exited).toBe(0);
  expect(await new Response(run.stdout).text()).toBe("");
  expect(await readdir(join(dir, "state")).catch(() => [])).toEqual([]);
});
