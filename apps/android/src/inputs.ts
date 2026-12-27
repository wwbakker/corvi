/** What the app is built from, and the id that names it. */
import { createHash } from "node:crypto";

/** Files of this package that do not end up in the app. */
const isLeftOut = (path: string): boolean =>
  path.startsWith("test/") ||
  path.endsWith("_tests.blood") ||
  path.endsWith(".md") ||
  path === "package.json" ||
  path === ".gitignore";

/** The files the app is made of, from all that git knows here, in an order that is always the same. */
export const inputsOf = (paths: readonly string[]): readonly string[] =>
  [...new Set(paths)].filter((path) => !isLeftOut(path)).toSorted();

/** The id of the app these files make. Equal files give an equal id, wherever and whenever it is built,
 * which the APK itself does not. */
export const idOf = (
  files: readonly { readonly path: string; readonly contents: Uint8Array }[],
  debug: boolean,
): string => {
  const hash = createHash("sha256");
  for (const { path, contents } of files) hash.update(`${path}\0${contents.length}\0`).update(contents);
  return hash.digest("hex").slice(0, 16) + (debug ? "-debug" : "");
};

/** The Blood version a workspace file names. */
export const pinnedBlood = (workspace: string): string => {
  const version = /^\s*toolchain:\s*"([^"]+)"/m.exec(workspace)?.[1];
  if (version === undefined) throw new Error("workspace.blood names no toolchain");
  return version;
};
