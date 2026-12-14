import { expect, test } from "bun:test";

import { isChangeRecord, isChangeShelf } from "../src/files.ts";

/** The change folder's records and shelves: one rule for the server that refuses them and the Files
 * tab that offers nothing it would refuse. */
test("a record is a JSON file at the top of the change folder, whatever its case", () => {
  for (const path of ["change.json", "operations.json", "CHANGE.JSON", "plan.Json"])
    expect([path, isChangeRecord(path)]).toEqual([path, true]);
  for (const path of ["notes/x.json", "extensions/notes/data.json", "PLAN.md", "workflow.yaml", "json", ""])
    expect([path, isChangeRecord(path)]).toEqual([path, false]);
});

test("the shelves are the shelves folder and all in it, whatever its case, and nothing named like it", () => {
  for (const path of ["shelves", "shelves/api/kept.patch", "Shelves/a.patch"])
    expect([path, isChangeShelf(path)]).toEqual([path, true]);
  for (const path of ["shelvesx/a", "notes/shelves.md", "notes/shelves/a.patch", ""])
    expect([path, isChangeShelf(path)]).toEqual([path, false]);
});
