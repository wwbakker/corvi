/** Harnesses: the agent programs, the profiles that say how one starts, the windows they start in,
 * and the sessions they kept. The programs are stand-ins that note how they were started. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { until } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";
import { agentIn, type AgentRun, shellEnv, standInAgents, type Window, windowsOf } from "../src/terminals.ts";

const corvi = suite("suite-harnesses", {
  env: shellEnv,
  config: {
    workspaces: [
      { id: "main", name: "Main" },
      { id: "strict", name: "Strict", settings: { disabledHarnesses: ["pi", "opencode"] } },
    ],
  },
  before: async (root) => {
    await standInAgents(root);
    const agent = join(root, "pi-agent");
    await mkdir(join(agent, "extensions", "footer"), { recursive: true });
    await mkdir(join(agent, "skills", "sketch"), { recursive: true });
    await writeFile(join(agent, "extensions", "footer", "index.ts"), "export {};\n");
    await writeFile(join(agent, "skills", "sketch", "SKILL.md"), "# sketch\n");
    await writeFile(join(agent, "settings.json"), '{ "theme": "mine" }\n');
    await mkdir(join(root, "claude"), { recursive: true });
    await writeFile(
      join(root, "claude", ".claude.json"),
      '{ "userID": "me", "projects": { "/elsewhere": { "allowedTools": ["Bash"] } } }',
    );
  },
});
const { api } = corvi;

type Named = { readonly key: string; readonly [field: string]: unknown };
const keys = (profiles: readonly Named[]): string[] => profiles.map((profile) => profile.key);
const profile = (answer: Answer, key: string): Named =>
  (answer.body.harnessProfiles as Named[]).find((one) => one.key === key) as Named;

const change = async (id: string, extra: object = {}): Promise<string> => {
  const made = await api.post("/api/changes", { id, state: "Ideation", ...extra });
  expect(made.status).toBe(201);
  return made.body.changeDir as string;
};
/** A profile file of the workspace, as an editor writes it. */
const workspaceProfile = (name: string, ...fields: string[]): Promise<string> =>
  corvi.write(
    `workspaces/main/harnesses/${name}.harness.md`,
    ["---", ...fields, "---", "Notes.", ""].join("\n"),
  );
const start = (id: string, body: object): Promise<Answer> =>
  api.post(`/api/changes/${id}/harness-window`, body);
/** Start a harness window and answer what its stand-in was started with. */
const started = async (id: string, program: string, body: object): Promise<AgentRun> => {
  const answer = await start(id, body);
  expect(answer.status).toBe(201);
  return agentIn(corvi.root(), program, answer.body.window);
};

test("the catalogue names every harness, whether it can run here, and the default", async () => {
  const { body } = await api.get("/api/harnesses");
  expect(body.harnesses.map((one: { id: string }) => one.id)).toEqual([
    "pi",
    "claude",
    "opencode",
    "antigravity",
  ]);
  const [pi, , , agy] = body.harnesses;
  expect(pi).toMatchObject({
    program: "pi",
    profile: "harness:pi",
    default: true,
    installed: true,
    enabled: true,
    resumes: true,
    programPath: join(corvi.root(), "bin", "pi"),
  });
  expect(agy).toMatchObject({ program: "agy", profile: "harness:antigravity", resumes: false });
  expect(body.harnesses.map((one: { efforts: unknown }) => one.efforts)).toEqual([
    "any",
    ["low", "medium", "high", "xhigh", "max"],
    "none",
    ["low", "medium", "high", "xhigh", "max"],
  ]);
});

test("a workspace that turns the default harness off gets the next one, and says so", async () => {
  const { body } = await api.get("/api/harnesses?workspace=strict");
  const [pi, claude] = body.harnesses;
  expect(pi).toMatchObject({ id: "pi", installed: true, enabled: false, default: false });
  expect(typeof pi.unavailable).toBe("string");
  expect(claude).toMatchObject({ id: "claude", enabled: true, default: true });
  expect(typeof body.defaultNote).toBe("string");
  expect((await api.get("/api/harnesses?workspace=nowhere")).status).toBe(400);
});

test("a prompt for a new window without a command opens the agent that is the default there", async () => {
  await corvi.write(
    "workspaces/strict/fresh.prompt.md",
    "---\nlabel: Fresh\ntarget: new\n---\nLook at {id}.\n",
  );
  const folder = await change("FRESH", { workspace: "strict" });
  const answer = await api.post("/api/changes/FRESH/prompts", { key: "workspace:fresh" });
  expect(answer.body).toMatchObject({ submitted: true, started: true });
  const agent = await agentIn(corvi.root(), "claude", answer.body.window.id);
  expect(agent.cwd).toBe(folder);
  expect(agent.args.at(-1)).toContain("Look at FRESH.");
  // It begins with the text, so nothing is pasted into it.
  expect(await agent.typed()).toBe("");
});

