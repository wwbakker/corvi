/** Projects that are shared: Corvi keeps a project's repository the same as the remote that the user set. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { budget, waitFor } from "@corvi/test-support/wait";
import { changeWith, pushedByColleague, worktree } from "../src/checkouts.ts";
import { standIn } from "../src/programs.ts";
import { git, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-sharing", {
  config: {
    machine: "desk",
    extensions: ["git"],
    workspaces: [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
      { id: "slow", name: "Slow" },
    ],
  },
  // The quiet minute, and a check of the remotes every fifth of it.
  env: { CORVI_PROJECTS_MS: "200" },
});
const { api } = corvi;

type Remote = {
  url: string;
  shared: boolean;
  ahead: number;
  behind: number;
  checked?: string;
  problem?: string;
};

/** An empty repository to share a project in. */
const bare = async (name: string, branch = "main"): Promise<string> => {
  const path = join(corvi.root(), "remotes", `${name}.git`);
  await git(corvi.root(), "init", "--quiet", "--bare", "-b", branch, path);
  return path;
};
const remoteNow = async (id: string): Promise<Remote> =>
  (await api.get(`/api/projects/${id}`)).body.history.remote;
const until = (what: string, accept: () => Promise<boolean>): Promise<void> =>
  waitFor(what, accept, budget(10_000));
const subjects = async (path: string): Promise<string[]> =>
  (await git(path, "log", "--format=%s")).split("\n");
const isLevel = async (id: string): Promise<boolean> => {
  const { ahead, behind, checked, problem } = await remoteNow(id);
  return ahead === 0 && behind === 0 && checked !== undefined && problem === undefined;
};
/** A project with a remote that has all of it, and a clone of that as another computer would have. */
const shared = async (
  title: string,
): Promise<{ id: string; path: string; remote: string; other: string }> => {
  const { id, path } = (await api.post("/api/projects", { title })).body;
  // What git calls its first branch is the user's to say.
  const remote = await bare(id, await git(path, "branch", "--show-current"));
  expect((await api.put(`/api/projects/${id}/remote`, { url: remote })).status).toBe(200);
  await until("the first push", () => isLevel(id));
  const other = join(corvi.root(), "elsewhere", id);
  await git(corvi.root(), "clone", "--quiet", remote, other);
  return { id, path, remote, other };
};
const commitElsewhere = async (other: string, file: string, text: string): Promise<void> => {
  await writeFile(join(other, file), text);
  await git(other, "add", "--all");
  await git(other, "commit", "--quiet", "-m", `Elsewhere: ${file}`);
};
const save = (
  project: string,
  file: string,
  text: string,
  baseRevision?: string,
): ReturnType<typeof api.put> =>
  api.put("/api/files/save", {
    root: { _tag: "project", workspace: "alpha", project },
    file,
    text,
    baseRevision,
  });

test("a project is pushed once it has a remote: what the user saves at once, and the rest once it is left alone", async () => {
  const { id, path, remote } = await shared("Pushed");
  expect(await remoteNow(id)).toMatchObject({ url: `file://${remote}`, shared: true });
  expect(await subjects(remote)).toEqual(["Create Pushed"]);

  await writeFile(join(path, "notes.md"), "One.\n");
  await until("the push of what was written", async () => (await subjects(remote)).length === 2);

  // An agent is at one file, while the user saves another.
  const { revision } = (await api.get(`/api/projects/${id}`)).body;
  await writeFile(join(path, "research.md"), "Half");
  expect((await api.patch(`/api/projects/${id}`, { revision, title: "Pushed on" })).status).toBe(200);
  expect(await git(path, "show", "--name-only", "--format=", "HEAD")).toBe("PROJECT.md");
  await until("the push of what was saved", async () =>
    (await git(remote, "show", "HEAD:PROJECT.md")).includes("Pushed on"),
  );
  await until("the rest", async () =>
    (await git(remote, "ls-tree", "--name-only", "HEAD")).includes("research.md"),
  );
  await until("an end to it", () => isLevel(id));
});

