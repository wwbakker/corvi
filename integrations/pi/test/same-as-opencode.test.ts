/** What pi's extension and opencode's plugin both do is in each of them, as neither can import from outside its own
 * folder: this keeps the copies the same. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstSentence as ofOpencode } from "../../opencode/src/agent-state.ts";
import { firstSentence as ofPi } from "../src/agent-state.ts";

test.each(["src/relay-core.ts", "src/inbox-core.ts", "src/node/log.ts"])("%s is the same file", (file) => {
  const read = (agent: string): string => readFileSync(join(import.meta.dir, "../..", agent, file), "utf8");
  expect(read("opencode")).toBe(read("pi"));
});

test("both cut a message to the same first sentence", () => {
  for (const said of [
    "  Done.\nThe tests pass.",
    "No end at all",
    "Is it? Yes!",
    `${"word ".repeat(60)}end.`,
    "",
  ])
    expect(ofOpencode(said)).toBe(ofPi(said));
});
