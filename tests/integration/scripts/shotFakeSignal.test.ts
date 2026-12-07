import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { browserAvailable } from "@corvi/test-support/browser";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { testTempBase, testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";

const REPO = join(import.meta.dir, "..", "..", "..");
const usable = await browserAvailable();

/** Every process's pid, parent and command line. */
const processes = (): { pid: number; parent: number; command: string }[] =>
  Bun.spawnSync(["ps", "-Aww", "-o", "pid=,ppid=,command="], { stdout: "pipe" })
    .stdout.toString()
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      return match === null
        ? []
        : [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] ?? "" }];
    });

/** Whether `pid` has a descendant whose command line holds `needle`. */
const hasDescendant = (pid: number, needle: string): boolean => {
  const all = processes();
  const under = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const one of all) {
      if (under.has(one.parent) && !under.has(one.pid)) {
        under.add(one.pid);
        grew = true;
      }
    }
  }
  return all.some((one) => one.pid !== pid && under.has(one.pid) && one.command.includes(needle));
};

/** Ctrl+C during `bun run shot:fake` once skipped its cleanup: Playwright's own SIGINT handler
 * exited the process (130) while the script's trap was still closing the browser, so the fake
 * server's stop and the temp dir's removal never ran. The script now launches its browser without
 * that handler (`launchBrowser({ ownsSigint: true })`). */
test.skipIf(!usable)(
  "Ctrl+C during shot:fake still removes what the run made",
  async () => {
    // A run of its own, so its temp dir can be told from every other test's.
    const token = `${Date.now().toString(36)}.sig${process.pid.toString(36)}`;
    const leftovers = (): string[] =>
      readdirSync(testTempBase()).filter((name) => name.startsWith(`corvi-${token}-shot-fake-`));
    const out = await testTempDir("shot-fake-signal");
    const shot = Bun.spawn(
      [
        "bun",
        "scripts/screens/shot-fake.ts",
        "/changes/demo/dashboard",
        // Never there: the run waits for it, with its page open, which is when the signal lands.
        "--click",
        ".no-such-control",
        "--out",
        join(out, "shot.png"),
      ],
      {
        cwd: REPO,
        env: { ...withoutPaneVariables(process.env), CORVI_TEST_RUN: token },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    try {
      await waitFor("shot:fake to have its page open", async () =>
        hasDescendant(shot.pid, "--type=renderer"),
      );
      expect(leftovers()).toHaveLength(1);
      shot.kill("SIGINT");
      expect(await shot.exited).toBe(130);
      expect(leftovers()).toEqual([]);
    } finally {
      shot.kill("SIGKILL");
      await shot.exited;
      for (const name of leftovers()) await rm(join(testTempBase(), name), { recursive: true, force: true });
      await rm(join(testTempBase(), `corvi-${token}.pid`), { force: true });
      await rm(out, { recursive: true, force: true });
    }
  },
  60_000,
);