test("a file saved in the window is committed by itself, at once", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Saved" })).body;
  await writeFile(join(path, "by-hand.md"), "One.\n");
  const { revision } = (await api.get(`/api/projects/${id}`)).body;
  const text = await Bun.file(join(path, "PROJECT.md")).text();
  expect(await save(id, "PROJECT.md", `${text}\nMore.\n`, revision)).toMatchObject({ status: 200 });
  expect(await git(path, "show", "--name-only", "--format=", "HEAD")).toBe("PROJECT.md");
});

test("a project that cannot be looked at is told in the log once, and holds up no other", async () => {
  const [unread, next] = await Promise.all(
    ["Unread", "Unread next"].map(
      async (title): Promise<string> => (await api.post("/api/projects", { title })).body.path,
    ),
  );
  // It takes longer than the time between two looks, so the next is asked for while this one is busy, and is skipped.
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD $*" in "${unread} "*" status "*) sleep 0.3; echo "no status today" >&2; exit 1 ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  const told = (): number =>
    corvi.server().output().split(`could not look at ${unread}: no status today`).length - 1;
  await until("the log", async () => told() > 0);
  // It takes more than one look until a file was left alone.
  await writeFile(join(next!, "one.md"), "One.\n");
  await until("the commit in the next project", async () => (await subjects(next!)).length === 2);
  expect(told()).toBe(1);

  await rm(join(corvi.root(), "bin", "git"));
  await writeFile(join(unread!, "one.md"), "One.\n");
  await until("the commit once git answers", async () => (await subjects(unread!)).length === 2);
});

test("a git that hangs in a project's folder holds up no other errand", async () => {
  const { path } = (await api.post("/api/projects", { title: "Hanging" })).body;
  const source = await repositoryWithRemote(corvi.root(), "fetched");
  await changeWith(api, "SH-1", worktree(source));
  const [held, asked] = ["held-git", "asked-git"].map((name) => join(corvi.root(), name));
  await writeFile(held!, "");
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD" in "${path}") echo "$*" >>"${asked}"; while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  try {
    await until("the look", async () => existsSync(asked!));
    // The time of several looks more.
    await Bun.sleep(1_500);
    expect((await Bun.file(asked!).text()).trim().split("\n")).toHaveLength(1);

    // The card has what its remote has fetched, which is an errand too.
    await pushedByColleague(corvi.root(), "fetched", { "theirs.txt": "Theirs.\n" });
    const theirs = await git(source, "ls-remote", "origin", "refs/heads/main");
    await api.get(`/api/changes/SH-1/cards/git/items?path=${encodeURIComponent(source)}`);
    await until("the fetch for the card", async () =>
      theirs.startsWith(await git(source, "rev-parse", "refs/remotes/origin/main")),
    );

    await writeFile(join(path, "one.md"), "One.\n");
    await rm(held!);
    await until("the commit once git goes on", async () => (await subjects(path)).length === 2);
  } finally {
    // Else the tests after this one meet a server that still hangs.
    await rm(held!, { force: true });
    await rm(join(corvi.root(), "bin", "git"));
  }
});

