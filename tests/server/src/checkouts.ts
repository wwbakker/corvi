/** Changes with checkouts, and the work people do in them and on their remote. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Api } from "./api.ts";
import { git, remoteOf } from "./repositories.ts";

/** In a server's environment: who commits what it is asked to commit. A run's git configuration names nobody. */
export const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

export type Checkout = { readonly path: string; readonly [field: string]: unknown };

/** A checkout of the repository in a folder of the change, on the change's own branch. */
export const worktree = (path: string, more: object = {}): Checkout => ({
  path,
  location: "new",
  branch: { kind: "change" },
  ...more,
});

/** The repository's own folder, switched to the change's branch. */
export const inPlace = (path: string): Checkout => ({
  path,
  location: "original",
  branch: { kind: "change" },
});

/** Make a change with these checkouts, and answer its folder. */
export const changeWith = async (
  api: Api,
  id: string,
  ...checkouts: readonly Checkout[]
): Promise<string> => {
  const made = await api.post("/api/changes", { id, checkouts });
  const failed = made.status === 201 && made.body.provision.find((part: { ok: boolean }) => !part.ok);
  if (made.status !== 201 || failed) throw new Error(`${id} was not made: ${made.status} ${made.text}`);
  return made.body.changeDir;
};

export const put = async (folder: string, files: Readonly<Record<string, string>>): Promise<void> => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};

/** Write files in a checkout and commit everything there. */
export const commit = async (
  folder: string,
  files: Readonly<Record<string, string>>,
  message = "work",
): Promise<void> => {
  await put(folder, files);
  await git(folder, "add", "--all");
  await git(folder, "commit", "--quiet", "-m", message);
};

/** A colleague pushes files to a branch of the remote of `name`. */
export const pushedByColleague = async (
  root: string,
  name: string,
  files: Readonly<Record<string, string>>,
  branch = "main",
): Promise<void> => {
  const folder = join(root, "colleague", `${name}-${crypto.randomUUID()}`);
  await git(root, "clone", "--quiet", "--branch", branch, remoteOf(root, name), folder);
  await commit(folder, files, "of a colleague");
  await git(folder, "push", "--quiet", "origin", branch);
};
