/** Corvi's skills reaching a pane: a launch writes the folder its profile picks and names it in
 * `CORVI_SKILLS_DIR`; pi reads them from its generated settings, and a shell pane's hand-started pi
 * too; a profile that turns Corvi's skills off gets no folder; a repository's skill is only for the
 * changes with its checkout; the orchestrator gets the workspace's only. Against isolated config
 * and state. */
import { afterAll, expect, test } from "bun:test";
import { mkdir, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import type { Change } from "@corvi/changes/record";
import { withHarnessStandIns } from "@corvi/test-support/server";
import { skillsIn, workspaceConfigSources } from "../src/capabilities/configFiles.ts";
import type { SubagentRecord } from "@corvi/agents/node";
import {
  harnessProfileLaunchByKey,
  subagentHarnessProfileLaunch,
  orchestratorHarnessProfileLaunch,
  userHarnessProfileLaunch,
} from "../src/harnesses/server/env.ts";
import { SKILLS_DIR_VARIABLE } from "../src/terminals/server/window-env.ts";
import { afterConfigChange, skillsBeforeSave } from "../src/config-files/routes.ts";
import { configPath, reloadConfigSync, settingsOf, workspaceOf } from "../src/workspace/server/index.ts";
import { runEffect, testTempDir } from "./helpers.ts";

const previous = {
  config: process.env.CORVI_CONFIG,
  agentDir: process.env.PI_CODING_AGENT_DIR,
  path: process.env.PATH,
};
const own = await testTempDir("skills-delivery");
process.env.CORVI_CONFIG = join(own, "config.json");
process.env.PI_CODING_AGENT_DIR = join(own, "agent");
// Every harness offered, whatever this machine has installed.
process.env.PATH = withHarnessStandIns(own, previous.path ?? "");
await mkdir(join(own, "agent"), { recursive: true });
await writeFile(join(own, "agent", "settings.json"), "{}\n");
await writeFile(
  configPath(),
  `${JSON.stringify({ changesRoot: join(own, "changes"), harnessProfileDefaults: { user: "workspace:harnesses/as-claude" } }, null, 2)}\n`,
);
reloadConfigSync();

afterAll(async () => {
  for (const [name, value] of [
    ["CORVI_CONFIG", previous.config],
    ["PI_CODING_AGENT_DIR", previous.agentDir],
    ["PATH", previous.path],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  reloadConfigSync();
  await rm(own, { recursive: true, force: true });
});

const workspaceDir = (): string => join(dirname(configPath()), "workspaces", "default");
const write = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const skillText = (name: string): string => `---\nname: ${name}\ndescription: What ${name} does.\n---\n`;
const profile = (id: string, base: string, extra = ""): Promise<void> =>
  write(
    join(workspaceDir(), "harnesses", `${id}.harness.md`),
    ["---", `label: ${id}`, `basedOnHarnessProfile: ${base}`, extra, "---", ""]
      .filter((l) => l !== "")
      .join("\n"),
  );

const REVIEW = join(workspaceDir(), "skills", "review");
const DOCS = join(workspaceDir(), "skills", "docs");
await write(join(REVIEW, "SKILL.md"), skillText("review"));
await write(join(DOCS, "SKILL.md"), skillText("docs"));
await profile("as-claude", "claude");
await profile("as-pi", "pi");
await profile("pi-own-only", "pi", "skills: { mode: harness }");
await profile("pi-just-docs", "pi", "skills: { mode: none, include: [docs] }");

const change = {
  id: "skills-change",
  branch: "skills-change",
  checkouts: [],
  workspace: "default",
  state: "Implementation",
  createdAt: "2026-01-01T00:00:00.000Z",
} as Change;

/** The skills a launch's folder holds, by name, and where each leads. */
const delivered = async (env: Record<string, string>): Promise<Record<string, string>> => {
  const dir = env[SKILLS_DIR_VARIABLE];
  if (dir === undefined) return {};
  const names = await readdir(join(dir, "skills"));
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await readlink(join(dir, "skills", name))] as const)),
  );
};
const piSkillsOf = async (agentDir: string | undefined): Promise<readonly string[]> => {
  if (agentDir === undefined) throw new Error("expected a generated pi environment");
  const settings = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as {
    skills?: string[];
  };
  return settings.skills ?? [];
};

