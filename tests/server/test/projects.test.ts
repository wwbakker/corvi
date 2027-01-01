/** Projects: folders whose PROJECT.md is the record, with a history Corvi keeps. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { budget, waitFor } from "@corvi/test-support/wait";
import { standIn } from "../src/programs.ts";
import { git, remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-projects", {
  config: {
    repositoriesDirectory: "~/code",
    workspaces: [
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" },
      // For projects in a folder that is a link.
      { id: "linked", name: "Linked" },
      // Its folder for repositories is one itself.
      { id: "single", name: "Single", settings: { repositoriesDirectory: "~/code/shop" } },
      { id: "nested", name: "Nested", settings: { repositoriesDirectory: "~/../repositories/within" } },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  },
});
const { api } = corvi;

const subjects = async (path: string): Promise<string[]> =>
  (await git(path, "log", "--format=%s")).split("\n");
/** The folder of a workspace's projects is a link while this is at work, so that not everybody calls a project's folder the same. */
const withLinkedProjects = async (work: () => Promise<void>): Promise<void> => {
  const link = join(corvi.root(), "projects", "linked");
  const elsewhere = join(corvi.root(), "elsewhere");
  await mkdir(elsewhere, { recursive: true });
  await mkdir(join(corvi.root(), "projects"), { recursive: true });
  await symlink(elsewhere, link);
  try {
    await work();
  } finally {
    await rm(link);
  }
};
const save = (workspace: string, project: string, file: string, text: string): Promise<Answer> =>
  api.put("/api/files/save", { root: { _tag: "project", workspace, project }, file, text });

test("a new project is a folder with PROJECT.md and a first commit", async () => {
  const made = await api.post("/api/projects", {
    title: "Web Shop",
    // One repository, however its address is written, and never with a login.
    repositories: ["https://me:secret@github.com/acme/shop.git", " git@github.com:Acme/shop ", ""],
    about: "Sells things.",
  });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({
    id: "web-shop",
    title: "Web Shop",
    // What an older window or phone reads.
    repositories: ["https://github.com/acme/shop.git"],
    repositoryInfo: [{ id: "github.com/acme/shop", url: "https://github.com/acme/shop.git" }],
    archived: false,
    history: { latest: { subject: "Create Web Shop" }, uncommitted: 0 },
  });
  const record = await Bun.file(join(made.body.path, "PROJECT.md")).text();
  expect(record).toEndWith("\nSells things.\n");
  expect(record).not.toContain("secret");
  expect(await git(made.body.path, "log", "--format=%s")).toBe("Create Web Shop");
  expect((await api.get("/api/projects")).body.projects).toHaveLength(1);
  const { history, ...project } = (await api.get("/api/projects/web-shop")).body;
  expect((await api.get("/api/projects")).body.projects[0]).toEqual(project);
});

test("what was edited in its folder is counted until the history has it", async () => {
  const { path } = (await api.post("/api/projects", { title: "Edited" })).body;
  const history = async (): Promise<object> => (await api.get("/api/projects/edited")).body.history;
  expect(await history()).toMatchObject({ uncommitted: 0 });
  await Bun.write(join(path, "notes.md"), "One.\n");
  await Bun.write(join(path, "research", "one.md"), "Two.\n");
  expect(await history()).toMatchObject({ uncommitted: 2, latest: { subject: "Create Edited" } });
  await git(path, "add", "--all");
  await git(path, "commit", "--quiet", "-m", "By hand");
  expect(await history()).toMatchObject({ uncommitted: 0, latest: { subject: "By hand" } });
});

test("what the user's own ignore file keeps out of the history is told, until the project takes it back", async () => {
  const { path } = (await api.post("/api/projects", { title: "Left out" })).body;
  const history = async (): Promise<object> => (await api.get("/api/projects/left-out")).body.history;
  // In the configuration of this repository alone: the other tests share the server's home.
  const ignore = join(corvi.root(), "own-ignore");
  await Bun.write(ignore, "PLAN.md\n");
  await git(path, "config", "core.excludesFile", ignore);
  expect(await history()).not.toHaveProperty("leftOut");
  await Bun.write(join(path, "PLAN.md"), "One.\n");
  await Bun.write(join(path, "notes", "PLAN.md"), "Two.\n");
  expect(await history()).toMatchObject({ uncommitted: 0, leftOut: ["PLAN.md", "notes/PLAN.md"] });
  await Bun.write(join(path, ".gitignore"), "!PLAN.md\n");
  expect(await history()).not.toHaveProperty("leftOut");
  expect((await save("alpha", "left-out", "PLAN.md", "Three.\n")).status).toBe(200);
  await waitFor(
    "the commit",
    async () => (await git(path, "ls-files")).split("\n").includes("PLAN.md"),
    budget(10_000),
  );
});

