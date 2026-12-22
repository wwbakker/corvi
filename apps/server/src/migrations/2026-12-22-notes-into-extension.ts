/** A change's notes were a `notes.md` beside its `change.json` before the notes extension had a folder
 * of its own. Where that folder already has notes, those are the newer ones and the old file stays. */
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

import { changeDirectories, entryAt } from "./files.ts";
import type { Migration } from "./migration.ts";

/** Why a change's old notes cannot move, if they cannot. */
const obstacle = (dir: string): string | undefined => {
  if (!entryAt(join(dir, "notes.md"))?.isFile()) return "it is not a file of its own";
  for (const folder of ["extensions", join("extensions", "notes")]) {
    const found = entryAt(join(dir, folder));
    if (found !== undefined && !found.isDirectory()) return `${join(dir, folder)} is not a folder`;
  }
  const to = join(dir, "extensions", "notes", "notes.md");
  return entryAt(to) === undefined ? undefined : `${to} is already there`;
};

export const notesIntoExtension: Migration = {
  id: "2026-12-22-notes-into-extension",
  run: (config, { changeRoots }) => {
    for (const dir of changeDirectories(changeRoots)) {
      const from = join(dir, "notes.md");
      const to = join(dir, "extensions", "notes", "notes.md");
      if (entryAt(from) === undefined) continue;
      const why = obstacle(dir);
      if (why !== undefined) {
        console.error(`${from} was left where it is: ${why}`);
        continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    }
    return config;
  },
};