test("a folder where git gives no answer is not made a repository, and a save in another project goes on", async () => {
  const { path } = (await api.post("/api/projects", { title: "Unanswered" })).body;
  const other = (await api.post("/api/projects", { title: "Unanswered beside" })).body;
  const [held, asked, made] = ["held-init", "asked-where", "made"].map((name) => join(corvi.root(), name));
  await writeFile(held!, "");
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD $*" in
"${path} "*" rev-parse "*) touch "${asked}"; kill -9 $$ ;;
"${path} "*" init "*) touch "${made}"; while [ -e "${held}" ]; do sleep 0.02; done ;;
esac
exec "${Bun.which("git")}" "$@"`,
  );
  let saving: Promise<unknown> = Promise.resolve();
  try {
    await until("the look", async () => existsSync(asked!));
    // The time of several looks more.
    await Bun.sleep(1_000);
    const text = await Bun.file(join(other.path, "PROJECT.md")).text();
    saving = save(other.id, "PROJECT.md", `${text}\nMore.\n`, other.revision);
    await until("the commit of the save", async () => (await subjects(other.path)).length === 2);
    expect(await saving).toMatchObject({ status: 200 });
    expect(existsSync(made!)).toBe(false);
    expect(corvi.server().output()).toContain(`could not look at ${path}: `);
  } finally {
    await rm(held!, { force: true });
    await rm(join(corvi.root(), "bin", "git"));
    await saving;
  }
});

test("what others pushed is taken in when nothing is new here", async () => {
  const { id, path, other } = await shared("Followed");
  await commitElsewhere(other, "theirs.md", "Theirs.\n");
  await git(other, "push", "--quiet");
  // Git writes the files before it moves the branch.
  await until("their commit", async () => (await subjects(path))[0] === "Elsewhere: theirs.md");
  expect(existsSync(join(path, "theirs.md"))).toBe(true);
  await until("an end to it", () => isLevel(id));
});

test("with commits on both sides nothing is merged until somebody did, and then it goes on by itself", async () => {
  const { id, path, remote, other } = await shared("Parted");
  const theirs = `origin/${await git(path, "branch", "--show-current")}`;
  await commitElsewhere(other, "theirs.md", "Theirs.\n");
  // Neither side sees the other in between.
  await rename(remote, `${remote}.away`);
  await writeFile(join(path, "ours.md"), "Ours.\n");
  await until("the commit", async () => (await subjects(path)).length === 2);
  await until("the refusal of git", async () => (await remoteNow(id)).problem !== undefined);
  expect((await remoteNow(id)).ahead).toBe(1);
  await git(other, "remote", "set-url", "origin", `${remote}.away`);
  await git(other, "push", "--quiet");
  await rename(`${remote}.away`, remote);
  await until(
    "both sides",
    async () => (await remoteNow(id)).problem?.includes(`git merge ${theirs}`) === true,
  );
  expect(await remoteNow(id)).toMatchObject({ ahead: 1, behind: 1 });
  expect(existsSync(join(path, "theirs.md"))).toBe(false);
  // It goes on with committing.
  await writeFile(join(path, "more.md"), "More.\n");
  await until("another commit", async () => (await subjects(path)).length === 3);
  expect((await subjects(remote))[0]).toBe("Elsewhere: theirs.md");

  await git(path, "merge", "--quiet", "-m", "Merge by hand", theirs);
  await until("the push of the merge", async () => (await subjects(remote))[0] === "Merge by hand");
  await until("an end to it", () => isLevel(id));
});

test("a remote out of reach is told with what git said, and tried again", async () => {
  const { id, path, remote } = await shared("Unreached");
  await rename(remote, `${remote}.away`);
  await until("a problem", async () => (await remoteNow(id)).problem !== undefined);
  expect((await remoteNow(id)).problem).toContain("does not appear to be a git repository");
  await writeFile(join(path, "meanwhile.md"), "One.\n");
  await until("the commit", async () => (await remoteNow(id)).ahead === 1);
  await rename(`${remote}.away`, remote);
  await until("the push", () => isLevel(id));
  expect((await subjects(remote)).length).toBe(2);
});

test("a remote with something else in it is refused, and so is what is no address", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Refused" })).body;
  const taken = await shared("Taken");
  const refused = await api.put(`/api/projects/${id}/remote`, { url: taken.remote });
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("not of this project");
  expect((await api.put(`/api/projects/${id}/remote`, { url: "ext::sh -c id" })).status).toBe(400);
  expect(
    (await api.put(`/api/projects/${id}/remote`, { url: join(corvi.root(), "nowhere.git") })).status,
  ).toBe(400);
  // The remote it has stays as it was.
  const kept = await shared("Kept");
  expect((await api.put(`/api/projects/${kept.id}/remote`, { url: taken.remote })).status).toBe(409);
  expect(await remoteNow(kept.id)).toMatchObject({
    url: `file://${kept.remote}`,
    shared: true,
    ahead: 0,
    behind: 0,
  });
  // Nothing is left of it.
  expect(await git(path, "remote")).toBe("");
  expect(await remoteNow(id)).toBeUndefined();
});

