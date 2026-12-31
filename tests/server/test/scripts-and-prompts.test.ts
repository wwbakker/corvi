/** Scripts and prompts: Markdown files that run in a change's terminals or are given to its agent. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { agentIn, agentStandIn, openAgent } from "../src/agents.ts";
import { standIn } from "../src/programs.ts";
import { remoteOf, repository, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

/** The user's shell: one that knows a paste on every machine, which `/bin/sh` does not everywhere. */
const SHELL = `[ $# -gt 0 ] && exec /bin/sh "$@"
mark=$(printf '\\033')
while IFS= read -r line; do
  eval "$(printf '%s' "$line" | sed "s/$mark\\[20[01]~//g")"
done`;

const env: Record<string, string> = {};
const corvi = suite("suite-scripts-and-prompts", {
  config: { workspaces: [{ id: "alpha", name: "Alpha" }] },
  env,
  before: async (root) => {
    await agentStandIn(root, "claude");
    await standIn(root, "a-shell", SHELL);
    env.SHELL = join(root, "bin", "a-shell");
  },
});
const { api } = corvi;

/** Write a file of the workspace: its fields, then its text. */
const mine = (name: string, fields: string, text: string): Promise<string> =>
  corvi.write(`workspaces/alpha/${name}.md`, `---\n${fields}\n---\n${text}\n`);

const change = async (id: string, more: object = {}): Promise<string> => {
  const made = await api.post("/api/changes", { id, title: "It's one", state: "Ideation", ...more });
  expect(made.status).toBe(201);
  return `/api/changes/${id}`;
};
const run = (
  path: string,
  kind: "scripts" | "prompts",
  key: string,
  window?: string,
): ReturnType<typeof api.post> =>
  api.post(`${path}/${kind}`, { key, ...(window === undefined ? {} : { window }) });
type Window = { id: string; label: string; attention: boolean; active: boolean; note?: string };
const windows = async (path: string): Promise<Window[]> => (await api.get(`${path}/terminal/windows`)).body;
const inChange = (id: string, name: string): string => join(corvi.root(), "changes", id, name);
/** The text of a file a script writes, once it is there and whole. */
const written = async (file: string): Promise<string> => {
  await waitFor(`${file}`, async () => existsSync(file) && (await readFile(file, "utf8")).endsWith("end\n"));
  return readFile(file, "utf8");
};
const screen = async (path: string, pane: string): Promise<string> =>
  (await api.get(`${path}/terminal/screen?pane=${pane}`)).body.screen.join("\n");

test("the lists have the files of the workspace and of the checkouts, as they are now", async () => {
  const source = await repository(corvi.root(), "shop");
  const path = await change("SP-1", {
    checkouts: [{ path: source, location: "new", branch: { kind: "change" } }],
  });
  const keys = async (kind: string): Promise<string[]> =>
    (await api.get(`${path}/${kind}`)).body.map(({ key }: { key: string }) => key);
  expect(await keys("scripts")).toEqual([]);
  expect(await keys("prompts")).toContain("workspace:brief");

  await mine("tools/lint.script", "label: Lint\ntarget: new", "true");
  await mine("later.script", "label: Later\ntarget: new\nphases: [Verification]", "true");
  await mine("off.script", "label: Off\ntarget: new\nenabled: false", "true");
  await mine("broken.script", "target: nowhere", "true");
  await mine("ask.prompt", "label: Ask\ntarget: active", "Well?");
  await mkdir(inChange("SP-1", "shop/.corvi"), { recursive: true });
  await writeFile(
    inChange("SP-1", "shop/.corvi/build.script.md"),
    "---\nlabel: Build\ntarget: new\n---\ntrue\n",
  );
  const scripts = (await api.get(`${path}/scripts`)).body;
  expect(scripts).toHaveLength(2);
  expect(scripts).toContainEqual(
    expect.objectContaining({
      key: "workspace:tools/lint",
      label: "Lint",
      target: "new",
      source: "workspace",
    }),
  );
  expect(scripts).toContainEqual(expect.objectContaining({ key: "repository:shop:build", label: "Build" }));
  expect(await keys("prompts")).toContain("workspace:ask");

  // The phase says what is offered, and a file edited by hand is read again.
  await api.patch(path, { state: "Verification" });
  expect(await keys("scripts")).toContain("workspace:later");
  expect(await keys("prompts")).not.toContain("workspace:brief");
  await mine("off.script", "label: On\ntarget: new", "true");
  expect(await keys("scripts")).toContain("workspace:off");
});

