/**
 * Skills over a running server: a workspace's index lists its skill folders (and only the files
 * outside them as configuration), and "Import skill…" lists what the programs keep on this machine
 * and copies the picked ones in — a linked skill as what it leads to, a name already there refused,
 * and a folder the server did not list refused.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ConfigIndex, ImportableSkills, SkillImported } from "@corvi/contracts/config-files";
import { DEFAULT_WORKSPACE } from "../src/workspace/server/index.ts";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const WORKSPACE = DEFAULT_WORKSPACE.id;
const ROOT = { _tag: "workspace", workspace: WORKSPACE } as const;
const ROOT_QUERY = `root=workspace&workspace=${WORKSPACE}`;
const at = (path: string): string => join(tmp, "workspaces", WORKSPACE, path);
const write = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const skillText = (name: string, description = `What ${name} does.`): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nDo ${name}.\n`;

/** The programs' own skill folders, as each harness finds them from the server's environment. */
const claudeSkills = (): string => join(tmp, "claude", "skills");
const piSkills = (): string => join(tmp, "pi-agent", "skills");
/** The server's home directory. */
const home = (): string => join(tmp, "home");
/** A repository one of the workspace's changes uses. */
const repo = (): string => join(tmp, "repos", "api");
/** Somewhere a linked skill really lives: outside every folder that is listed. */
const elsewhere = (): string => join(tmp, "elsewhere");

const getJson = async <T>(path: string): Promise<T> => {
  const response = await fetch(`${url}${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const importing = (into: string, skills: readonly { folder: string; name: string }[]): Promise<Response> =>
  fetch(`${url}/api/config/skills/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ root: ROOT, into, skills }),
  });

