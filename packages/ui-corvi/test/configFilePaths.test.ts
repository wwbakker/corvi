import { expect, test } from "bun:test";

import { copyPathIn, newFilePath, type ConfigPlace } from "../src/config-files/configFiles.ts";

/** Where a new file goes, as the server places it: where it is named, in a workspace or a
 * checkout's `.corvi/` alike. */
const place = (source: "workspace" | "repository"): ConfigPlace =>
  ({
    id: source,
    label: source,
    source,
    client: undefined as never,
    root: { _tag: "workspace", workspace: "default" },
  }) as ConfigPlace;

test("a new file goes where it is named, a nested name too", () => {
  expect(newFilePath(place("workspace"), "step", "review")).toBe("review.step.md");
  expect(newFilePath(place("workspace"), "step", "team/review")).toBe("team/review.step.md");
  expect(newFilePath(place("repository"), "workflow", "team/feature")).toBe("team/feature.workflow.yaml");
});

test("a copy keeps its path, and a file with no type has none to keep", () => {
  expect(copyPathIn("team/review.step.md")).toBe("team/review.step.md");
  expect(copyPathIn("notes.md")).toBeUndefined();
});