test("what is not offered cannot be run", async () => {
  await mine("off-again.script", "label: Off\ntarget: new\nenabled: false", "true");
  const path = await change("SP-2");
  for (const key of ["workspace:nothing", "workspace:later", "workspace:off-again", "workspace:broken", ""])
    expect((await run(path, "scripts", key)).status).toBe(400);
  expect((await api.post(`${path}/scripts`, {})).status).toBe(400);
  // There is no workflow to follow, and no agent to say it to.
  expect((await run(path, "prompts", "workspace:workflow")).status).toBe(400);
  expect((await run(path, "prompts", "workspace:ask")).status).toBe(400);
  expect(await windows(path)).toEqual([]);
  expect((await run("/api/changes/NOPE", "scripts", "workspace:tools/lint")).status).toBe(404);
});

test("a script runs in a window of its own in the change's folder, with the change's names filled in", async () => {
  const path = await change("SP-3");
  await mine(
    "names.script",
    "label: Names\ntarget: new",
    "printf '%s\\n' {id} {title} {plan} {dir} \"$PWD\" end > names",
  );
  const ran = await run(path, "scripts", "workspace:names");
  expect(ran.status).toBe(200);
  expect(ran.body).toMatchObject({ submitted: true, started: true, window: { id: expect.any(String) } });
  const folder = join(corvi.root(), "changes", "SP-3");
  // The title has a quote in it: a name is one word to the shell, whatever it holds.
  expect((await written(join(folder, "names"))).split("\n")).toEqual([
    "SP-3",
    "It's one",
    join(folder, "PLAN.md"),
    folder,
    folder,
    "end",
    "",
  ]);
  await until(async () => (await windows(path)).length, 0);
}, 60_000);

test("a script that tells how it ended keeps its window, or only when it failed", async () => {
  const path = await change("SP-4");
  await mine("kept.script", "label: Kept\ntarget: new\nnotify: true", "echo fine");
  await mine("tidy.script", "label: Tidy\ntarget: new\nnotify: true\nkeepOpen: false", "echo fine");
  await mine("fails.script", "label: Fails\ntarget: new\nnotify: true\nkeepOpen: false", "exit 3");
  const kept = (await run(path, "scripts", "workspace:kept")).body.window.id;
  const tidy = (await run(path, "scripts", "workspace:tidy")).body.window.id;
  const failed = (await run(path, "scripts", "workspace:fails")).body.window.id;
  await waitFor("the runs to end", async () => {
    const now = await windows(path);
    return now.every(({ id, note }) => id !== tidy && note !== undefined);
  });
  const now = await windows(path);
  expect(now.map(({ id }) => id).sort()).toEqual([kept, failed].sort());
  expect(now.find(({ id }) => id === kept)).toMatchObject({
    label: "Kept",
    attention: true,
    note: expect.stringContaining("exit code 0"),
  });
  expect(now.find(({ id }) => id === failed)).toMatchObject({
    label: "Fails",
    note: expect.stringContaining("exit code 3"),
  });
}, 60_000);

