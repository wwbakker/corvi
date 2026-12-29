import { expect, test } from "bun:test";
import { outcomeOf } from "../../../scripts/test-offload.ts";

test("a job without the runner's own result says nothing about the tests", () => {
  expect(outcomeOf(0, "scripts/test-run.ts: passed")).toBe("passed");
  expect(outcomeOf(1, "(fail) one\nscripts/test-run.ts: FAILED (exit 1)")).toBe("FAILED");
  expect(outcomeOf(255, "the machine was lost")).toBe("no result");
});
