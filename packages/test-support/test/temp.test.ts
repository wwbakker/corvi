import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimRunPidFile,
  isRunToken,
  pidAlive,
  runPidPath,
  testRun,
  testTempBase,
  testTempBaseFor,
  testTempDir,
} from "../src/node/temp.ts";

/** What macOS's `$TMPDIR` looks like: a per-user path under `/var/folders`, long. */
const darwinTemp = "/var/folders/xx/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/T";

test("the base is short on macOS and the given temp elsewhere", () => {
  expect(testTempBaseFor("darwin", darwinTemp)).toBe("/tmp");
  expect(testTempBaseFor("linux", "/var/tmp")).toBe("/var/tmp");
  expect(testTempBaseFor("linux", "/tmp")).toBe("/tmp");
  // The live value, by property rather than by restating the function.
  expect(testTempBase()).toBe(process.platform === "darwin" ? "/tmp" : tmpdir());
});

test("a run token is two base36 words in full; a longer word is not a token", () => {
  // What `bun run test` mints (`date +%s.$$`) and what a lone test file mints (`testRun`).
  expect(isRunToken("1789425651.393504")).toBe(true);
  expect(isRunToken("m9k3x1.a1b2c3")).toBe(true);
  // A hand-set token the cleaner cannot read: no dot, uppercase, or an extra word.
  expect(isRunToken("clipA")).toBe(false);
  expect(isRunToken("abc")).toBe(false);
  expect(isRunToken("abc.defG")).toBe(false);
  expect(isRunToken("abc.def.ghi")).toBe(false);
});

test("a hand-set token the cleaner cannot read is refused; a temp dir carries the run's token", async () => {
  const saved = process.env.CORVI_TEST_RUN;
  try {
    process.env.CORVI_TEST_RUN = "clipA";
    expect(() => testRun()).toThrow("CORVI_TEST_RUN=clipA is not a run token");
  } finally {
    if (saved === undefined) delete process.env.CORVI_TEST_RUN;
    else process.env.CORVI_TEST_RUN = saved;
  }
  const token = testRun();
  expect(isRunToken(token)).toBe(true);
  const dir = await testTempDir("temp-token");
  try {
    expect(dir.startsWith(join(testTempBase(), `corvi-${token}-temp-token-`))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lone test process claims its run's pid-file, and a new token's when the token changes", async () => {
  // A process of its own, with its own temp base: this run's pid-file is already claimed, and the
  // claim is made once per process and token.
  const base = await testTempDir("temp-claim");
  try {
    const script = [
      'import { testRun, testTempBase } from "@corvi/test-support/temp";',
      "const first = testRun();",
      "process.env.CORVI_TEST_RUN = `${first}0`;",
      "const second = testRun();",
      "console.log(JSON.stringify({ base: testTempBase(), first, second, pid: process.pid }));",
    ].join("\n");
    const out = execFileSync("bun", ["-e", script], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, CORVI_TEST_RUN: "", TMPDIR: base },
      encoding: "utf8",
    });
    const run = JSON.parse(out.trim()) as { base: string; first: string; second: string; pid: number };
    try {
      expect(run.first).not.toBe(run.second);
      for (const token of [run.first, run.second])
        expect(readFileSync(runPidPath(run.base, token), "utf8").trim()).toBe(String(run.pid));
    } finally {
      // On macOS the base is /tmp, not TMPDIR: take back exactly what the process wrote.
      for (const token of [run.first, run.second]) await rm(runPidPath(run.base, token), { force: true });
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

/** A pid no process holds: past the range this system assigns, and checked rather than assumed. */
const deadPid = (): number => {
  for (let pid = 999_999; pid > 999_000; pid--) if (!pidAlive(pid)) return pid;
  throw new Error("no dead pid to test with");
};

test("a run's pid-file is claimed only when its pid is dead, and never written through", async () => {
  const dir = await testTempDir("clean-pid");
  try {
    // A live run's file stands: the wrapper's pid is left in place for a second claimant.
    const live = runPidPath(dir, "live.1");
    writeFileSync(live, String(process.pid));
    claimRunPidFile(dir, "live.1", process.pid + 1);
    expect(readFileSync(live, "utf8")).toBe(String(process.pid));

    // A crashed run's file, naming a dead pid, is taken over — otherwise the default purge reads
    // the live run as gone and ends its servers.
    const stale = runPidPath(dir, "stale.2");
    writeFileSync(stale, String(deadPid()));
    claimRunPidFile(dir, "stale.2", process.pid);
    expect(readFileSync(stale, "utf8")).toBe(String(process.pid));
    expect(lstatSync(stale).isFile()).toBe(true);

    // A link planted in the shared temp base is never written through: the target keeps its
    // content, and the link is left alone (or replaced by a regular file naming this run).
    const target = join(dir, "planted.txt");
    writeFileSync(target, "untouched");
    const linked = runPidPath(dir, "linked.3");
    symlinkSync(target, linked);
    claimRunPidFile(dir, "linked.3", process.pid);
    expect(readFileSync(target, "utf8")).toBe("untouched");
    const after = lstatSync(linked);
    if (after.isFile()) expect(readFileSync(linked, "utf8")).toBe(String(process.pid));
    else expect(after.isSymbolicLink()).toBe(true);

    // Anything that is not a file is left as it was rather than fought over.
    const blocked = runPidPath(dir, "dir.4");
    mkdirSync(blocked);
    claimRunPidFile(dir, "dir.4", process.pid);
    expect(lstatSync(blocked).isDirectory()).toBe(true);

    // A fifo at the path: the claim returns without blocking (a plain O_RDONLY open would wait for
    // a writer), the fifo stays a fifo, and nothing was written into it.
    const fifo = runPidPath(dir, "fifo.5");
    execFileSync("mkfifo", [fifo]);
    claimRunPidFile(dir, "fifo.5", process.pid);
    expect(lstatSync(fifo).isFIFO()).toBe(true);
    const probe = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const chunk = Buffer.alloc(32);
      let read = 0;
      try {
        read = readSync(probe, chunk);
      } catch (error) {
        // No writer yet: a non-blocking read with nothing to give.
        expect((error as NodeJS.ErrnoException).code).toBe("EAGAIN");
      }
      expect(read).toBe(0);
    } finally {
      closeSync(probe);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