test("a script for the shell you are on is typed there, and a change without one gets one", async () => {
  const path = await change("SP-5");
  await mine("here.script", "label: Here\ntarget: active", 'echo "$CORVI_SESSION_ID" end >> here');
  // Those at once are for the same shell, and each is a line of its own there.
  const all = await Promise.all(Array.from({ length: 6 }, () => run(path, "scripts", "workspace:here")));
  expect(all.map(({ status }) => status)).toEqual(all.map(() => 200));
  const open = await windows(path);
  expect(open).toHaveLength(1);
  expect(all.map(({ body }) => body.window.id)).toEqual(all.map(() => open[0]?.id));
  const lines = async (): Promise<string[]> =>
    (await readFile(inChange("SP-5", "here"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  await until(async () => (await lines()).length, 6);

  // An agent is no shell: it would read the command as a message.
  const agent = await openAgent(corvi.root(), api, "SP-5", "harness:claude");
  expect((await run(path, "scripts", "workspace:here", agent.window)).status).toBe(400);
  expect(await agent.typed()).toBe("");
  expect((await run(path, "scripts", "workspace:here", open[0]?.id)).body.window.id).toBe(open[0]?.id);
  await until(async () => (await lines()).length, 7);
}, 60_000);

test("a prompt is pasted to the agent, and sent only when its file says so", async () => {
  const path = await change("SP-6");
  await mine("draft.prompt", "label: Draft\ntarget: active", 'Look at "{title}" ({id}).');
  await mine("send.prompt", "label: Send\ntarget: active\nsubmit: true", " Two\nlines.");
  const agent = await openAgent(corvi.root(), api, "SP-6", "harness:claude");
  const drafted = await run(path, "prompts", "workspace:draft", agent.window);
  expect(drafted.body).toMatchObject({ submitted: false, started: false, window: { id: agent.window } });
  await waitFor("the draft", async () => (await screen(path, agent.window)).includes("(SP-6)."));
  expect(await agent.typed()).toBe("");
  const sent = await run(path, "prompts", "workspace:send", agent.window);
  expect(sent.body).toMatchObject({ submitted: true, started: false });
  // One paste each, marked as such, so that no line of it is taken for a return.
  const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;
  await until(() => agent.typed(), `${paste('Look at "It\'s one" (SP-6).')}${paste("Two\nlines.")}\n`);

  // A shell would run it.
  const shell = (await api.post(`${path}/terminal/windows`, { action: "new" })).body;
  const plain = shell.find(({ id }: Window) => id !== agent.window).id;
  expect((await run(path, "prompts", "workspace:send", plain)).status).toBe(400);
}, 60_000);

test("a prompt that needs an agent finds the one there is, or starts one", async () => {
  const path = await change("SP-7");
  await mine("any.prompt", "label: Any\ntarget: agent\nstart: claude --quick\nsubmit: true", "Hello {id}");
  const first = (await run(path, "prompts", "workspace:any")).body;
  expect(first).toMatchObject({ submitted: true, started: true });
  const agent = await agentIn(corvi.root(), api, first.window.id);
  expect(agent.arguments).toBe("--quick\n");
  const hellos = async (): Promise<number> => (await agent.typed()).split("Hello SP-7").length - 1;
  await until(hellos, 1);
  await api.post(`${path}/terminal/windows`, { action: "new" });
  const second = (await run(path, "prompts", "workspace:any")).body;
  expect(second).toMatchObject({ started: false, window: { id: agent.window } });
  await until(hellos, 2);

  await mine("own.prompt", "label: Own\ntarget: new\nstart: claude\nsubmit: true", "Alone");
  const own = (await run(path, "prompts", "workspace:own")).body;
  expect(own.started).toBe(true);
  expect(own).not.toHaveProperty("inFront");
  expect(own.window.id).not.toBe(agent.window);
}, 60_000);

test("a script for new changes runs once in a change that got a worktree", async () => {
  const setups = join(corvi.root(), "setups");
  await mkdir(setups);
  const command = `echo {id} >> '${setups}'/{id}; echo end >> '${setups}'/{id}`;
  await mine("setup.script", "label: Setup\ntarget: new\nonCreate: true", command);
  const source = await repository(corvi.root(), "fresh");
  const checkout = { path: source, branch: { kind: "change" } };
  await change("SP-8", { checkouts: [{ ...checkout, location: "new" }] });
  expect(await written(join(setups, "SP-8"))).toBe("SP-8\nend\n");
  // One without a worktree has nothing to set up: the later change with one shows its turn has passed.
  await change("SP-9");
  await change("SP-10", { checkouts: [{ ...checkout, location: "new" }] });
  await written(join(setups, "SP-10"));
  expect(existsSync(join(setups, "SP-9"))).toBe(false);

  // One whose worktree could not be made has its turn when that is made after all.
  const far = await repositoryWithRemote(corvi.root(), "far");
  const remote = remoteOf(corvi.root(), "far");
  const checkouts = [{ ...checkout, path: far, location: "new" }];
  await rename(remote, `${remote}-away`);
  await change("SP-12", { checkouts });
  await rename(`${remote}-away`, remote);
  expect(existsSync(join(setups, "SP-12"))).toBe(false);
  expect((await api.post("/api/changes/SP-12/repos", { checkouts })).status).toBe(200);
  expect(await written(join(setups, "SP-12"))).toBe("SP-12\nend\n");
}, 60_000);

test("nothing runs in a finished change", async () => {
  const path = await change("SP-11");
  expect((await api.post(`${path}/cancel`, {})).status).toBe(200);
  expect((await run(path, "scripts", "workspace:tools/lint")).status).toBe(400);
  expect((await run(path, "prompts", "workspace:any")).status).toBe(400);
});

const PLACES = ["id", "title", "branch", "plan", "state", "dir", "repos", "checkout"];
const PROJECT_PLACES = ["project_id", "project_title", "project_dir", "project_repos"];

test("a text names the change and the project it runs for, and what there is none of is empty", async () => {
  const url = "https://github.com/acme/shop";
  const made = await api.post("/api/projects", { title: "Bob's shop", repositories: [url] });
  expect(made.status).toBe(201);
  const { id: project, path: folder } = made.body;
  const names = [...PLACES, ...PROJECT_PLACES].map((name) => `{${name}}`).join(" ");
  await mine(
    "all.script",
    "label: All\ntarget: new",
    `printf '[%s]\\n' ${names} "$PWD" end > all; echo end >> all`,
  );
  const all = async (path: string, at: string): Promise<string[]> => {
    const ran = await run(path, "scripts", "workspace:all");
    expect([ran.status, ran.status === 200 ? "" : ran.text]).toEqual([200, ""]);
    const lines = (await written(join(at, "all"))).split("\n");
    return lines.slice(0, 13).map((line) => line.slice(1, -1));
  };
  const about = [project, "Bob's shop", folder, url];
  const change_ = (id: string): string[] => {
    const at = join(corvi.root(), "changes", id);
    return [id, "It's one", id, join(at, "PLAN.md"), "Ideation", at, "", at];
  };
  const inProject = await change("SP-IN", { project });
  const at = (id: string): string => join(corvi.root(), "changes", id);
  expect(await all(inProject, at("SP-IN"))).toEqual([...change_("SP-IN"), ...about, at("SP-IN")]);
  const alone = await change("SP-ALONE");
  expect(await all(alone, at("SP-ALONE"))).toEqual([...change_("SP-ALONE"), "", "", "", "", at("SP-ALONE")]);
  // A project's own runs in its folder.
  expect(await all(`/api/projects/${project}`, folder)).toEqual([...PLACES.map(() => ""), ...about, folder]);
}, 60_000);

test("a project has its own files and its workspace's, but for what belongs to a phase or a workflow", async () => {
  const path = "/api/projects/bob-s-shop";
  const { path: folder } = (await api.get(path)).body;
  await mine("phased.script", "label: Phased\ntarget: new\nphases: [Ideation]", "true");
  await mine("both.script", "label: The workspace's\ntarget: new", "true");
  await writeFile(join(folder, "both.script.md"), "---\nlabel: The project's\ntarget: new\n---\ntrue\n");
  await writeFile(join(folder, "own.prompt.md"), "---\nlabel: Own\ntarget: active\n---\nWell?\n");
  const keys = async (of: string, kind: string): Promise<string[]> =>
    (await api.get(`${of}/${kind}`)).body.map(({ key }: { key: string }) => key);
  const scripts = await keys(path, "scripts");
  expect(scripts).toContain("project:both");
  expect(scripts).not.toContain("workspace:both");
  expect(scripts).not.toContain("workspace:phased");
  const prompts = await keys(path, "prompts");
  expect(prompts).toContain("project:own");
  expect(prompts).not.toContain("workspace:workflow");
  expect((await run(path, "scripts", "workspace:phased")).status).toBe(400);
  expect((await run(path, "prompts", "workspace:workflow")).status).toBe(400);
  // A file can say itself which of the two it is for.
  await mine("there.prompt", "label: There\nusableIn: [project]", "Well?");
  await mine("here.prompt", "label: Here\nusableIn: [change]", "Well?");
  expect(await keys(path, "prompts")).toContain("workspace:there");
  expect(await keys(path, "prompts")).not.toContain("workspace:here");
  expect((await run(path, "prompts", "workspace:here")).status).toBe(400);
  expect(await keys("/api/changes/SP-IN", "prompts")).toContain("workspace:here");
  expect(await keys("/api/changes/SP-IN", "prompts")).not.toContain("workspace:there");
  expect((await run("/api/changes/SP-IN", "prompts", "workspace:there")).status).toBe(400);
  // A change sees them when it is in the project, and not otherwise.
  expect(await keys("/api/changes/SP-IN", "scripts")).toContain("project:both");
  expect(await keys("/api/changes/SP-ALONE", "scripts")).toContain("workspace:both");
  const { path: other } = (await api.post("/api/projects", { title: "Gone" })).body;
  await writeFile(join(other, "own.script.md"), "---\nlabel: Own\ntarget: new\n---\ntrue\n");
  const { revision } = (await api.get("/api/projects/gone")).body;
  expect((await api.patch("/api/projects/gone", { revision, archived: true })).status).toBe(200);
  expect((await run("/api/projects/gone", "scripts", "project:own")).status).toBe(400);
});
