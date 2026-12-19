import { afterEach, expect, test } from "bun:test";

import { childrenOf } from "../src/node/children.ts";
import { commandOf } from "../src/node/processes.ts";

/**
 * A process's children and command line, looked up among real processes: through `/proc` on Linux,
 * and through `ps` on macOS, where CI's `test-macos` job runs this file too.
 */

const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill();
    await child.exited;
  }
});

/** A child of this process that has printed, so it runs its own program by now, and that ends when
 * it is killed. */
const startChild = async (marker: string): Promise<number> => {
  const child = Bun.spawn(["sh", "-c", "echo ready; read -r _; true", marker], {
    stdin: "pipe",
    stdout: "pipe",
  });
  children.push(child);
  await child.stdout.getReader().read();
  return child.pid;
};

test("a process's children are listed while they run, and only its own", async () => {
  const first = await startChild("first");
  const second = await startChild("second");
  const listed = childrenOf(process.pid);
  expect(listed).toContain(first);
  expect(listed).toContain(second);
  expect(childrenOf(first)).toEqual([]);

  const [ended] = children.splice(0, 1);
  ended?.kill();
  await ended?.exited;
  expect(childrenOf(process.pid)).not.toContain(first);
  expect(childrenOf(process.pid)).toContain(second);
});

test("a process's command line is read whole, and not at all once it is gone", async () => {
  // Longer than a terminal is wide: a lookup cut to its width would lose the end.
  const marker = `marker-${"x".repeat(300)}-end`;
  const pid = await startChild(marker);
  expect(commandOf(pid)).toContain(marker);

  const [ended] = children.splice(0, 1);
  ended?.kill();
  await ended?.exited;
  expect(commandOf(pid)).toBeUndefined();
});