test("what is not committed is told also when git does not say what is left out", async () => {
  const { path } = (await api.post("/api/projects", { title: "Half told" })).body;
  await Bun.write(join(path, "notes.md"), "One.\n");
  await standIn(
    corvi.root(),
    "git",
    `case "$PWD $* " in "${path} "*" --ignored=matching "*) kill -9 $$ ;; esac
exec "${Bun.which("git")}" "$@"`,
  );
  try {
    const { history } = (await api.get("/api/projects/half-told")).body;
    expect(history).toMatchObject({ uncommitted: 1, leftOutProblem: expect.stringContaining("status") });
    expect(history).not.toHaveProperty("leftOut");
    expect(history).not.toHaveProperty("problem");
  } finally {
    await rm(join(corvi.root(), "bin", "git"));
  }
});

test("several who ask for a new folder at once do not get in each other's way", async () => {
  for (let made = 1; made <= 20; made++) {
    await corvi.write(`projects/alpha/at-once-${made}/PROJECT.md`, "---\ntitle: At once\n---\n");
    const asked = Array.from({ length: 4 }, () => api.get(`/api/projects/at-once-${made}`));
    // Whoever comes first gives it its history. A failure of git would be told here.
    for (const { body } of await Promise.all(asked)) {
      expect(body.history.problem ?? "").toBe("");
      expect(body.history.uncommitted).toBe(1);
    }
    await rm(join(corvi.root(), "projects", "alpha", `at-once-${made}`), { recursive: true });
  }
});

test("a new project gets its first commit, whoever asks for it meanwhile", () =>
  withLinkedProjects(async () => {
    const path = join(corvi.root(), "projects", "linked", "asked-early");
    const [busy, refused] = ["making-it", "refused-it"].map((name) => join(corvi.root(), name));
    // A git that takes long to make this repository, and that does not wait for another one at it, as git before
    // `core.configLockTimeout`.
    await standIn(
      corvi.root(),
      "git",
      `git="${Bun.which("git")}"
case "$PWD $*" in
*"/asked-early "*" init "*)
  mkdir "${busy}" 2>/dev/null || { touch "${refused}"; echo "could not lock config file" >&2; exit 128; }
  sleep 0.3; "$git" "$@"; code=$?
  rmdir "${busy}"; exit $code ;;
esac
exec "$git" "$@"`,
    );
    const making = api.post("/api/projects?workspace=linked", { title: "Asked early" });
    await waitFor("its folder", async () => existsSync(join(path, "PROJECT.md")), budget(10_000));
    const [seen, files, made] = await Promise.all([
      api.get("/api/projects/asked-early?workspace=linked"),
      api.get("/api/files/list?root=project&workspace=linked&project=asked-early"),
      making,
    ]);
    expect(seen.body.history.problem ?? "").toBe("");
    expect(files.status).toBe(200);
    // A list of files does not say it when git refused.
    expect(existsSync(refused!)).toBe(false);
    expect(made.body.history.problem ?? "").toBe("");
    expect(made.body.history).toMatchObject({ latest: { subject: "Create Asked early" }, uncommitted: 0 });
  }));

// Nothing else commits here: the projects are looked at once a minute.
test("a file that the user saves is committed by itself, at once", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Saved" })).body;
  await Bun.write(join(path, "by-hand.md"), "One.\n");
  const text = await Bun.file(join(path, "PROJECT.md")).text();
  expect((await save("alpha", id, "PROJECT.md", `${text}\nMore.\n`)).status).toBe(200);
  await waitFor("the commit", async () => (await subjects(path)).length === 2, budget(10_000));
  expect(await git(path, "show", "--name-only", "--format=", "HEAD")).toBe("PROJECT.md");
  expect((await api.get(`/api/projects/${id}`)).body.history).toMatchObject({ uncommitted: 1 });
});