test("a launch gets the workspace's skills in its folder, and pi lists them in its settings", async () => {
  const launch = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-pi"));
  expect(await delivered(launch.env)).toEqual({ docs: DOCS, review: REVIEW });
  const skills = await piSkillsOf(launch.dir);
  expect(skills).toContain(REVIEW);
  expect(skills).toContain(DOCS);
});

test("the folder carries the files the harnesses asked for, so claude reads it as a plugin", async () => {
  const launch = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-claude"));
  const dir = launch.env[SKILLS_DIR_VARIABLE];
  expect(dir).toBeDefined();
  const manifest = JSON.parse(await readFile(join(dir ?? "", ".claude-plugin", "plugin.json"), "utf8")) as {
    name: string;
  };
  expect(manifest.name).toBe("corvi-skills");
});

test("a profile with Corvi's skills off gets no folder; one that includes one gets just it", async () => {
  const off = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/pi-own-only"));
  expect(off.env[SKILLS_DIR_VARIABLE]).toBeUndefined();
  expect(await piSkillsOf(off.dir)).not.toContain(REVIEW);
  const one = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/pi-just-docs"));
  expect(await delivered(one.env)).toEqual({ docs: DOCS });
  expect(await piSkillsOf(one.dir)).toContain(DOCS);
  expect(await piSkillsOf(one.dir)).not.toContain(REVIEW);
});

test("a shell pane whose profile is claude's still gives a pi started in it Corvi's skills", async () => {
  const launch = await runEffect(userHarnessProfileLaunch(change));
  expect(launch.key).toBe("workspace:harnesses/as-claude");
  expect(await delivered(launch.env)).toEqual({ docs: DOCS, review: REVIEW });
  // pi's built-in profile is generated beside it, with the same skills in its settings.
  const skills = await piSkillsOf(launch.env["PI_CODING_AGENT_DIR"]);
  expect(skills).toContain(REVIEW);
});

test("a repository's skill is only for the changes with its checkout, and hides the workspace's of its name", async () => {
  const checkout = join(own, "repos", "api");
  await write(join(checkout, ".corvi", "skills", "review", "SKILL.md"), skillText("review"));
  await write(join(checkout, ".corvi", "deploy", "SKILL.md"), skillText("deploy"));
  const workspace = workspaceOf(change);
  const without = await runEffect(skillsIn(workspaceConfigSources(workspace)));
  expect(without.skills.map((skill) => skill.name).sort()).toEqual(["docs", "review"]);
  const withApi = await runEffect(
    skillsIn(workspaceConfigSources(workspace, [{ name: "api", path: checkout }])),
  );
  expect(withApi.skills.map((skill) => [skill.name, skill.source]).sort()).toEqual([
    ["deploy", "repository"],
    ["docs", "workspace"],
    ["review", "repository"],
  ]);
  expect(withApi.checks.find((check) => check.folder.path === REVIEW)?.warnings[0]).toContain("hidden by");
});

test("the orchestrator gets the workspace's skills", async () => {
  const { launch } = await runEffect(
    orchestratorHarnessProfileLaunch(workspaceOf(change), "orchestrator-test"),
  );
  expect(await delivered(launch.env)).toEqual({ docs: DOCS, review: REVIEW });
});

test("the same skills give the same folder; a skill added gives another", async () => {
  const first = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-pi"));
  const again = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-pi"));
  expect(again.env[SKILLS_DIR_VARIABLE]).toBe(first.env[SKILLS_DIR_VARIABLE]);
  await write(join(workspaceDir(), "skills", "extra", "SKILL.md"), skillText("extra"));
  const more = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-pi"));
  expect(more.env[SKILLS_DIR_VARIABLE]).not.toBe(first.env[SKILLS_DIR_VARIABLE]);
  await Effect.runPromise(
    Effect.promise(() => rm(join(workspaceDir(), "skills", "extra"), { recursive: true })),
  );
});

test("a path in the skills section is read from the profile's folder", async () => {
  await profile("pi-by-path", "pi", "skills: { mode: none, include: [./skills/review] }");
  await profile("claude-without", "claude", "skills: { exclude: [./skills/docs] }");
  const included = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/pi-by-path"));
  expect(await delivered(included.env)).toEqual({ review: REVIEW });
  expect(await piSkillsOf(included.dir)).toContain(REVIEW);
  const excluded = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/claude-without"));
  expect(await delivered(excluded.env)).toEqual({ review: REVIEW });
});

