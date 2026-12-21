import type { Selection } from "../../app-root/api.ts";

/** The repository editor's three edits on a list of specs, for a caller that holds the list in
 * state: add a path as a new clone on the change's branch, drop one, patch one. */
export const addRepository = (repos: readonly Selection[], path: string): Selection[] =>
  repos.some((r) => r.path === path)
    ? [...repos]
    : [...repos, { path, location: "new", kind: "clone", branch: { kind: "change" } }];

export const removeRepository = (repos: readonly Selection[], path: string): Selection[] =>
  repos.filter((r) => r.path !== path);

export const patchRepository = (
  repos: readonly Selection[],
  path: string,
  patch: Partial<Selection>,
): Selection[] => repos.map((r) => (r.path === path ? { ...r, ...patch } : r));
