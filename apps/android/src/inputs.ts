/** What the app is built from, and the id that names it. */
import { createHash } from "node:crypto";

/** What the app is made of, in `apps`: its own package, the part of the API, `glass`, the icons and the theme that it uses, and what says how
 * Blood builds them. The rest of the API and the window are left out, so that phones are not offered an update for those. */
export const PARTS = [
  "android",
  "api/phone",
  "glass",
  "window/icons",
  "window/theme",
  "workspace.blood",
  "package.lock",
] as const;

/** Files of those that do not end up in the app. */
const isLeftOut = (path: string): boolean =>
  /^[^/]+\/test\//.test(path) ||
  path.endsWith("_tests.blood") ||
  path.endsWith(".md") ||
  path === "android/package.json" ||
  path === "android/.gitignore";

/** The files the app is made of, from all that git knows of `PARTS`, in an order that is always the same. */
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