test("a harness is a choice by itself, and a profile is a file of the workspace that can build on others", async () => {
  await workspaceProfile("review", "label: Review", "harness: claude", "model: opus", "effort: high");
  await workspaceProfile("resting", "label: Resting", "basedOnHarnessProfile: pi-bare", "enabled: false");
  await workspaceProfile("lost", "label: Lost", "basedOnHarnessProfile: nothing-there");
  await workspaceProfile("wrong", "label: Wrong", "harness: pi", "extensions: 7");
  const answer = await api.get("/api/harness-profiles?workspace=main");
  expect(keys(answer.body.harnessProfiles)).toEqual(
    expect.arrayContaining([
      "harness:pi",
      "harness:claude",
      "harness:opencode",
      "harness:antigravity",
      "workspace:pi-bare",
      "workspace:harnesses/review",
    ]),
  );
  expect(profile(answer, "workspace:harnesses/review")).toMatchObject({
    source: "workspace",
    label: "Review",
    harness: "claude",
    model: "opus",
    effort: "high",
  });
  expect(profile(answer, "workspace:harnesses/resting").enabled).toBe(false);
  expect(typeof profile(answer, "workspace:harnesses/lost").problem).toBe("string");
  expect(answer.body.skipped).toMatchObject([{ key: "workspace:harnesses/wrong" }]);
  // Another workspace has only the harnesses, and what was copied into it.
  const other = await api.get("/api/harness-profiles?workspace=strict");
  expect(keys(other.body.harnessProfiles).filter((key) => !key.startsWith("harness:"))).toEqual([
    "workspace:pi-bare",
  ]);
  expect((await api.get("/api/harness-profiles?workspace=nowhere")).status).toBe(400);
});

test("a repository brings its own profiles: all of a checkout, the committed ones of a new worktree", async () => {
  const path = await repository(corvi.root(), "orders");
  const text = (label: string): string => `---\nlabel: ${label}\nharness: pi\n---\n`;
  await corvi.write("repositories/orders/.corvi/harnesses/team.harness.md", text("Team"));
  await git(path, "add", ".");
  await git(path, "commit", "--quiet", "-m", "profile");
  await corvi.write("repositories/orders/.corvi/harnesses/loose.harness.md", text("Loose"));
  const asked = async (query: string): Promise<string[]> =>
    keys((await api.get(`/api/harness-profiles?${query}`)).body.harnessProfiles).filter((key) =>
      key.startsWith("repository:"),
    );
  expect(await asked(`repository=${path}`)).toEqual([
    "repository:orders:harnesses/loose",
    "repository:orders:harnesses/team",
  ]);
  expect(await asked(`trackedRepository=${path}&repository=${path}`)).toEqual([
    "repository:orders:harnesses/team",
  ]);
  expect((await api.get("/api/harness-profiles?repository=orders")).status).toBe(400);
});

test("a change selects a profile by its key, and can be asked for one by name", async () => {
  await change("SELECT");
  const read = (query = "?views=0"): Promise<Answer> =>
    api.get(`/api/changes/SELECT/harness-profiles${query}`);
  const before = await read();
  expect(before.body.selection.userHarnessProfile).toBeUndefined();
  expect(before.body.selection.userDefault).toBe("harness:pi");
  expect(before.body.harnessProfiles.some((one: Named) => one.view !== undefined)).toBe(false);
  const chosen = await api.patch("/api/changes/SELECT", {
    userHarnessProfile: "workspace:harnesses/review",
  });
  expect(chosen.status).toBe(200);
  expect((await read()).body.selection.userHarnessProfile).toBe("workspace:harnesses/review");
  // Null takes it back, and what is not named stays.
  const other = { subagentHarnessProfile: "workspace:harnesses/review", userHarnessProfile: null };
  expect((await api.patch("/api/changes/SELECT", other)).body.userHarnessProfile).toBeFalsy();
  const { selection } = (await read()).body;
  expect(selection.userHarnessProfile).toBeUndefined();
  expect(selection.subagentHarnessProfile).toBe("workspace:harnesses/review");
  const one = await read("?reference=review&views=0");
  expect(keys(one.body.harnessProfiles)).toEqual(["workspace:harnesses/review"]);
  const { view } = (await read("?reference=harness:pi")).body.harnessProfiles[0];
  expect(view).toMatchObject({ key: "harness:pi", chain: [{ key: "harness:pi" }], warnings: [] });
  expect(view.sections.skills).toMatchObject({
    mode: "all",
    items: [{ name: "sketch", state: "included", origin: "inherited" }],
  });
  expect(view.sections.extensions.items).toMatchObject([
    { name: "footer", state: "included" },
    { name: "corvi", state: "included", byCorvi: true },
  ]);
  expect((await read("?reference=no-such")).status).toBe(400);
  expect((await api.get("/api/changes/NOWHERE/harness-profiles")).status).toBe(404);
});