test("a step forward writes over nothing that the history here does not know", async () => {
  const { id, path, other } = await shared("Spared");
  await writeFile(join(path, ".gitignore"), "secret.txt\nplace\n");
  await until(
    "the push of what is ignored",
    async () => (await subjects(path)).length === 2 && (await isLevel(id)),
  );
  await writeFile(join(path, "secret.txt"), "Mine.\n");
  await git(other, "pull", "--quiet");
  await writeFile(join(other, "secret.txt"), "Theirs.\n");
  await git(other, "add", "--force", "secret.txt");
  await git(other, "commit", "--quiet", "-m", "Theirs");
  await git(other, "push", "--quiet");
  await until("the refusal", async () => (await remoteNow(id)).problem?.includes("secret.txt") === true);
  expect(await Bun.file(join(path, "secret.txt")).text()).toBe("Mine.\n");
  await rename(join(path, "secret.txt"), join(path, "place"));
  await until("their file", async () => existsSync(join(path, "secret.txt")) && (await isLevel(id)));

  // The same for a file where a folder has to be.
  await Bun.write(join(other, "place", "one.md"), "One.\n");
  await git(other, "add", "--force", "place/one.md");
  await git(other, "commit", "--quiet", "-m", "A folder");
  await git(other, "push", "--quiet");
  await until("the refusal", async () => (await remoteNow(id)).problem?.includes("place") === true);
  expect(await Bun.file(join(path, "place")).text()).toBe("Mine.\n");
});

test("a record that became a link out of the project is not read, and the remote can put it right", async () => {
  const { id, path, other } = await shared("Linked");
  const outside = join(corvi.root(), "outside.md");
  await writeFile(outside, "---\ntitle: Outside\n---\n");
  await rm(join(other, "PROJECT.md"));
  await symlink(outside, join(other, "PROJECT.md"));
  await git(other, "commit", "--quiet", "--all", "-m", "A link");
  await git(other, "push", "--quiet");
  const listed = async (): Promise<{ title: string; problem?: string }> =>
    (await api.get("/api/projects")).body.projects.find((one: { id: string }) => one.id === id);
  await until("the link", async () => (await listed()).problem !== undefined);
  expect(await readlink(join(path, "PROJECT.md"))).toBe(outside);
  expect((await listed()).title).not.toBe("Outside");
  await git(other, "revert", "--no-edit", "HEAD");
  await git(other, "push", "--quiet");
  await until("the record", async () => (await listed()).title === "Linked");
});

test("a remote that does not answer holds up nothing else, and leaving it meanwhile lets nothing out", async () => {
  const held = join(corvi.root(), "held");
  const asked = join(corvi.root(), "asked");
  // It says that it was asked, and goes on once nobody holds it.
  const ssh = join(corvi.root(), "slow-ssh");
  await writeFile(
    ssh,
    `echo asked >>"${asked}"\nwhile [ -e "${held}" ]; do sleep 0.02; done\nfor last; do :; done\neval "$last"\n`,
  );
  const { id, path } = (await api.post("/api/projects?workspace=slow", { title: "Slow" })).body;
  const remote = await bare("slow", await git(path, "branch", "--show-current"));
  await git(path, "config", "core.sshCommand", `sh "${ssh}"`);
  const url = `/api/projects/${id}/remote?workspace=slow`;
  expect(await api.put(url, { url: `ssh://box${remote}` })).toMatchObject({ status: 200 });
  const now = async (): Promise<Remote> =>
    (await api.get(`/api/projects/${id}?workspace=slow`)).body.history.remote;
  await until("the first push", async () => (await now()).checked !== undefined && (await now()).ahead === 0);

  await writeFile(held, "");
  await writeFile(asked, "");
  await writeFile(join(path, "secret.md"), "A password.\n");
  await until("the question", async () => (await now()).ahead === 1 && (await Bun.file(asked).text()) !== "");
  // Another project goes on.
  const other = await shared("Beside");
  await writeFile(join(other.path, "one.md"), "One.\n");
  await until("the push of another", async () => (await subjects(other.remote)).length === 2);

  expect((await api.delete(url)).body.history.remote.shared).toBe(false);
  await rm(held);
  await Bun.sleep(1_000);
  expect(await subjects(remote)).toEqual(["Create Slow"]);
  expect(await now()).toMatchObject({ shared: false, ahead: 0 });

  // Nor is it stopped while it is being set, which would turn it on again.
  await writeFile(held, "");
  await writeFile(asked, "");
  const setting = api.put(url, { url: `ssh://box${remote}` });
  await until("the question", async () => (await Bun.file(asked).text()) !== "");
  expect((await api.delete(url)).status).toBe(409);
  await rm(held);
  expect((await setting).status).toBe(200);
  expect((await now()).shared).toBe(true);
});

