/** Git repositories for a test: real ones, in the test's own folder. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const run = Bun.spawn(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} ended with ${code}: ${err}`);
  return out.trim();
};

/** A repository with one commit on `main`. */
export const repository = async (root: string, name: string): Promise<string> => {
  const path = join(root, "repositories", name);
  await mkdir(path, { recursive: true });
  await git(path, "init", "--quiet", "-b", "main");
  await writeFile(join(path, "README.md"), `${name}\n`);
  await git(path, "add", ".");
  await git(path, "commit", "--quiet", "-m", "init");
  return path;
};

/** Where the remote of a repository is: a folder here, whose path reads as an address of GitHub's. */
export const remoteOf = (root: string, name: string): string =>
  join(root, "remotes", "github.com", "acme", `${name}.git`);

/** The same, with a remote it was pushed to: a bare repository beside it. */
export const repositoryWithRemote = async (root: string, name: string): Promise<string> => {
  const path = await repository(root, name);
  const remote = remoteOf(root, name);
  await git(root, "clone", "--bare", "--quiet", path, remote);
  await git(path, "remote", "add", "origin", remote);
  await git(path, "fetch", "--quiet", "origin");
  await git(path, "branch", "--quiet", "--set-upstream-to=origin/main", "main");
  await git(path, "remote", "set-head", "origin", "main");
  return path;
};