test("a harness window runs the program with the profile's model and effort, in the change", async () => {
  const dir = await change("RUN");
  const answer = await start("RUN", { harnessProfile: "workspace:harnesses/review" });
  expect(answer.status).toBe(201);
  const window = (answer.body.windows as Window[]).find((one) => one.id === answer.body.window);
  expect(window).toMatchObject({
    active: true,
    agent: true,
    icon: "agent",
    harness: "workspace:harnesses/review",
  });
  expect(window?.label).toContain("Review");
  const run = await agentIn(corvi.root(), "claude", answer.body.window);
  expect(run.cwd).toBe(dir);
  expect(run.args.join(" ")).toContain("--model opus --effort high");
  expect(run.env).toMatchObject({ CORVI_CHANGE_ID: "RUN", CORVI_SESSION_ID: answer.body.window });
  // Corvi's plugin comes along, and the folder is trusted before Claude Code asks about it.
  const plugin = run.env.CLAUDE_CODE_PLUGIN_DIRS as string;
  expect(existsSync(join(plugin.split(":")[0] as string, "hooks", "hooks.json"))).toBe(true);
  const { userID, projects } = await corvi.json("claude", ".claude.json");
  expect(userID).toBe("me");
  expect(projects["/elsewhere"]).toEqual({ allowedTools: ["Bash"] });
  expect(projects[join(corvi.root(), "changes")]).toEqual({ hasTrustDialogAccepted: true });
});

test("each harness starts its own way", async () => {
  const dir = await change("WAYS");
  await corvi.write("changes/WAYS/inner/file", "");
  const pi = await started("WAYS", "pi", { harnessProfile: "harness:pi", directory: join(dir, "inner") });
  expect(pi).toMatchObject({ args: [], cwd: join(dir, "inner") });
  const agy = await started("WAYS", "agy", { harnessProfile: "harness:antigravity" });
  expect(agy.args[0]).toBe("--settings");
  expect(JSON.parse(agy.args[1] as string)).toEqual({ trustedWorkspaces: [dir] });
  await workspaceProfile("open", "label: Open", "harness: opencode", "model: zai/glm");
  const opencode = await started("WAYS", "opencode", { harnessProfile: "workspace:harnesses/open" });
  const config = JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT as string);
  expect(config).toMatchObject({
    model: "zai/glm",
    mcp: { corvi: { type: "local", command: ["corvi", "mcp"] } },
  });
  expect(config.mcp.corvi.environment).toMatchObject({ CORVI_CHANGE_ID: "WAYS" });
});

test("pi gets a folder of its own, made from the user's and the profile, and made again on a save", async () => {
  await change("FOLDER");
  const own = join(corvi.root(), "pi-agent");
  const text = (section: string): string =>
    `---\nlabel: Plain\nharness: pi\n${section}: { mode: none }\n---\n`;
  await corvi.write("workspaces/main/harnesses/plain.harness.md", text("skills"));
  const run = await started("FOLDER", "pi", { harnessProfile: "workspace:harnesses/plain" });
  const folder = run.env.PI_CODING_AGENT_DIR as string;
  expect(folder).not.toBe(own);
  const settings = (): Promise<{ theme: string; extensions: string[]; skills?: string[] }> =>
    Bun.file(join(folder, "settings.json")).json();
  const before = await settings();
  expect(before.theme).toBe("mine");
  expect(before.extensions[0]).toBe(join(own, "extensions"));
  expect(before.extensions).toHaveLength(2);
  // What pi writes there, its sessions and its login, is the user's own.
  for (const name of ["sessions", "auth.json"])
    expect(await readlink(join(folder, name))).toBe(join(own, name));
  const saved = await api.put("/api/files/save", {
    root: { _tag: "workspace", workspace: "main" },
    file: "harnesses/plain.harness.md",
    text: text("extensions"),
  });
  expect(saved.status).toBe(200);
  await until(async () => (await settings()).extensions, before.extensions.slice(1));
  expect(await corvi.json("pi-agent", "settings.json")).toEqual({ theme: "mine" });
});

