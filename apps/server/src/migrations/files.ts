/** Reading and rewriting files for the migrations. What is not there is skipped; what cannot be read
 * or written throws, so the migration is tried again. */
import { lstatSync, readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";

import type { RootPair } from "@corvi/changes/node";
import { writeAtomicSync } from "../capabilities/files.ts";

export type JsonObject = Readonly<Record<string, unknown>>;

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What `read` answers, or undefined when the path it reads is not there: nothing has the name, or a
 * file stands where a folder would be. Any other failure throws. */
const ifThere = <A>(read: () => A): A | undefined => {
  try {
    return read();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
};

/** What is at `path` itself, a link not followed; undefined when nothing is. */
export const entryAt = (path: string): Stats | undefined => ifThere(() => lstatSync(path));

/** The names in `dir`, or none when there is no such folder. */
export const namesIn = (dir: string): readonly string[] => ifThere(() => readdirSync(dir)) ?? [];

/** The folder of every change, active and archived. */
export const changeDirectories = (roots: readonly RootPair[]): readonly string[] => {
  const parents = new Set(roots.flatMap(({ root, archiveRoot }) => [root, archiveRoot]));
  return [...parents]
    .flatMap((parent) => namesIn(parent).map((name) => join(parent, name)))
    .filter((dir) => entryAt(join(dir, "change.json")) !== undefined);
};

/** Rewrite one JSON file with what `edit` answers; the same object leaves it as it is. A file that
 * does not hold a JSON object is left alone and said on stderr. */
export const editJsonFile = (path: string, edit: (value: JsonObject) => JsonObject): void => {
  const text = readFileSync(path, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (!isObject(value)) {
    console.error(`${path} was left as it is: it does not hold a JSON object`);
    return;
  }
  const next = edit(value);
  if (next === value) return;
  writeAtomicSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: statSync(path).mode & 0o777 });
};
