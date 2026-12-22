/** A feedback entry's repositories were plain paths before they were checkout specs. A path becomes
 * a new clone on the change's own branch, and an empty one goes. */
import { join } from "node:path";

import { editJsonFile, isObject, namesIn, type JsonObject } from "./files.ts";
import type { Migration } from "./migration.ts";

const ENTRY_FILE = /^\d{8}-\d{6}-[a-z0-9]{4}\.json$/;

const withCheckoutSpecs = (entry: JsonObject): JsonObject => {
  const metadata = entry["metadata"];
  if (!isObject(metadata)) return entry;
  const repositories: unknown = metadata["repositories"];
  if (!Array.isArray(repositories) || !repositories.some((one) => typeof one === "string")) return entry;
  return {
    ...entry,
    metadata: {
      ...metadata,
      repositories: repositories.flatMap((one: unknown) => {
        if (typeof one !== "string") return [one];
        const path = one.trim();
        return path === "" ? [] : [{ path, location: "new", kind: "clone", branch: { kind: "change" } }];
      }),
    },
  };
};

export const feedbackRepositories: Migration = {
  id: "2026-12-22-feedback-repositories",
  run: (config, { workspacesDataDir }) => {
    for (const workspace of namesIn(workspacesDataDir)) {
      const directory = join(workspacesDataDir, workspace, "feedback");
      for (const name of namesIn(directory)) {
        if (ENTRY_FILE.test(name)) editJsonFile(join(directory, name), withCheckoutSpecs);
      }
    }
    return config;
  },
};
