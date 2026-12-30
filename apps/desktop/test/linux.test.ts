import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { waitingIcon } from "../src/linux.ts";

test("the icon for what waits is the usual one with a dot over it", () => {
  const own = readFileSync(new URL("../../../assets/icon.svg", import.meta.url), "utf8");
  const waiting = waitingIcon(own);
  expect(waiting.match(/<circle /g)).toHaveLength(1);
  expect(waiting.trimEnd()).toEndWith("/></svg>");
  expect(waiting.replace(/<circle [^>]*>/, "").trimEnd()).toBe(own.trimEnd());
});
