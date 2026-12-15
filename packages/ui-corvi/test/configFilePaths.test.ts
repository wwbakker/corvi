import { expect, test } from "bun:test";

import { newFilePath, type ConfigPlace } from "../src/config-files/configFiles.ts";

/** Where a new file goes, as the server places it: in Global inside its type's folder, named with
 * or without that folder; elsewhere where it is named. */
const place = (source: "global" | "workspace"): ConfigPlace =>
  ({
    id: source,
    label: source,
    source,
    client: undefined as never,
    root: { _tag: "global" },
  }) as ConfigPlace;

test("a new Global file goes in its type's folder, a nested name too", () => {
  expect(newFilePath(place("global"), "step", "review")).toBe("workflow-steps/review.step.md");
  expect(newFilePath(place("global"), "step", "team/review")).toBe("workflow-steps/team/review.step.md");
  expect(newFilePath(place("global"), "step", "workflow-steps/team/review")).toBe(
    "workflow-steps/team/review.step.md",
  );
  expect(newFilePath(place("workspace"), "step", "team/review")).toBe("team/review.step.md");
});
