/** A change's harness choices were `userHarness` and `subagentHarness` in its `change.json` before
 * they named profiles. A record that already has the new key keeps it. */
import { join } from "node:path";

import { changeDirectories, editJsonFile, type JsonObject } from "./files.ts";
import type { Migration } from "./migration.ts";

/** The newest record format that could hold the old keys; a later one is not this migration's. */
const LAST_FORMAT = 3;

const withProfileKeys = (record: JsonObject): JsonObject => {
  const { userHarness, subagentHarness, ...rest } = record;
  if (userHarness === undefined && subagentHarness === undefined) return record;
  if (typeof record["formatVersion"] === "number" && record["formatVersion"] > LAST_FORMAT) return record;
  return {
    ...(typeof userHarness === "string" ? { userHarnessProfile: userHarness } : {}),
    ...(typeof subagentHarness === "string" ? { subagentHarnessProfile: subagentHarness } : {}),
    ...rest,
  };
};

export const changeHarnessProfiles: Migration = {
  id: "2026-12-22-change-harness-profiles",
  run: (config, { changeRoots }) => {
    for (const dir of changeDirectories(changeRoots)) editJsonFile(join(dir, "change.json"), withProfileKeys);
    return config;
  },
};