test("a save is answered while git hangs, and holds up nothing in another project", () =>
  withLinkedProjects(async () => {
    const hanging = (await api.post("/api/projects?workspace=linked", { title: "Hanging" })).body;
    const beside = (await api.post("/api/projects", { title: "Hanging beside" })).body;
    // More files than there are threads that commit, and than there are places for programs.
    const files = Array.from({ length: 10 }, (_, at) => `file-${at}.md`);
    for (const file of files) await Bun.write(join(hanging.path, file), "Before.\n");
    // What a schedule can start.
    const prompt = "---\nlabel: Tidy\ntarget: new\nstart: harness\n---\nTidy up.\n";
    await Bun.write(join(hanging.path, "tidy.prompt.md"), prompt);
    const [held, asked] = ["held-save", "asked-save"].map((name) => join(corvi.root(), name));
    await Bun.write(held!, "");
    await standIn(
      corvi.root(),
      "git",
      `case "$PWD" in */${hanging.id}) touch "${asked}"; while [ -e "${held}" ]; do sleep 0.02; done ;; esac
exec "${Bun.which("git")}" "$@"`,
    );
    // What a window asks after each save, with that project open. Git keeps the answers waiting.
    const reads: Promise<unknown>[] = [];
    let ended = 0;
    const read = (path: string): void => void reads.push(api.get(path).finally(() => ended++));
    try {
      for (const file of files) {
        expect((await save("linked", hanging.id, file, "After.\n")).status).toBe(200);
        read(`/api/projects/${hanging.id}?workspace=linked`);
        read(`/api/files/all?root=project&workspace=linked&project=${hanging.id}`);
      }
      const schedules = (id = ""): string => `/api/projects/${hanging.id}/schedules${id}?workspace=linked`;
      expect((await save("linked", hanging.id, "tidy.prompt.md", `${prompt}All.\n`)).status).toBe(200);
      const target = { kind: "prompt", key: "project:tidy" };
      const draft = { title: "Tidy", cron: "0 9 * * 1", target };
      const made = await api.post(schedules(), draft);
      expect(made.status).toBe(201);
      const { id, revision } = made.body;
      expect((await api.patch(schedules(`/${id}`), { revision, title: "Tidy all" })).status).toBe(200);
      const edit = { revision: hanging.revision, title: "Still hanging" };
      const edited = await api.patch(`/api/projects/${hanging.id}?workspace=linked`, edit);
      expect(edited).toMatchObject({ status: 200, body: { title: "Still hanging" } });
      // It does not say how its files stand in the history: that is git's to know.
      expect(edited.body).not.toHaveProperty("history");
      await waitFor("git to hang", async () => existsSync(asked!), budget(10_000));

      const text = await Bun.file(join(beside.path, "PROJECT.md")).text();
      expect((await save("alpha", beside.id, "PROJECT.md", `${text}\nMore.\n`)).status).toBe(200);
      await waitFor(
        "the commit beside it",
        async () => (await subjects(beside.path)).length === 2,
        budget(10_000),
      );

      expect((await api.get(`/api/projects/${beside.id}`)).body.history).toMatchObject({ uncommitted: 0 });
      // Not because one of those gave up, and left its place.
      expect(ended).toBe(0);

      await rm(held!);
      const saved = [...files, "PROJECT.md", "tidy.prompt.md"];
      const all = ["Create Hanging", ...saved.map((file) => `Update ${file}`)];
      await waitFor(
        "the commit of every save",
        async () => (await subjects(hanging.path)).length === all.length,
        budget(10_000),
      );
      expect((await subjects(hanging.path)).sort()).toEqual(all.sort());
    } finally {
      await rm(held!, { force: true });
      await Promise.all(reads);
      await rm(join(corvi.root(), "bin", "git"));
    }
  }));

test("a project says that its history is not known when git does not say all of it", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Unanswered" })).body;
  const history = async (): Promise<unknown> => (await api.get(`/api/projects/${id}`)).body.history;
  const latest = { subject: "Create Unanswered" };
  try {
    for (const word of ["rev-parse", "log", "get-url", "status"]) {
      await standIn(
        corvi.root(),
        "git",
        `case "$PWD $* " in "${path} "*" ${word} "*) kill -9 $$ ;; esac
exec "${Bun.which("git")}" "$@"`,
      );
      const problem = expect.stringContaining(word);
      // What changed is asked last, and says nothing of the rest.
      if (word === "status") expect(await history()).toMatchObject({ latest, problem });
      else expect(await history()).toEqual({ unknown: true, uncommitted: 0, problem });
    }
  } finally {
    await rm(join(corvi.root(), "bin", "git"));
  }
  expect(await history()).toMatchObject({ latest, uncommitted: 0 });
});