test("a pi typed into a shell pane gets the skills the pane's profile chooses", async () => {
  await profile("as-claude", "claude", "skills: { exclude: [docs] }");
  try {
    const launch = await runEffect(userHarnessProfileLaunch(change));
    expect(await delivered(launch.env)).toEqual({ review: REVIEW });
    const skills = await piSkillsOf(launch.env["PI_CODING_AGENT_DIR"]);
    expect(skills).toContain(REVIEW);
    expect(skills).not.toContain(DOCS);
    // Its own directory: a window of the built-in pi profile neither shares nor rewrites it.
    const builtin = await runEffect(harnessProfileLaunchByKey(change, "builtin:pi"));
    expect(builtin.dir).not.toBe(launch.env["PI_CODING_AGENT_DIR"]);
    expect(await piSkillsOf(builtin.dir)).toContain(DOCS);
    expect(await piSkillsOf(launch.env["PI_CODING_AGENT_DIR"])).not.toContain(DOCS);
  } finally {
    await profile("as-claude", "claude");
  }
});

test("a subagent whose profile turns skills off gets no folder; one on the default gets Corvi's", async () => {
  await profile("pi-none", "pi", "skills: { mode: none }");
  const subagent = async (id: string, base: string): Promise<SubagentRecord> => {
    await write(
      join(workspaceDir(), "subagents", `${id}.subagent.md`),
      `---\nlabel: ${id}\nbasedOnHarnessProfile: ${base}\n---\nWork.\n`,
    );
    return {
      id,
      changeId: change.id,
      profile: `workspace:subagents/${id}`,
      label: id,
      harness: "pi",
      createdBy: "user",
      createdAt: "2026-01-01T00:00:00.000Z",
      log: [],
    };
  };
  const quiet = await runEffect(subagentHarnessProfileLaunch(change, await subagent("quiet", "pi-none")));
  expect(quiet.env[SKILLS_DIR_VARIABLE]).toBeUndefined();
  expect(await piSkillsOf(quiet.dir)).not.toContain(REVIEW);
  const usual = await runEffect(subagentHarnessProfileLaunch(change, await subagent("usual", "as-pi")));
  expect(await delivered(usual.env)).toEqual({ docs: DOCS, review: REVIEW });
});

test("a SKILL.md save that keeps the same skills regenerates nothing; one that changes them, or a new skill, does", async () => {
  // The change on disk, so regeneration finds it.
  await write(
    join(settingsOf(workspaceOf(change)).changesRoot, change.id, "change.json"),
    `${JSON.stringify({ id: change.id, branch: change.branch, workspace: "default", state: "Implementation", createdAt: change.createdAt })}\n`,
  );
  const root = { _tag: "workspace", workspace: "default" } as const;
  const launch = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/as-pi"));
  const settings = join(launch.dir ?? "", "settings.json");
  const marked = async (): Promise<void> => {
    const now = JSON.parse(await readFile(settings, "utf8")) as Record<string, unknown>;
    await writeFile(settings, `${JSON.stringify({ ...now, marker: true })}\n`);
  };
  const stillMarked = async (): Promise<boolean> =>
    (JSON.parse(await readFile(settings, "utf8")) as { marker?: boolean }).marker === true;

  await marked();
  // A save, as the save route makes it: the skills before, the write, then the change.
  const save = async (text: string): Promise<void> => {
    const before = await runEffect(skillsBeforeSave(root, "skills/review/SKILL.md"));
    expect(before).toBeDefined();
    await write(join(REVIEW, "SKILL.md"), text);
    await runEffect(afterConfigChange(root, ["skills/review/SKILL.md"], false, [], before));
  };
  await save(skillText("review").replace("What review does.", "Reviews, better."));
  expect(await stillMarked()).toBe(true);
  // A save that breaks the skill takes it from the panes: that regenerates.
  await save(skillText("review").replace("name: review", "name: wrong"));
  expect(await stillMarked()).toBe(false);
  expect(await piSkillsOf(launch.dir)).not.toContain(REVIEW);
  await save(skillText("review"));
  await marked();

  const fresh = join(workspaceDir(), "skills", "fresh");
  await write(join(fresh, "SKILL.md"), skillText("fresh"));
  try {
    await runEffect(afterConfigChange(root, ["skills/fresh/SKILL.md"]));
    expect(await stillMarked()).toBe(false);
    expect(await piSkillsOf(launch.dir)).toContain(fresh);
  } finally {
    await rm(fresh, { recursive: true, force: true });
    await write(join(REVIEW, "SKILL.md"), skillText("review"));
  }
});
