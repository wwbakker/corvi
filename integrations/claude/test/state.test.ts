import { afterAll, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { readState } from "../src/node/state.ts";
import { testTempDir } from "@corvi/test-support/temp";

const root = await testTempDir("claude-state");

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A state file written as given, read back as the reporter reads it. */
const read = async (name: string, written: unknown): Promise<ReturnType<typeof readState>> => {
  const path = join(root, `${name}.json`);
  await writeFile(path, JSON.stringify(written));
  return readState(path);
};

test("a blocked state is read with the children its hook listed at the prompt", async () => {
  expect(
    await read("blocked", {
      seq: 3,
      status: "waiting",
      reason: "input",
      blocked: true,
      childrenAtPrompt: [10, 11],
    }),
  ).toEqual({ seq: 3, status: "waiting", reason: "input", blocked: true, childrenAtPrompt: [10, 11] });
});

test("children at a prompt are dropped from a state that is not blocked, or that are not pids", async () => {
  expect(await read("not-blocked", { seq: 4, status: "working", childrenAtPrompt: [10] })).toEqual({
    seq: 4,
    status: "working",
  });
  for (const [name, children] of [
    ["negative", [10, -1]],
    ["fraction", [10.5]],
    ["text", ["10"]],
    ["not-a-list", 10],
  ] as const) {
    expect(
      await read(name, { seq: 5, status: "waiting", blocked: true, childrenAtPrompt: children }),
    ).toEqual({ seq: 5, status: "waiting", blocked: true });
  }
});