test("a remote that is left alone is neither pushed to nor asked, and can be used again", async () => {
  const { id, path, remote } = await shared("Left");
  const left = await api.delete(`/api/projects/${id}/remote`);
  expect(left.body.history.remote).toEqual({ url: `file://${remote}`, shared: false, ahead: 0, behind: 0 });
  await writeFile(join(path, "own.md"), "Own.\n");
  await until("the commit", async () => (await subjects(path)).length === 2);
  await Bun.sleep(1_000);
  expect(await subjects(remote)).toHaveLength(1);
  expect((await api.put(`/api/projects/${id}/remote`, { url: remote })).status).toBe(200);
  await until("the push", async () => (await subjects(remote)).length === 2);
});

/** Another computer's project, in a repository of its own. */
const theirs = async (name: string, files: Record<string, string>): Promise<string> => {
  const remote = await bare(name);
  const other = join(corvi.root(), "elsewhere", name);
  await git(corvi.root(), "clone", "--quiet", remote, other);
  for (const [file, text] of Object.entries(files)) await Bun.write(join(other, file), text);
  await git(other, "add", "--all");
  await git(other, "commit", "--quiet", "-m", "Begin");
  await git(other, "push", "--quiet", "origin", "HEAD:main");
  return remote;
};
const imported = (url: string, workspace = "alpha"): ReturnType<typeof api.post> =>
  api.post(`/api/project-imports?workspace=${workspace}`, { url });

test("a project is imported under the name of its repository, and runs nothing before the user approved it", async () => {
  const ran = join(corvi.root(), "ran");
  const script = `---\nlabel: Nightly\ntarget: new\ncron: "* * * * *"\ncronRunner: desk\n---\ntouch ${ran}\n`;
  const remote = await theirs("Their Shop", {
    "PROJECT.md": "---\ntitle: The shop\n---\nAbout it.\n",
    "nightly.script.md": script,
    "slow.query.md": "---\nlabel: Slow\ninput: command\n---\ntrue\n",
    "ask.prompt.md": "Ask.\n",
    "mine.harness.md": "---\nharness: claude\n---\n",
  });
  const answer = await imported(remote, "beta");
  expect(answer.status).toBe(201);
  expect(answer.body).toMatchObject({
    project: {
      id: "their-shop",
      title: "The shop",
      workspace: "beta",
      history: { remote: { shared: true, ahead: 0, behind: 0 } },
    },
    scripts: ["nightly.script.md", "slow.query.md"],
    profiles: ["mine.harness.md"],
    schedules: ["nightly.script.md"],
  });
  const { schedules } = (await api.get("/api/projects/their-shop/schedules?workspace=beta")).body;
  expect(schedules).toHaveLength(1);
  expect(schedules[0]).toMatchObject({ id: "nightly.script.md", approved: false });
  expect(schedules[0]).not.toHaveProperty("next");
  expect(
    await api.post("/api/projects/their-shop/schedules/nightly.script.md/run?workspace=beta", {}),
  ).toMatchObject({
    status: 400,
    body: { error: expect.stringContaining("approval") },
  });
  expect(existsSync(ran)).toBe(false);
  // It is shared from the start.
  await writeFile(join(answer.body.project.path, "ours.md"), "Ours.\n");
  await until("the push", async () => (await subjects(remote)).length === 2);

  const again = await imported(remote, "beta");
  expect(again.status).toBe(409);
  expect(again.body.error).toContain("already a folder");
});

test("a repository without PROJECT.md is no project, and leaves nothing behind", async () => {
  const remote = await theirs("plain", { "README.md": "Plain.\n" });
  const refused = await imported(remote);
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain("PROJECT.md");
  expect((await imported(join(corvi.root(), "remotes", "nowhere.git"))).status).toBe(400);
  const folder = join(corvi.root(), "projects", "alpha");
  expect(
    await Array.fromAsync(
      new Bun.Glob("*{plain,nowhere}*").scan({ cwd: folder, dot: true, onlyFiles: false }),
    ),
  ).toEqual([]);
});

test("a project may be called import", async () => {
  expect((await api.post("/api/projects", { title: "Import" })).body.id).toBe("import");
  expect((await api.get("/api/projects/import")).status).toBe(200);
});