test("a project with a damaged history does not say that nothing is committed", async () => {
  const { id, path } = (await api.post("/api/projects", { title: "Damaged" })).body;
  const commit = (await git(path, "rev-parse", "HEAD")).trim();
  await rm(join(path, ".git", "objects", commit.slice(0, 2), commit.slice(2)));
  const { status, body } = await api.get(`/api/projects/${id}`);
  expect(status).toBe(200);
  expect(body.history).toEqual({ unknown: true, uncommitted: 0, problem: expect.any(String) });
});

test("a taken name, a title that names no folder and a relative repository are refused", async () => {
  expect((await api.post("/api/projects", { title: "web shop" })).status).toBe(409);
  for (const body of [{ title: " " }, { title: "!!!" }, { title: "Other", repositories: ["here"] }, {}])
    expect((await api.post("/api/projects", body)).status).toBe(400);
});

test("an edit changes its field and leaves the rest of the file as written", async () => {
  const path = join(corvi.root(), "projects");
  const { workspace } = (await api.get("/api/projects/web-shop")).body;
  const file = join(path, workspace, "by-hand", "PROJECT.md");
  const text =
    '---\n# mine\ntitle: "By hand" # said so\nowner: me\nrepositories:\n  - https://github.com/acme/a\n---\n\nText: here.\n';
  await Bun.write(file, text);
  const { revision } = (await api.get("/api/projects/by-hand")).body;
  const edited = await api.patch("/api/projects/by-hand", { revision, title: "By me" });
  expect(edited.status).toBe(200);
  expect(edited.body.title).toBe("By me");
  const after = await Bun.file(file).text();
  for (const line of text.split("\n").filter((line) => !line.startsWith("title:")))
    expect(after).toContain(line);
  // What it says goes for the version that was read.
  expect((await api.patch("/api/projects/by-hand", { title: "By nobody" })).status).toBe(409);
});

test("a project says its own defaults, and gives them back to its workspace, in the file as it was written", async () => {
  const { workspace } = (await api.get("/api/projects/web-shop")).body;
  const before =
    "---\ntitle: Chooses # ours\nowner: me\nharnessProfileDefaults:\n  # not yet\n  later: 1\n---\n\nWhy: it does.\n";
  const file = await corvi.write(`projects/${workspace}/chooses/PROJECT.md`, before);
  const edit = async (body: object): Promise<Answer> => {
    const { revision } = (await api.get("/api/projects/chooses")).body;
    return api.patch("/api/projects/chooses", { revision, ...body });
  };
  expect((await api.get("/api/projects/chooses")).body).not.toHaveProperty("defaultWorkflow");

  const set = await edit({
    defaultWorkflow: "project:flow",
    harnessProfileDefaults: { user: "workspace:mine" },
  });
  expect(set.body).toMatchObject({
    defaultWorkflow: "project:flow",
    harnessProfileDefaults: { user: "workspace:mine" },
  });
  const other = await edit({ harnessProfileDefaults: { user: "workspace:other", subagents: "harness:pi" } });
  expect(other.body.harnessProfileDefaults).toEqual({ user: "workspace:other", subagents: "harness:pi" });
  // What an edit does not name stays as it is.
  expect(other.body.defaultWorkflow).toBe("project:flow");
  for (const line of before.split("\n")) expect(await Bun.file(file).text()).toContain(line);

  expect((await edit({ harnessProfileDefaults: { user: null } })).status).toBe(200);
  // Each by itself, as a client sends them.
  const without = await edit({ defaultWorkflow: null });
  expect(without.status).toBe(200);
  expect(without.body).not.toHaveProperty("defaultWorkflow");
  const last = await edit({ harnessProfileDefaults: { subagents: null } });
  expect(last.status).toBe(200);
  expect(last.body).not.toHaveProperty("harnessProfileDefaults");
  expect(await Bun.file(file).text()).toBe(before);
});

test("an edit made against an older version is refused", async () => {
  const { revision } = (await api.get("/api/projects/web-shop")).body;
  const [one, two] = await Promise.all([
    api.patch("/api/projects/web-shop", { revision, title: "One" }),
    api.patch("/api/projects/web-shop", { revision, title: "Two" }),
  ]);
  expect([one.status, two.status].sort()).toEqual([200, 409]);
});