beforeAll(async () => {
  tmp = await testTempDir("skills-routes");
  // The workspace's own: a skill at the top of skills/, one deeper, one with a script beside its
  // SKILL.md that is the skill's (not a configuration file), one that names another folder, and
  // a link to a skill outside the configuration, which is not walked.
  await write(at("skills/review/SKILL.md"), skillText("review"));
  await write(at("skills/review/helper.prompt.md"), "---\nlabel: Not config\n---\n");
  await write(at("team/tools/deploy/SKILL.md"), skillText("deploy"));
  await write(at("skills/misnamed/SKILL.md"), skillText("other"));
  await write(at("skills/dupe-a/docs/SKILL.md"), skillText("docs"));
  await write(at("skills/dupe-b/docs/SKILL.md"), skillText("docs"));
  await write(join(elsewhere(), "outside", "SKILL.md"), skillText("outside"));
  await mkdir(at("skills"), { recursive: true });
  await symlink(join(elsewhere(), "outside"), at("skills/outside"));
  // A profile whose harness cannot keep what its skills section asks.
  await write(
    at("harnesses/claude-none.harness.md"),
    "---\nlabel: Claude, no skills\nbasedOnHarnessProfile: claude\nskills: { mode: none }\n---\n",
  );
  await write(
    at("subagents/quiet.subagent.md"),
    "---\nlabel: Quiet\nbasedOnHarnessProfile: claude\nskills: { mode: none }\n---\nWork.\n",
  );
  // A SKILL.md that is a link: to a file outside the configuration, and to nothing. Neither folder
  // is a skill, and the outside file is never read.
  await write(join(elsewhere(), "secret.txt"), skillText("leak"));
  await mkdir(at("skills/leak"), { recursive: true });
  await symlink(join(elsewhere(), "secret.txt"), at("skills/leak/SKILL.md"));
  await mkdir(at("skills/dangling"), { recursive: true });
  await symlink(join(elsewhere(), "gone.md"), at("skills/dangling/SKILL.md"));
  // A folder that is a link out of the configuration: no copy lands through it.
  await mkdir(join(elsewhere(), "target"), { recursive: true });
  await symlink(join(elsewhere(), "target"), at("linked-out"));
  // What the programs keep: claude's, and pi's, one of which is a link to a skill elsewhere.
  await write(join(claudeSkills(), "summarize", "SKILL.md"), skillText("summarize"));
  await write(join(claudeSkills(), "summarize", "notes.txt"), "kept with it\n");
  await write(join(claudeSkills(), "review", "SKILL.md"), skillText("review", "Claude's review."));
  await write(join(claudeSkills(), "not-a-skill", "README.md"), "no SKILL.md\n");
  await write(join(elsewhere(), "linked", "SKILL.md"), skillText("linked"));
  await mkdir(piSkills(), { recursive: true });
  await symlink(join(elsewhere(), "linked"), join(piSkills(), "linked"));
  // A repository a change of the workspace uses, with a skill of its own for Claude Code.
  await write(join(repo(), ".claude", "skills", "deploy", "SKILL.md"), skillText("deploy"));
  await write(
    join(tmp, "changes", "uses-api", "change.json"),
    `${JSON.stringify({
      id: "uses-api",
      branch: "uses-api",
      workspace: WORKSPACE,
      state: "Implementation",
      createdAt: "2026-01-01T00:00:00.000Z",
      checkouts: [{ path: repo(), location: "new", branch: { kind: "change" } }],
    })}\n`,
  );
  // Skills any program reads from the home directory: the server's own, for this test.
  await write(join(home(), ".agents", "skills", "shared", "SKILL.md"), skillText("shared"));
  ({ server, url } = await startTestServer(tmp, { env: { HOME: home() } }));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("the index lists each skill folder once, with what is wrong with it; its files are not config", async () => {
  const index = await getJson<ConfigIndex>(`/api/config/index?${ROOT_QUERY}`);
  const skills = new Map((index.skills ?? []).map((skill) => [skill.path, skill]));
  expect([...skills.keys()].sort()).toEqual([
    "skills/dupe-a/docs",
    "skills/dupe-b/docs",
    "skills/misnamed",
    "skills/review",
    "team/tools/deploy",
  ]);
  expect(skills.get("skills/review")).toMatchObject({ name: "review", description: "What review does." });
  expect(skills.get("skills/review")?.problems ?? []).toEqual([]);
  expect(skills.get("team/tools/deploy")?.name).toBe("deploy");
  expect(skills.get("skills/misnamed")?.problems?.[0]).toContain("is not the folder's name");
  expect(skills.get("skills/dupe-a/docs")?.problems?.[0]).toContain("docs");
  expect(skills.get("skills/dupe-b/docs")?.problems?.[0]).toContain("docs");
  // A file in a skill's folder is the skill's.
  expect(index.files.some((file) => file.path.startsWith("skills/review/"))).toBe(false);
});

test("import lists each program's skills on this machine, by the folder they are in", async () => {
  const listed = await getJson<ImportableSkills>(`/api/config/skills/importable?${ROOT_QUERY}`);
  const agents = join(home(), ".agents", "skills");
  const ours = listed.skills.filter((skill) => [claudeSkills(), piSkills(), agents].includes(skill.folder));
  expect(ours.map((skill) => [skill.folder, skill.name, skill.description]).sort()).toEqual([
    [claudeSkills(), "review", "Claude's review."],
    [claudeSkills(), "summarize", "What summarize does."],
    [agents, "shared", "What shared does."],
    [piSkills(), "linked", "What linked does."],
  ]);
  // Each folder once, named as a person reads it.
  expect(new Set(ours.map((skill) => skill.folderLabel)).size).toBe(3);
  expect(ours.find((skill) => skill.folder === agents)?.folderLabel).toBe("~/.agents/skills");
});

test("picked skills are copied in, a linked one as what it leads to", async () => {
  const response = await importing("skills", [
    { folder: claudeSkills(), name: "summarize" },
    { folder: piSkills(), name: "linked" },
  ]);
  expect(response.status).toBe(200);
  expect(((await response.json()) as SkillImported).paths).toEqual(["skills/summarize", "skills/linked"]);
  expect(await readFile(at("skills/summarize/notes.txt"), "utf8")).toBe("kept with it\n");
  expect((await lstat(at("skills/linked"))).isSymbolicLink()).toBe(false);
  expect(await readFile(at("skills/linked/SKILL.md"), "utf8")).toBe(skillText("linked"));
  const index = await getJson<ConfigIndex>(`/api/config/index?${ROOT_QUERY}`);
  expect((index.skills ?? []).map((skill) => skill.path)).toContain("skills/linked");
});

test("a name already there is refused, and nothing of the request is copied", async () => {
  const response = await importing("skills", [
    { folder: claudeSkills(), name: "review" },
    { folder: claudeSkills(), name: "summarize" },
  ]);
  expect(response.status).toBe(409);
  expect(await readFile(at("skills/review/SKILL.md"), "utf8")).toBe(skillText("review"));
});

test("a folder the server did not list, a name that is a path, or a folder with no SKILL.md is refused", async () => {
  expect((await importing("skills", [{ folder: elsewhere(), name: "outside" }])).status).toBe(400);
  expect((await importing("skills", [{ folder: claudeSkills(), name: "../summarize" }])).status).toBe(400);
  expect((await importing("skills", [{ folder: claudeSkills(), name: "not-a-skill" }])).status).toBe(400);
});

test("a copy lands only inside the configuration, and never inside a skill", async () => {
  const summarize = [{ folder: claudeSkills(), name: "summarize" }];
  // Out by `..`, or through a folder that is a link out.
  expect((await importing("../escape", summarize)).status).toBe(400);
  expect((await importing("skills/../../escape", summarize)).status).toBe(400);
  expect((await importing("linked-out", summarize)).status).toBe(400);
  expect(await readdir(join(elsewhere(), "target"))).toEqual([]);
  // Into a skill, or a folder inside one: its files are the skill's.
  const linked = [{ folder: piSkills(), name: "linked" }];
  expect((await importing("skills/review", linked)).status).toBe(400);
  await mkdir(at("skills/review/refs"), { recursive: true });
  expect((await importing("skills/review/refs", linked)).status).toBe(400);
});

test("a SKILL.md that links out of the configuration, or to nothing, makes no skill", async () => {
  const index = await getJson<ConfigIndex>(`/api/config/index?${ROOT_QUERY}`);
  const paths = (index.skills ?? []).map((skill) => skill.path);
  expect(paths).not.toContain("skills/leak");
  expect(paths).not.toContain("skills/dangling");
});

test("a profile whose harness cannot hide its own skills is marked with the warning", async () => {
  const index = await getJson<ConfigIndex>(`/api/config/index?${ROOT_QUERY}`);
  const entry = index.files.find((file) => file.path === "harnesses/claude-none.harness.md");
  expect(entry?.problems ?? []).toEqual([]);
  expect(entry?.warnings?.join("; ")).toContain("cannot hide its own skills, so they stay on");
  // So is a subagent profile that asks the same of it.
  const subagent = index.files.find((file) => file.path === "subagents/quiet.subagent.md");
  expect(subagent?.warnings?.join("; ")).toContain("cannot hide its own skills, so they stay on");
});

test("a repository the workspace's changes use offers its own skills, named by the repository", async () => {
  const listed = await getJson<ImportableSkills>(`/api/config/skills/importable?${ROOT_QUERY}`);
  const fromRepo = listed.skills.filter((skill) => skill.folder === join(repo(), ".claude", "skills"));
  expect(fromRepo.map((skill) => [skill.folderLabel, skill.name])).toEqual([
    ["api/.claude/skills", "deploy"],
  ]);
  const response = await importing("team", [{ folder: join(repo(), ".claude", "skills"), name: "deploy" }]);
  expect(response.status).toBe(200);
  expect(await readFile(at("team/deploy/SKILL.md"), "utf8")).toBe(skillText("deploy"));
});

test("a skill from the home directory's .agents/skills is copied in too", async () => {
  const response = await importing("skills", [{ folder: join(home(), ".agents", "skills"), name: "shared" }]);
  expect(response.status).toBe(200);
  expect(await readFile(at("skills/shared/SKILL.md"), "utf8")).toBe(skillText("shared"));
});