test("a window that cannot start as asked is refused, and none opens", async () => {
  await change("REFUSE");
  await change("REFUSE-STRICT", { workspace: "strict" });
  const pi = "harness:pi";
  for (const [id, body, status] of [
    ["REFUSE", { harnessProfile: "workspace:none" }, 400],
    ["REFUSE", {}, 400],
    [
      "REFUSE",
      { harnessProfile: pi, resume: { harness: "claude", sessionId: "s" }, directory: "change" },
      400,
    ],
    ["REFUSE", { harnessProfile: pi, resume: { harness: "pi", sessionId: "s" }, directory: "/" }, 400],
    ["REFUSE-STRICT", { harnessProfile: pi }, 400],
    ["NOWHERE", { harnessProfile: pi }, 404],
  ] as const)
    expect({ body, status: (await start(id, body)).status }).toEqual({ body, status });
  expect(await windowsOf(api, "changes/REFUSE").list()).toEqual([]);
});

/** A session of Claude Code, as it leaves one in its folder. */
const claudeSession = (id: string, cwd: string): Promise<string> =>
  corvi.write(
    `claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}/${id}.jsonl`,
    [
      { type: "mode", mode: "normal" },
      {
        type: "user",
        sessionId: id,
        cwd,
        timestamp: "2026-02-01T10:00:00.000Z",
        message: { role: "user", content: "Fix the parser" },
      },
      {
        type: "assistant",
        sessionId: id,
        cwd,
        timestamp: "2026-02-01T10:00:05.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Where is it?" },
            { type: "text", text: "Looking." },
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
          ],
        },
      },
      {
        type: "user",
        sessionId: id,
        cwd,
        timestamp: "2026-02-01T10:00:06.000Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "parser.ts", is_error: false }],
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );
/** A session of pi, the same. */
const piSession = (id: string, cwd: string, said = "Write the tests"): Promise<string> =>
  corvi.write(
    `pi-agent/sessions/--${cwd.slice(1).replace(/[/:]/g, "-")}--/${id}.jsonl`,
    [
      { type: "session", version: 3, id, timestamp: "2026-02-02T10:00:00.000Z", cwd },
      ...(said === ""
        ? []
        : [
            {
              type: "message",
              id: "a",
              timestamp: "2026-02-02T10:00:01.000Z",
              message: { role: "user", content: [{ type: "text", text: said }] },
            },
          ]),
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );

test("the sessions agents ran in a change are offered, and one is resumed where it ran", async () => {
  const dir = await change("SESSIONS");
  await corvi.write("changes/SESSIONS/inner/file", "");
  await claudeSession("11111111-1111-4111-8111-111111111111", dir);
  await piSession("pi-1", join(dir, "inner"));
  // Not of this change, though the name of its folder begins the same; and one nobody spoke in.
  await piSession("pi-2", `${dir}-more`);
  await piSession("pi-3", dir, "");
  const sessions = (await api.get("/api/changes/SESSIONS/harness-sessions")).body;
  expect(sessions).toHaveLength(2);
  expect(sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        harness: "claude",
        sessionId: "11111111-1111-4111-8111-111111111111",
        cwd: dir,
        where: "",
        title: "Fix the parser",
      }),
      expect.objectContaining({ harness: "pi", sessionId: "pi-1", cwd: join(dir, "inner"), where: "inner" }),
    ]),
  );
  const pi = await started("SESSIONS", "pi", {
    harnessProfile: "harness:pi",
    directory: join(dir, "inner"),
    resume: { harness: "pi", sessionId: "pi-1" },
  });
  expect(pi).toMatchObject({ args: ["--session", "pi-1"], cwd: join(dir, "inner") });
  const claude = await started("SESSIONS", "claude", {
    harnessProfile: "harness:claude",
    directory: dir,
    resume: { harness: "claude", sessionId: "11111111-1111-4111-8111-111111111111" },
  });
  expect(claude.args.join(" ")).toContain("--resume 11111111-1111-4111-8111-111111111111");
  // The window says which session is open in it, before the agent reports anything.
  await until(
    async () =>
      (await windowsOf(api, "changes/SESSIONS").list()).flatMap((window) =>
        (window.agentSessions ?? []).map((session: { sessionId: string }) => session.sessionId),
      ),
    ["11111111-1111-4111-8111-111111111111", "pi-1"],
  );
});