test("a PROJECT.md that does not read is listed with its problem and never rewritten", async () => {
  const { workspace } = (await api.get("/api/projects/web-shop")).body;
  const broken = "no frontmatter here\n";
  const file = await corvi.write(`projects/${workspace}/broken/PROJECT.md`, broken);
  const project = (await api.get("/api/projects/broken")).body;
  expect(project.title).toBe("broken");
  expect(typeof project.problem).toBe("string");
  const edit = await api.patch("/api/projects/broken", { revision: project.revision, title: "Better" });
  expect(edit.status).toBe(400);
  expect(await Bun.file(file).text()).toBe(broken);
});

test("a folder without the file, a path that leaves the folder and an unknown workspace are not there", async () => {
  const { workspace } = (await api.get("/api/projects/web-shop")).body;
  await corvi.write(`projects/${workspace}/just-a-folder/notes.md`, "x");
  for (const path of ["just-a-folder", "nothing", "..%2F..%2Fchanges", ".git", "web-shop?workspace=nowhere"])
    expect((await api.get(`/api/projects/${path}`)).status).toBe(404);
});

test("the projects of all workspaces are listed together, and made in one", async () => {
  expect((await api.post("/api/projects?workspace=beta", { title: "Web Shop" })).status).toBe(201);
  // Another server has those of a remote workspace, whatever is in a folder of that name here.
  await Bun.write(join(corvi.root(), "projects", "far", "left", "PROJECT.md"), "---\ntitle: Left\n---\n");
  const listed = async (query: string): Promise<string[]> =>
    (await api.get(`/api/projects${query}`)).body.projects.map(
      ({ workspace, id }: { workspace: string; id: string }) => `${workspace}/${id}`,
    );
  const alpha = await listed("?workspace=alpha");
  expect(alpha).toContain("alpha/web-shop");
  expect(await listed("")).toEqual(alpha);
  expect(await listed("?workspace=beta")).toEqual(["beta/web-shop"]);
  expect(await listed("?workspace=*")).toEqual([...alpha, "beta/web-shop"]);
  expect((await api.post("/api/projects?workspace=*", { title: "Nowhere" })).status).toBe(404);
  expect((await api.get("/api/projects/web-shop?workspace=*")).status).toBe(404);
});

test("a change goes into a project, and out of it with null", async () => {
  const made = await api.post("/api/projects", { title: "Holds a change" });
  await api.post("/api/changes", { id: "IN-OUT", state: "Ideation" });
  const edit = async (body: object): Promise<unknown> =>
    (await api.patch("/api/changes/IN-OUT", body)).body.project;
  expect(await edit({ project: made.body.id })).toBe(made.body.id);
  expect(await edit({ title: "Still in it" })).toBe(made.body.id);
  expect(await edit({ project: null })).toBeFalsy();
});

type Repository = { id: string; url: string; path?: string; problem?: string };

test("a repository is picked by its folder, kept by its address, and found again by that", async () => {
  const shop = await repositoryWithRemote(corvi.root(), "shop");
  const bare = await repository(corvi.root(), "bare");
  const refused = await api.post("/api/projects", { title: "Local", repositories: [bare] });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain("no remote named origin");

  const made = (await api.post("/api/projects", { title: "Cloned", repositories: [shop] })).body;
  const url = `file://${remoteOf(corvi.root(), "shop")}`;
  expect(await Bun.file(join(made.path, "PROJECT.md")).text()).toContain(url);
  // No change used it, and it is not where the workspace keeps its repositories.
  const [found] = made.repositoryInfo as Repository[];
  expect(found).toEqual({ id: url.replace(/\.git$/, ""), url });

  const clone = (body: object): ReturnType<typeof api.post> => api.post("/api/projects/cloned/clone", body);
  expect((await clone({ url: "https://github.com/acme/other" })).status).toBe(400);
  const cloned = await clone({ url });
  expect(cloned.status).toBe(200);
  const path = join(corvi.root(), "home", "code", "shop");
  expect(cloned.body.repositoryInfo).toEqual([{ ...found, path }]);
  expect(cloned.body.repositories).toEqual([path]);
  expect(await git(path, "remote", "get-url", "origin")).toBe(url);
  // It is there, so nothing is cloned a second time.
  expect((await clone({ url })).body.repositoryInfo).toEqual([{ ...found, path }]);

  const single = await api.post("/api/projects?workspace=single", { title: "Single", repositories: [url] });
  expect(single.body.repositoryInfo).toEqual([{ ...found, path }]);
  // Also when it only has clones in it.
  const within = await repository(corvi.root(), "within");
  await git(within, "clone", "--quiet", url, "deep");
  const deep = await api.post("/api/projects?workspace=nested", { title: "Nested", repositories: [url] });
  expect(deep.body.repositoryInfo).toEqual([{ ...found, path: join(within, "deep") }]);

  // The clone that a change used last comes first.
  const checkouts = [{ path: shop, location: "new", branch: { kind: "change" } }];
  expect((await api.post("/api/changes", { id: "USES-IT", checkouts })).status).toBe(201);
  await corvi.restart();
  expect((await api.get("/api/projects/cloned")).body.repositoryInfo).toEqual([{ ...found, path: shop }]);
});

