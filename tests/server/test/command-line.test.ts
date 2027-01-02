/** The `corvi` command: finding its server and its change, what it prints, and the exit codes that
 * hooks and agents act on. */
import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { corviIn, olderCorvi } from "../src/cli.ts";
import { standIn } from "../src/programs.ts";
import { git, repository } from "../src/repositories.ts";
import { startServer, suite } from "../src/suite.ts";

const corvi = suite("suite-command-line", {
  config: {
    workspaces: [
      { id: "main", name: "Main" },
      { id: "side", name: "Side" },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  },
});
const { api } = corvi;
const run = corviIn(() => corvi.root());

const EXIT = { ok: 0, usage: 2, noServer: 3, refused: 4 };

test("change create makes an idea, and says what comes next", async () => {
  const made = await run([
    "change",
    "create",
    "CLI-1",
    "--title",
    "A new idea",
    "--branch",
    "work",
    "--json",
  ]);
  expect(made.code).toBe(EXIT.ok);
  const answer = JSON.parse(made.out);
  const folder = join(corvi.root(), "changes", "CLI-1");
  expect(answer.change).toMatchObject({
    id: "CLI-1",
    title: "A new idea",
    branch: "work",
  });
  expect(answer.changeDir).toBe(folder);
  expect(answer.next).toHaveLength(2);
  expect(answer.next[0]).toContain(`${folder}/PLAN.md`);
  expect(answer.next[1]).toStartWith("corvi change repository add <path> --change CLI-1");
  const source = await repository(corvi.root(), "landing");
  const landing = ["--repositories", source, "--merge", "local"];
  const human = await run([
    ...["change", "create", "CLI-2", "--title", "For people", "--plan", "# Do it", ...landing],
  ]);
  expect((await corvi.json("changes", "CLI-2", "change.json")).checkouts).toMatchObject([{ merge: "local" }]);
  expect(human.out).toContain("created CLI-2");
  expect(human.out).toContain("next:");
  expect(await corvi.file("changes", "CLI-2", "PLAN.md")).toContain("# Do it");
});

test("a trial starts at an older commit with its own profiles, and is scored", async () => {
  const source = await repository(corvi.root(), "tried");
  const start = await git(source, "rev-parse", "HEAD");
  await writeFile(join(source, "later.txt"), "the real solution\n");
  await git(source, "add", ".");
  await git(source, "commit", "--quiet", "-m", "later");
  const create = (id: string, ...args: string[]): ReturnType<typeof run> =>
    run(["change", "create", id, "--title", id, ...args]);
  const names = ["--benchmark", "efforts", "--task", "login", "--approach", "high"];
  const profiles = ["--profile", "workspace:one", "--subagent-profile", "workspace:two"];
  const made = await create("CLI-TRIAL", "--repositories", source, "--base", start, ...profiles, ...names);
  expect([made.code, made.err]).toEqual([EXIT.ok, ""]);
  const record = await corvi.json("changes", "CLI-TRIAL", "change.json");
  expect(record).toMatchObject({
    userHarnessProfile: "workspace:one",
    subagentHarnessProfile: "workspace:two",
    trial: { benchmark: "efforts", task: "login", approach: "high" },
    checkouts: [{ base: start }],
  });
  expect(await git(join(corvi.root(), "changes", "CLI-TRIAL", "tried"), "rev-parse", "HEAD")).toBe(start);

  expect((await run(["change", "show", "--change", "CLI-TRIAL"])).out).toContain("no score yet");
  expect((await run(["change", "score", "8", "--change", "CLI-TRIAL"])).out).toContain("8 of 10");
  expect((await run(["change", "show", "--change", "CLI-TRIAL"])).out).toContain("score 8 of 10");
  expect((await run(["change", "score", "11", "--change", "CLI-TRIAL"])).code).toBe(EXIT.usage);
  expect((await run(["change", "score", "8", "--change", "CLI-1"])).code).toBe(EXIT.refused);

  expect((await create("CLI-HALF", "--benchmark", "efforts")).code).toBe(EXIT.usage);
  expect((await create("CLI-NOWHERE", "--base", start)).code).toBe(EXIT.usage);
});

test("a change is named by --change, else by the pane, else by the folder one stands in", async () => {
  const shown = async (args: string[], options: object = {}): Promise<string> => {
    const { code, out, err } = await run([...args, "change", "show", "--json"], options);
    expect(err).toBe("");
    expect(code).toBe(EXIT.ok);
    return JSON.parse(out).id;
  };
  const inside = join(corvi.root(), "changes", "CLI-2", "deeper", "still");
  await mkdir(inside, { recursive: true });
  expect(await shown([], { cwd: inside })).toBe("CLI-2");
  expect(await shown([], { cwd: inside, env: { CORVI_CHANGE_ID: "CLI-1" } })).toBe("CLI-1");
  expect(await shown(["--change", "CLI-2"], { env: { CORVI_CHANGE_ID: "CLI-1" } })).toBe("CLI-2");
  expect((await run(["change", "show"])).code).toBe(EXIT.usage);
});

test("a mistake in the command is found before a server is asked", async () => {
  const nowhere = { env: { CORVI_URL: "http://127.0.0.1:1" } };
  for (const args of [
    ["nothing"],
    ["change", "nothing"],
    ["change", "create", "--title", "No id"],
    ["change", "create", "CLI-X"],
    ["change", "create", "CLI-X", "--title", "x", "--unknown", "y"],
    ["change", "show", "--change"],
    ["change", "--force"],
    ["--json", "action", "list"],
    ["change", "toString"],
    ["change", "repository", "add", "/x", "--change", "CLI-1", "--location", "elsewhere"],
    ["mcp", "extra"],
  ]) {
    const { code, err } = await run(args, nowhere);
    expect([args, code]).toEqual([args, EXIT.usage]);
    expect(err).not.toBe("");
  }
});

test("help is an answer, for all and for one group", async () => {
  const all = await run(["--help"]);
  expect(all.code).toBe(EXIT.ok);
  for (const group of ["change", "workflow", "subagent", "feedback", "inbox", "project", "mcp"])
    expect(all.out).toContain(`\n  ${group} `);
  expect((await run(["change", "--help"])).out).toContain("usage: corvi change <command>");
  expect((await run(["change"])).out).toContain("usage: corvi change <command>");
});

test("no server is told apart from a server that refuses", async () => {
  const state = { XDG_STATE_HOME: join(corvi.root(), "no-server") };
  const none = await run(["change", "list"], { env: state });
  expect(none.code).toBe(EXIT.noServer);
  expect(none.err).toContain("CORVI_URL");
  const refused = await run(["--json", "--change", "NOBODY", "change", "show"]);
  expect(refused.code).toBe(EXIT.refused);
  expect(refused.out).toBe("");
  expect(JSON.parse(refused.err)).toMatchObject({ status: 404 });
  expect((await run(["change", "create", "CLI-1", "--title", "Again"])).code).toBe(EXIT.refused);
});

test("a server of before the command is not taken for one that refuses it", async () => {
  await using older = olderCorvi("CLI-1");
  const args = ["--server", older.url, "--change", "CLI-1", "checks", "await", "--wait-seconds", "60"];
  const plain = await run(args);
  expect(plain).toMatchObject({ code: EXIT.refused, out: "" });
  expect(plain.err).toContain("does not know GET /api/changes/CLI-1/checks/await. ");
  expect(plain.err).toContain("restart Corvi");
  const { error, exitCode } = JSON.parse((await run(["--json", ...args])).err);
  expect(exitCode).toBe(EXIT.refused);
  expect(`${error}\n`).toBe(plain.err);
  // Nor is what it cannot tell of said to be gone.
  await using half = olderCorvi("CLI-1", {
    "/api/changes/CLI-1": { id: "CLI-1", title: "A new idea", project: "notes" },
    "/api/changes/CLI-1/workflow": { workflow: null },
  });
  const shown = await run(["--server", half.url, "--change", "CLI-1", "change", "show"]);
  expect(shown).toMatchObject({ code: EXIT.refused, out: "" });
  expect(shown.err).toContain("does not know GET /api/projects/notes. ");
});

test("the server is named by --server or CORVI_URL, whatever the records say", async () => {
  const { url } = corvi.server();
  const state = { XDG_STATE_HOME: join(corvi.root(), "no-server") };
  expect((await run(["--server", url, "change", "list"], { env: state })).code).toBe(EXIT.ok);
  expect((await run(["change", "list"], { env: { ...state, CORVI_URL: `${url}/` } })).code).toBe(EXIT.ok);
  // One that does not answer is a clue that was wrong, as any other.
  expect((await run(["--server", "http://127.0.0.1:1", "change", "list"])).code).toBe(EXIT.ok);
});

/** A Corvi that has some changes and says so after a while, or never, and what else it was asked. */
const slowCorvi = (
  ms: number,
  changeIds: readonly string[] = [],
): AsyncDisposable & { readonly url: string; readonly port: number; readonly asked: readonly string[] } => {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname !== "/api/identity") {
        asked.push(pathname);
        return Response.json([]);
      }
      if (ms === Infinity) return new Promise<Response>(() => undefined);
      await Bun.sleep(ms);
      return Response.json({ changeIds });
    },
  });
  return {
    url: server.url.origin,
    port: server.port ?? 0,
    asked,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

test("a named server that is late is waited for, and no other is asked instead", async () => {
  await using slow = slowCorvi(1_000);
  const listed = await run(["--json", "change", "list"], { env: { CORVI_URL: slow.url } });
  expect([listed.code, JSON.parse(listed.out)]).toEqual([EXIT.ok, []]);
  expect(slow.asked).toHaveLength(1);
  // The suite's own server would answer.
  await using stuck = slowCorvi(Infinity);
  const none = await run(["change", "list"], { env: { CORVI_URL: stuck.url } });
  expect(none.code).toBe(EXIT.noServer);
  expect(none.err).toContain(stuck.url);
});

test("a server that is late by its record is only passed over for the one that has the change", async () => {
  await using stuck = slowCorvi(Infinity);
  await using other = slowCorvi(0, ["CLI-THERE"]);
  const state = join(corvi.root(), "late-state");
  await mkdir(join(state, "corvi"), { recursive: true });
  const record = ({ url, port }: { readonly url: string; readonly port: number }): Promise<void> =>
    writeFile(
      join(state, "corvi", `corvi-app-${port}.json`),
      JSON.stringify({ url, port, pid: process.pid }),
    );
  await record(stuck);
  const env = { XDG_STATE_HOME: state, CORVI_PORT: String(other.port) };
  for (const args of [
    ["change", "list"],
    ["change", "create", "CLI-NEW", "--title", "New"],
    ["--change", "CLI-ELSEWHERE", "change", "show"],
  ]) {
    const { code, err } = await run(args, { env });
    expect([args, code]).toEqual([args, EXIT.noServer]);
    expect(err).toContain(stuck.url);
  }
  expect(other.asked).toEqual([]);
  // Of two records the one with the lowest port is asked first, so this one was not there before.
  await record(other);
  await run(["--change", "CLI-THERE", "change", "show"], { env });
  expect(other.asked).not.toEqual([]);
});

test("of two servers, the one that has the change is asked", async () => {
  // They share the folder of records, as a development server and the app do.
  const other = join(corvi.root(), "other");
  await mkdir(other, { recursive: true });
  const second = await startServer(other, { XDG_STATE_HOME: join(corvi.root(), "state") });
  try {
    const body = JSON.stringify({ id: "CLI-OTHER", title: "Over there" });
    const headers = { "content-type": "application/json" };
    expect((await fetch(`${second.url}/api/changes`, { method: "POST", headers, body })).status).toBe(201);
    for (const id of ["CLI-OTHER", "CLI-1"]) {
      const shown = await run(["--json", "--change", id, "change", "show"]);
      expect(JSON.parse(shown.out).id).toBe(id);
    }
    const nobody = await run(["--change", "NOBODY", "change", "show"]);
    expect(nobody.code).toBe(EXIT.noServer);
  } finally {
    await second.stop();
  }
});

test("the work on a change is started, also when it was already", async () => {
  for (const _ of [1, 2]) expect((await run(["--change", "CLI-1", "change", "start"])).code).toBe(EXIT.ok);
  expect((await api.get("/api/changes/CLI-1")).body.startedAt).toEqual(expect.any(String));
});

test("a repository is added, listed and removed, and asks first when work would be lost", async () => {
  const source = await repository(corvi.root(), "tools");
  const on = (...args: string[]): ReturnType<typeof run> => run(["--change", "CLI-1", "change", ...args]);
  expect((await on("repository", "add", source)).code).toBe(EXIT.ok);
  expect((await on("repository", "list")).out).toContain("tools");
  const worktree = join(corvi.root(), "changes", "CLI-1", "tools");
  await Bun.write(join(worktree, "work.txt"), "x");
  await git(worktree, "add", ".");
  await git(worktree, "commit", "--quiet", "-m", "only here");
  expect((await on("repository", "remove", "nothing")).code).toBe(EXIT.refused);
  // Its folder is gone, and adding it again brings it back.
  await rm(worktree, { recursive: true });
  expect((await on("repository", "add", source)).code).toBe(EXIT.ok);
  expect(await git(worktree, "log", "-1", "--format=%s")).toBe("only here");
  const asked = await on("repository", "remove", "tools");
  expect(asked.code).toBe(EXIT.refused);
  expect(asked.err).toContain("--force");
  expect((await on("repository", "remove", "tools", "--force")).code).toBe(EXIT.ok);
  expect((await on("repository", "list")).out).not.toContain("tools");
});

test("adding a repository again changes what is given, and keeps the rest", async () => {
  const source = await repository(corvi.root(), "kept");
  await git(source, "branch", "develop");
  await git(source, "branch", "theirs");
  const add = async (...args: string[]): Promise<object> => {
    const added = await run(["--change", "CLI-1", "change", "repository", "add", source, ...args]);
    expect([added.code, added.err]).toEqual([EXIT.ok, ""]);
    const all = (await api.get("/api/changes/CLI-1")).body.checkouts;
    return all.find(({ path }: { path: string }) => path === source);
  };
  const own = { path: source, location: "new", branch: { kind: "change" } };
  const first = { ...own, kind: "clone", base: "develop", target: "main" };
  expect(await add("--kind", "clone", "--base", "develop", "--target", "main")).toEqual(first);
  expect(await add()).toEqual(first);
  expect(await add("--target", "develop")).toEqual({ ...first, target: "develop" });
  const theirs = { path: source, location: "original", branch: { kind: "existing", name: "theirs" } };
  // A base is for the change's own branch.
  expect(await add("--location", "original", "--branch", "existing", "--branch-name", "theirs")).toEqual({
    ...theirs,
    target: "develop",
  });
  expect(await add("--target", "")).toEqual(theirs);
  expect(await add("--kind", "clone")).toEqual({ ...theirs, location: "new", kind: "clone" });
  expect(await add("--location", "original", "--branch", "current")).toEqual({
    ...theirs,
    branch: { kind: "current" },
  });
  // A new checkout cannot be on whatever the repository is on.
  expect(await add("--location", "new")).toEqual(own);
  expect(await add("--merge", "local", "--target", "develop")).toEqual({
    ...own,
    target: "develop",
    merge: "local",
  });
  expect(await add("--target", "main")).toEqual({ ...own, target: "main", merge: "local" });
  const listed = await run(["--change", "CLI-1", "change", "repository", "list"]);
  expect(listed.out).toContain("kept\tworktree\tchange\t-\tmain\tlocal");
  expect((await run(["--change", "CLI-1", "change", "repository", "add", source, "--merge", "x"])).code).toBe(
    EXIT.usage,
  );
});

test("each repository with uncommitted work is said to be left as it is, and gets to its branch when that is gone", async () => {
  const [source, other] = [
    await repository(corvi.root(), "in-use"),
    await repository(corvi.root(), "in-use-too"),
  ];
  for (const path of [source, other]) await Bun.write(join(path, "README.md"), "mine\n");
  const add = (path = source, ...args: string[]): ReturnType<typeof run> =>
    run(["--change", "CLI-1", "change", "repository", "add", path, ...args]);
  expect((await add(source, "--location", "original")).out).toMatch(/^in-use .*uncommitted changes/);
  const { out } = await add(other, "--location", "original");
  expect(out.trim().split("\n")).toEqual([
    expect.stringMatching(/^in-use .*uncommitted changes/),
    expect.stringMatching(/^in-use-too .*uncommitted changes/),
  ]);
  expect(await git(source, "branch", "--show-current")).toBe("main");
  await git(source, "commit", "--quiet", "--all", "-m", "mine");
  expect((await add()).code).toBe(EXIT.ok);
  const { branch } = (await api.get("/api/changes/CLI-1")).body;
  expect(await git(source, "branch", "--show-current")).toBe(branch);
});

test("a project is made, listed and shown, and a change is made in it", async () => {
  const made = await run(["project", "create", "The Shop", "--about", "Sells things.", "--json"]);
  expect(made.code).toBe(EXIT.ok);
  expect((await run(["project", "list"])).out).toContain("The Shop");
  expect((await run(["project", "show", "the-shop"])).out).toContain(join(corvi.root(), "projects"));
  // What the user's own ignore file keeps out of its history.
  const folder = JSON.parse(made.out).path as string;
  const ignore = join(corvi.root(), "own-ignore");
  await Bun.write(ignore, "*.tmp\n");
  await git(folder, "config", "core.excludesFile", ignore);
  expect((await run(["project", "show", "the-shop"])).out).not.toContain("left out:");
  for (const name of [1, 2, 3, 4, 5, 6, 7, 8, 9]) await Bun.write(join(folder, `${name}.tmp`), "");
  expect((await run(["project", "show", "the-shop"])).out).toMatch(
    /^left out: {5}1\.tmp, 2\.tmp, .*, 8\.tmp, 1 more \(all: corvi project show the-shop --workspace main --json\); the user's own git ignore file/m,
  );
  // Git does not say what is left out, and all the rest.
  await standIn(
    corvi.root(),
    "git",
    `case "$*" in *--ignored=matching*) kill -9 $$ ;; esac\nexec "${Bun.which("git")}" "$@"`,
  );
  const half = (await run(["project", "show", "the-shop"])).out;
  expect(half).toMatch(/^left out: {5}not known: .*git/m);
  expect(half).toContain("Create The Shop");
  // Git gives no answer: nothing is said of what is committed.
  await standIn(corvi.root(), "git", "kill -9 $$");
  try {
    const { out } = await run(["project", "show", "the-shop"]);
    expect(out).toMatch(/^last commit: {2}not known: .*git/m);
    expect(out).not.toContain("none yet");
  } finally {
    await rm(join(corvi.root(), "bin", "git"));
  }
  const change = await run([
    "--json",
    "change",
    "create",
    "CLI-3",
    "--title",
    "In it",
    "--project",
    "the-shop",
  ]);
  expect(JSON.parse(change.out).change.project).toBe("the-shop");
  const pane = { CORVI_PROJECT_ID: "the-shop", CORVI_PROJECT_WORKSPACE: JSON.parse(made.out).workspace };
  const own = await run(["--json", "change", "create", "CLI-4", "--title", "From its pane"], { env: pane });
  expect(JSON.parse(own.out).change.project).toBe("the-shop");
});

test("events are this change's, and everyone's when asked", async () => {
  const events = async (...args: string[]): Promise<string[]> => {
    const { out } = await run(["--json", "--change", "CLI-1", "events", "list", ...args]);
    const answer = JSON.parse(out);
    return (answer.events ?? answer).map((event: { change?: string }) => event.change);
  };
  expect(new Set(await events())).toEqual(new Set(["CLI-1"]));
  expect(await events("--everything", "--limit", "100")).toContain("CLI-2");
  const all = await run(["events", "list", "--everything", "--limit", "500"]);
  expect(all.out).not.toContain("left out:");
  const one = await run(["events", "list", "--everything", "--limit", "1"]);
  expect(one.out.trimEnd().split("\n")).toHaveLength(2);
  expect(one.out).toContain("\nleft out: older events (--limit gives up to 500, --kind and --project narrow");
  // A project has more than its change, so in the pane of a change it is no advice.
  const own = await run(["events", "list", "--limit", "1"], { env: { CORVI_CHANGE_ID: "CLI-1" } });
  expect(own.out).toEndWith("\nleft out: older events (--limit gives up to 500, --kind narrows the list)\n");
});

/** The ids that a list prints, and its last line when that says what is left out. */
const listed = async (...args: string[]): Promise<{ ids: string[]; leftOut: string }> => {
  const { code, out } = await run(args);
  expect([args, code]).toEqual([args, EXIT.ok]);
  const lines = out.trimEnd().split("\n");
  return {
    ids: lines.filter((line) => line.includes("\t")).map((line) => line.split("\t")[0] ?? ""),
    leftOut: lines.find((line, at) => at === lines.length - 1 && line.startsWith("left out: ")) ?? "",
  };
};

test("changes are listed that are not finished, and the others are counted", async () => {
  expect((await run(["project", "create", "Lists"])).code).toBe(EXIT.ok);
  for (const id of ["LIST-1", "LIST-2", "LIST-3"])
    expect((await run(["change", "create", id, "--title", id, "--project", "lists"])).code).toBe(EXIT.ok);
  expect((await run(["change", "cancel", "--change", "LIST-2"])).code).toBe(EXIT.ok);
  const own = ["change", "list", "--project", "lists"];
  const finished = "1 inactive, completed or cancelled (--all gives them too)";
  expect(await listed(...own)).toEqual({ ids: ["LIST-3", "LIST-1"], leftOut: `left out: ${finished}` });
  expect(await listed(...own, "--all")).toEqual({ ids: ["LIST-3", "LIST-2", "LIST-1"], leftOut: "" });
  // A state that is asked for is just that, whatever else is.
  for (const more of [[], ["--all"]])
    expect(await listed(...own, "--state", "Cancelled", ...more)).toEqual({ ids: ["LIST-2"], leftOut: "" });
  expect(await listed(...own, "--limit", "1")).toEqual({
    ids: ["LIST-3"],
    leftOut: `left out: 1 over the --limit (raise it for more), ${finished}`,
  });
  // Those of no project, or of another, are there without the filter.
  expect((await listed("change", "list")).ids).toEqual(expect.arrayContaining(["LIST-1", "CLI-1"]));
  expect(await listed(...own, "--state", "Open")).toEqual({ ids: ["LIST-3", "LIST-1"], leftOut: "" });
  expect((await run([...own, "--state", "Completed"])).out).toBe("no changes\n");
  // A program reads one value, and what is left out is said beside it.
  const json = await run([...own, "--json"]);
  expect(JSON.parse(json.out).map((change: { id: string }) => change.id)).toEqual(["LIST-3", "LIST-1"]);
  expect(json.err).toBe(`left out: ${finished}\n`);
  for (const wrong of [
    ["--limit", "0"],
    ["--state", "Done"],
  ])
    expect((await run([...own, ...wrong])).code).toBe(EXIT.usage);
});

test("changes are listed of one project or workspace, and none is not said of what is not there", async () => {
  // Two projects with one id.
  for (const workspace of ["main", "side"]) {
    const own = ["--workspace", workspace];
    expect((await run(["project", "create", "Twin", ...own])).code).toBe(EXIT.ok);
    const id = `TWIN-${workspace}`;
    const made = await run(["change", "create", id, "--title", id, "--project", "twin", ...own]);
    expect(made.code).toBe(EXIT.ok);
  }
  const twins = async (args: string[], env: Record<string, string> = {}): Promise<string[]> => {
    const { code, out } = await run(["change", "list", "--json", ...args], { env });
    expect([args, code]).toEqual([args, EXIT.ok]);
    return JSON.parse(out).map((change: { id: string }) => change.id);
  };
  expect(await twins(["--project", "twin", "--workspace", "side"])).toEqual(["TWIN-side"]);
  // Without a workspace it is that of the pane, and outside of one the first.
  expect(await twins(["--project", "twin"])).toEqual(["TWIN-main"]);
  const pane = { CORVI_PROJECT_ID: "twin", CORVI_PROJECT_WORKSPACE: "side" };
  expect(await twins(["--project", "twin"], pane)).toEqual(["TWIN-side"]);
  expect(await twins(["--project", "twin"], { CORVI_CHANGE_ID: "TWIN-side" })).toEqual(["TWIN-side"]);
  expect(await twins(["--workspace", "side"])).toEqual(["TWIN-side"]);
  expect(await twins([])).toEqual(expect.arrayContaining(["TWIN-side", "TWIN-main"]));
  for (const wrong of [
    ["--project", "twin-typo"],
    ["--workspace", "nowhere"],
    // Its changes are on another server, which is not asked.
    ["--workspace", "far"],
    ["--workspace", "far", "--project", "twin"],
    ["--workspace", "*", "--project", "twin"],
  ]) {
    const { code, out, err } = await run(["change", "list", ...wrong]);
    expect([wrong, code, out]).toEqual([wrong, EXIT.refused, ""]);
    expect(err).toContain(wrong[1] ?? "");
  }
});

test("feedback is listed that is open, and the rest is counted", async () => {
  const about = ["--change", "CLI-1", "feedback"];
  for (const title of ["Kettle", "Teapot"])
    expect((await api.post("/api/projects", { title })).status).toBe(201);
  const write = async (text: string, project = "kettle"): Promise<string> =>
    JSON.parse((await run([...about, "create", text, "--tags", "lists", "--project", project, "--json"])).out)
      .id;
  const open = await write("The kettle whistles");
  const done = await write("The kettle leaks");
  expect((await run([...about, "set-status", done, "dismissed"])).code).toBe(EXIT.ok);
  const own = [...about, "list", "--tag", "lists"];
  const leftOut = "left out: 1 done or dismissed (--all gives them too)";
  expect(await listed(...own)).toEqual({ ids: [open], leftOut });
  expect((await listed(...own, "--all")).ids.toSorted()).toEqual([open, done].toSorted());
  for (const more of [[], ["--all"]])
    expect(await listed(...own, "--status", "dismissed", ...more)).toEqual({ ids: [done], leftOut: "" });
  // That there is none open does not read as if there is none.
  expect((await run([...own, "--search", "leaks"])).out).toBe(`no open feedback entries\n${leftOut}\n`);
  expect((await listed(...own, "--all", "--limit", "1")).leftOut).toBe(
    "left out: 1 over the --limit (raise it for more)",
  );
});

test("feedback is for the project of the pane, or the one that is named", async () => {
  // This change is in no project, and has no repository that leads to one.
  const unsaid = await run(["--change", "CLI-1", "feedback", "create", "For whom?"]);
  expect(unsaid.code).toBe(EXIT.refused);
  expect(unsaid.err).toMatch(/one of .*kettle.*teapot/);
  const pane = { env: { CORVI_PROJECT_ID: "teapot", CORVI_PROJECT_WORKSPACE: "main" } };
  const create = async (...more: string[]): Promise<{ id: string; project: string }> =>
    JSON.parse(
      (await run(["feedback", "create", "It drips", "--tags", "drips", "--json", ...more], pane)).out,
    );
  const own = await create();
  const other = await create("--project", "kettle");
  expect([own.project, other.project]).toEqual(["teapot", "kettle"]);
  const list = ["feedback", "list", "--tag", "drips"];
  const ids = async (...more: string[]): Promise<string[]> =>
    (JSON.parse((await run([...list, "--json", ...more], pane)).out) as { id: string }[]).map(({ id }) => id);
  expect(await ids()).toEqual([other.id, own.id]);
  expect(await ids("--project", "teapot")).toEqual([own.id]);
  expect((await run([...list, "--project", "nothing"], pane)).code).toBe(EXIT.refused);
  expect((await run([...list], pane)).out).toContain("\tteapot\tIt drips");
});

test("the server is not started by a mistake in what is typed", async () => {
  const { code, err } = await run(["serve", "--please"]);
  expect(code).toBe(EXIT.usage);
  expect(err).not.toBe("");
});
