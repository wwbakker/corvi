import { afterEach, expect, test } from "bun:test";

import { hookOwner } from "../src/node/processes.ts";

/**
 * Who a hook runs for (`integrations/*\/src/node/processes.ts`, pinned identical by
 * `relayParity.test.ts`), looked up among real processes. The stand-in for the agent is this test
 * process: like the agent, it is not a shell.
 */

/** Runs `$SCRIPT` in `$DEPTH` shells, one inside the other. The innermost prints its pid and waits
 * for its input to end; the `true` after each command keeps its shell from being replaced by it. */
const NESTED = `if [ "$DEPTH" -gt 1 ]; then DEPTH=$((DEPTH - 1)) sh -c "$SCRIPT"; else echo $$; cat > /dev/null; fi; true`;

/** A shell that starts another one and exits at once, orphaning it. The orphan prints its pid and
 * waits for its input to end (kept on descriptor 3: a background command's own input is empty). */
const ORPHANING = `exec 3<&0; sh -c 'echo $$; cat <&3 > /dev/null; true' & exit 0`;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Starts a shell script and answers the pid it prints, and when the shell itself exits. Every process in it
 * ends when its input does. */
const start = async (
  script: string,
  env: Readonly<Record<string, string>> = {},
): Promise<{ readonly pid: number; readonly exited: Promise<number> }> => {
  const shell = Bun.spawn(["sh", "-c", script], {
    env: { ...process.env, ...env },
    stdin: "pipe",
    stdout: "pipe",
  });
  const output = shell.stdout.getReader();
  cleanups.push(async () => {
    await shell.stdin.end();
    // The output ends once the last process holding it has: the orphan too.
    while (!(await output.read()).done);
    await shell.exited;
  });
  const { value } = await output.read();
  return { pid: Number(new TextDecoder().decode(value).trim()), exited: shell.exited };
};

const nested = async (depth: number): Promise<number> =>
  (await start(NESTED, { DEPTH: String(depth), SCRIPT: NESTED })).pid;

test("a hook's owner is the process above its wrapper shells", async () => {
  expect(hookOwner(process.pid)).toBe(process.pid);
  expect(hookOwner(await nested(1))).toBe(process.pid);
  expect(hookOwner(await nested(5))).toBe(process.pid);
});

test("more wrappers than the walk climbs have no owner, rather than the last one reached", async () => {
  expect(hookOwner(await nested(10))).toBeUndefined();
});

test("an orphaned wrapper has no owner: not itself, and not the process that adopted it", async () => {
  const { pid, exited } = await start(ORPHANING);
  await exited;
  expect(hookOwner(pid)).toBeUndefined();
});

test("init is never a hook's owner", () => {
  expect(hookOwner(1)).toBeUndefined();
});