test("a folder in an older record stays, and is said to be none", async () => {
  await corvi.write("projects/alpha/older/PROJECT.md", "---\ntitle: Older\nrepositories: [/srv/gone]\n---\n");
  const { revision, problem, repositoryInfo } = (await api.get("/api/projects/older")).body;
  expect(problem).toContain("/srv/gone");
  expect(repositoryInfo).toMatchObject([{ url: "/srv/gone", problem: expect.any(String) }]);
  // What was there may stay beside what is added.
  const edited = await api.patch("/api/projects/older", {
    revision,
    repositories: ["/srv/gone", "https://github.com/acme/new"],
  });
  expect(edited.body.repositoryInfo.map(({ url }: Repository) => url)).toEqual([
    "/srv/gone",
    "https://github.com/acme/new",
  ]);
});

test("a look at the files leaves the reason that a commit gives meanwhile", async () => {
  const projects = join(corvi.root(), "projects", "alpha");
  const [first, held, looked, asked] = ["first", "held", "looked", "asked"].map((name) =>
    join(corvi.root(), name),
  );
  // Every call is noted with its time, and again when it ends: one that hangs looks different from a server that does.
  // Git refuses every commit in the first project. Who asks first what changed in it takes `first` away, and gets no answer
  // while `held` is there. The second project is looked at after it.
  await standIn(
    corvi.root(),
    "git",
    `note() { echo "$(date +%T) $$ $*" >>"${asked}"; }
note "$PWD $*"
trap 'code=$?; note "ended with $code"' EXIT
case "$PWD $*" in
"${projects}/refused "*" commit "*) echo "no commits today" >&2; exit 1 ;;
"${projects}/refused "*" status "*) if [ -e "${first}" ] && rm "${first}" 2>>"${asked}"; then while [ -e "${held}" ]; do sleep 0.02; done; fi ;;
"${projects}/refused-next "*" status "*) touch "${looked}" ;;
esac
"${Bun.which("git")}" "$@"`,
  );
  await api.post("/api/projects", { title: "Refused next" });
  const made = (await api.post("/api/projects", { title: "Refused" })).body;
  const refused = { uncommitted: 1, problem: "no commits today" };
  expect(made.history).toMatchObject(refused);

  // A look that does not come is only understood by how far it came, and by what the server said.
  const waitForLook = (what: string, accept: () => boolean): Promise<void> =>
    waitFor(what, async () => accept(), budget(10_000)).catch(async (error: Error) => {
      const calls = existsSync(asked!) ? await Bun.file(asked!).text() : "nothing\n";
      throw new Error(
        `${error.message}\ngit was asked:\n${calls}the server said:\n${corvi.server().output()}`,
      );
    });

  // The server looks at all projects as it starts, and not again within a minute.
  await rm(looked!, { force: true });
  await rm(asked!, { force: true });
  await Bun.write(held!, "");
  await Bun.write(first!, "");
  await corvi.restart();
  await waitForLook("the look", () => !existsSync(first!));
  // The commit of an edit gives a reason, which nothing in this server has said yet.
  const now = async (): Promise<unknown> => (await api.get("/api/projects/refused")).body.history.problem;
  expect(await now()).toBeUndefined();
  const edit = { revision: made.revision, title: "Refused again" };
  expect((await api.patch("/api/projects/refused", edit)).status).toBe(200);
  await waitFor("the reason", async () => (await now()) === refused.problem, budget(10_000));
  await rm(held!);
  await waitForLook("the end of the look", () => existsSync(looked!));
  expect((await api.get("/api/projects/refused")).body.history).toMatchObject(refused);
});
