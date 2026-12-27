import { expect, test } from "bun:test";

import { projectOfWindowsKey, projectWindowsKey } from "../src/projects.ts";

test("a project's windows key names it, and nothing else reads as one", () => {
  expect(projectOfWindowsKey(projectWindowsKey("work", "notes"))).toEqual({
    workspace: "work",
    project: "notes",
  });
  for (const key of ["PROJ-1", "project", "project/work", "orchestrator/work/notes"])
    expect(projectOfWindowsKey(key)).toBeUndefined();
});
