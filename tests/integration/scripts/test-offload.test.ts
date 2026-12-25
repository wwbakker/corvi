import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offloadCommand, shardsOf, TEST_PARTS, withoutPassed } from "../../../scripts/test-offload.ts";
import { shardProblem } from "../../../scripts/test-run.ts";

/** Parts that leave files out would still pass, so what they cover is pinned here. */

test("the parts are every group, each whole", () => {
  const groups = Map.groupBy(TEST_PARTS, (part) => part.args[0]);
  expect([...groups.keys()].sort()).toEqual(["e2e-rest", "e2e-terminal", "unit"]);
  for (const [mode, parts] of groups) {
    const whole = mode === "unit" ? [{ name: "unit", args: ["unit"] }] : shardsOf(mode!, parts.length);
    expect(parts).toEqual([...whole]);
  }
});

test("the test runner takes the arguments of every part", () => {
  for (const { args } of TEST_PARTS) {
    expect(shardProblem(args.slice(1), args[0] as "unit" | "e2e-rest" | "e2e-terminal")).toBeUndefined();
  }
});

test("a job runs its own part", () => {
  expect(offloadCommand(shardsOf("e2e-rest", 4)[2]!).at(-1)).toEndWith(
    "bun scripts/test-run.ts e2e-rest --shard=3/4",
  );
});

test("a failure is shown without what passed", () => {
  expect(withoutPassed("(pass) one [1ms]\nerror: no\n(fail) two\n")).toBe("error: no\n(fail) two\n");
});

test("the container has the versions this checkout asks for", () => {
  const dockerfile = readFileSync("offload.Dockerfile", "utf8");
  const tools = Object.fromEntries(
    readFileSync(".tool-versions", "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(" ")),
  );
  const { version } = JSON.parse(readFileSync("node_modules/playwright/package.json", "utf8"));
  expect(dockerfile).toContain(`/oven/bun:${tools.bun} `);
  expect(dockerfile).toContain(`/node:${tools.nodejs}-`);
  expect(dockerfile).toContain(` playwright@${version} `);
});
