import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import { logLine } from "../src/node/log.ts";

/** Corvi reads what a pane shows, so an extension's own trouble goes to Corvi's log. */

test("a line is added to Corvi's log, with the time and who says it", async () => {
  const log = join(await testTempDir("log"), "log");
  await Bun.write(log, "there already\n");
  logLine("of a subagent", { CORVI_LOG: log, CORVI_SUBAGENT_ID: "sub-7", CORVI_SESSION_ID: "w-1" });
  logLine("of a terminal", { CORVI_LOG: log, CORVI_SESSION_ID: "w-1" });
  const [first, ...added] = (await readFile(log, "utf8")).trimEnd().split("\n");
  expect(first).toBe("there already");
  expect(added.map((line) => line.replace(/^\[\d{4}-\d\d-\d\dT[\d:.]+Z\]/, "[now]"))).toEqual([
    "[now] [sub-7] of a subagent",
    "[now] [w-1] of a terminal",
  ]);
});

test("outside Corvi it is said, and a log that cannot be written is not", async () => {
  using errors = captureErrors();
  logLine("no Corvi here", {});
  logLine("lost", { CORVI_LOG: join(await testTempDir("log"), "missing", "log") });
  expect(errors.lines).toEqual(["[corvi] no Corvi here"]);
});