test("a finished change keeps copies of its sessions, to read back", async () => {
  const dir = await change("KEPT");
  await corvi.write("changes/KEPT/inner/file", "");
  await claudeSession("22222222-2222-4222-8222-222222222222", dir);
  await piSession("pi-kept", join(dir, "inner"));
  expect((await api.get("/api/changes/KEPT/transcripts")).body).toEqual([]);
  expect((await api.post("/api/changes/KEPT/cancel", {})).status).toBe(200);
  const kept = (await api.get("/api/changes/KEPT/transcripts")).body;
  // The newest first.
  expect(kept).toMatchObject([
    { harness: "pi", sessionId: "pi-kept", where: "inner", entries: 1 },
    { harness: "claude", where: "", title: "Fix the parser", entries: 5 },
  ]);
  const read = await api.get(`/api/changes/KEPT/transcript?id=${encodeURIComponent(kept[1].id)}`);
  expect(read.body.summary).toEqual(kept[1]);
  expect(read.body.entries).toMatchObject([
    { _tag: "Message", role: "user", text: "Fix the parser", at: "2026-02-01T10:00:00.000Z" },
    { _tag: "Thinking", text: "Where is it?" },
    { _tag: "Message", role: "assistant", text: "Looking." },
    { _tag: "ToolCall", name: "Bash" },
    { _tag: "ToolResult", name: "Bash", output: "parser.ts", error: false },
  ]);
  const transcript = (query: string): Promise<Answer> => api.get(`/api/changes/KEPT/transcript${query}`);
  expect((await transcript("")).status).toBe(400);
  for (const id of ["claude/none.jsonl", "claude/../../change.json"])
    expect((await transcript(`?id=${encodeURIComponent(id)}`)).status).toBe(404);
});

test("a project starts a harness in its own folder, and has profiles and sessions too", async () => {
  const { path } = (await api.post("/api/projects", { title: "Shop" })).body;
  const profiles = (await api.get("/api/projects/shop/harness-profiles")).body;
  expect(keys(profiles.harnessProfiles)).toContain("workspace:harnesses/review");
  expect(profiles.selection).toBeDefined();
  await piSession("pi-shop", path);
  expect((await api.get("/api/projects/shop/harness-sessions")).body).toMatchObject([
    { harness: "pi", sessionId: "pi-shop", where: "" },
  ]);
  const answer = await api.post("/api/projects/shop/harness-window", { harnessProfile: "harness:pi" });
  expect(answer.status).toBe(201);
  const run = await agentIn(corvi.root(), "pi", answer.body.window);
  expect(run.cwd).toBe(path);
  expect(run.env.CORVI_PROJECT_ID).toBe("shop");
  const refused = await api.post("/api/projects/shop/harness-window", { harnessProfile: "workspace:none" });
  expect(refused.status).toBe(400);
});

test("a project can choose its own profiles, for itself, its changes and those still to be made", async () => {
  const { path } = (await api.post("/api/projects", { title: "Chooses" })).body;
  await Bun.write(join(path, "mine.harness.md"), "---\nlabel: Mine\nharness: pi\n---\n");
  const record = join(path, "PROJECT.md");
  const chosen = "title: Chooses\nharnessProfileDefaults:\n  user: project:mine";
  await Bun.write(record, (await Bun.file(record).text()).replace("title: Chooses", chosen));
  expect(
    (await api.post("/api/changes", { id: "HP-CH", project: "chooses", state: "Ideation" })).status,
  ).toBe(201);
  const workspace = (await api.get("/api/projects/chooses")).body.workspace;
  for (const where of [
    "/api/projects/chooses/harness-profiles",
    "/api/changes/HP-CH/harness-profiles",
    `/api/harness-profiles?workspace=${workspace}&project=chooses`,
    // The usual workspace goes without saying.
    "/api/harness-profiles?project=chooses",
  ]) {
    const { harnessProfiles, ...more } = (await api.get(where)).body;
    expect(keys(harnessProfiles)).toContain("project:mine");
    // The choices for a new change are only listed: what is chosen by itself is said once there is one.
    if (where.startsWith("/api/harness-profiles")) continue;
    expect(more.selection.userDefault).toBe("project:mine");
  }
  const without = (await api.get(`/api/harness-profiles?workspace=${workspace}`)).body;
  expect(JSON.stringify(without)).not.toContain("project:mine");
});
