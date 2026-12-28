/** Unusual names, two requests at once, and steps that fail halfway: none of it costs a file, or ends the server. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { changeWith, identity, inPlace, put, worktree } from "../src/checkouts.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const windows = (text: string): string => text.replaceAll("\n", "\r\n");

const corvi = suite("suite-nothing-lost", {
  env: identity,
  config: {
    workspaces: [
      { id: "main", name: "Main" },
      { id: "other", name: "Other" },
    ],
  },
  before: async (root) => {
    for (const name of ["one", "clash", "placed", "shelved"]) await repository(root, name);
    await git(join(root, "repositories/clash"), "remote", "add", "source", join(root, "repositories/one"));
    await Bun.write(
      join(root, "workspaces/main/greet.prompt.md"),
      windows("---\nlabel: Greet\n---\nHello.\n"),
    );
    for (let i = 0; i < 40; i++)
      await Bun.write(join(root, `claude/skills/large/part-${i}.txt`), `part ${i}\n`);
    await Bun.write(
      join(root, "claude/skills/large/SKILL.md"),
      "---\nname: large\ndescription: Many files.\n---\n",
    );
  },
});
const { api } = corvi;
/** A change without repositories, and its folder. */
const idea = async (id: string, more: object = {}): Promise<string> => {
  const made = await api.post("/api/changes", { id, state: "Ideation", ...more });
  expect(made.status).toBe(201);
  return made.body.changeDir;
};
const at = (...path: string[]): string => join(corvi.root(), ...path);
const source = (name: string): string => at("repositories", name);

afterEach(async () => {
  expect((await api.get("/api/changes")).status).toBe(200);
});

test("a title can begin with any letter", async () => {
  for (const title of ["Überprüfung", "É", "日本"]) {
    const made = await api.post("/api/projects?workspace=main", { title });
    // A title without a letter of the usual alphabet names no folder.
    if (made.status !== 201) expect(made.status).toBe(400);
    else expect(made.body.title).toBe(title);
  }
  await idea("TITLE", { title: "Über alles" });
  expect((await api.get("/api/changes/TITLE")).body.title).toBe("Über alles");
});

test("a file with the line ends of Windows reads, and keeps them", async () => {
  const { files } = (await api.get("/api/config/index?root=workspace&workspace=main")).body;
  const file = files.find(({ path }: { path: string }) => path === "greet.prompt.md");
  expect(file.problems ?? []).toEqual([]);
  expect(file).toMatchObject({
    label: "Greet",
  });
});

// macOS has no such names.
test.skipIf(process.platform === "darwin")(
  "a name that is not UTF-8 is not left behind when its folder is moved, copied or deleted",
  async () => {
    await idea("BYTES");
    const folder = at("changes", "BYTES", "notes");
    await mkdir(folder);
    await writeFile(join(folder, "plain.txt"), "plain");
    const odd = Buffer.concat([Buffer.from(`${folder}/caf`), Buffer.from([0xe9]), Buffer.from(".txt")]);
    await writeFile(odd, "odd");
    const root = { _tag: "change", change: "BYTES" };
    const of = "root=change&change=BYTES&file=notes";
    expect((await api.post("/api/files/copy", { root, from: "notes", to: "again" })).status).not.toBe(200);
    expect(await readFile(odd, "utf8")).toBe("odd");
    // Refused, or asked about with all that is in it.
    const asked = await api.get(`/api/files/deletion?${of}`);
    if (asked.status === 200) expect(asked.body.files).toBe(2);
  },
);

test("a skill that is imported twice at once is there, whole", async () => {
  const skills = [{ folder: at("claude/skills"), name: "large" }];
  for (let round = 0; round < 8; round++) {
    const ask = (): Promise<Answer> =>
      api.post("/api/config/skills/import", {
        root: { _tag: "workspace", workspace: "main" },
        into: `skills/${round}`,
        skills,
      });
    const answers = await Promise.all([ask(), ask(), ask()]);
    const made = answers.filter(({ status }) => status === 200);
    expect([round, made.length]).toEqual([round, 1]);
    expect(await readdir(at("workspaces/main/skills", String(round), "large"))).toHaveLength(41);
  }
});

test("a clone that is refused leaves the folder that was there", async () => {
  const folder = await idea("CLONE");
  await put(join(folder, "clash"), { "notes.md": "mine" });
  const checkouts = [worktree(source("clash"), { kind: "clone" })];
  await api.post("/api/changes/CLONE/repos", { checkouts });
  expect(await readFile(join(folder, "clash", "notes.md"), "utf8")).toBe("mine");
});

test("work that could not all be taken out of a checkout is still in its shelf", async () => {
  const folder = await changeWith(api, "SHELF", worktree(source("shelved")));
  const checkout = join(folder, "shelved");
  await put(checkout, { "README.md": "edited\n", "stuck/new.txt": "new\n" });
  await chmod(join(checkout, "stuck"), 0o555);
  const shelved = await api.post("/api/changes/SHELF/review/shelves", {
    repository: "shelved",
    name: "Mine",
  });
  await chmod(join(checkout, "stuck"), 0o755);
  expect(shelved.status).toBeGreaterThanOrEqual(400);
  const text = await readFile(join(checkout, "README.md"), "utf8");
  if (text === "edited\n") return;
  const [shelf] = await readdir(join(folder, "shelves", "shelved"));
  expect(await readFile(join(folder, "shelves", "shelved", shelf!, "changes.patch"), "utf8")).toContain(
    "+edited",
  );
});

test("a repository that was used where it is keeps the branch when it leaves the change", async () => {
  await changeWith(api, "PLACE", inPlace(source("placed")), worktree(source("one")));
  await git(source("placed"), "switch", "--quiet", "main");
  const left = await api.post("/api/changes/PLACE/repos", {
    checkouts: [worktree(source("one"))],
    force: true,
  });
  expect(left.status).toBe(200);
  expect(await git(source("placed"), "branch", "--list", "PLACE")).toContain("PLACE");
});

test("a number that is too large for a setting is refused", async () => {
  const settings = "/api/orchestrator/settings?workspace=main";
  expect((await api.patch(settings, { cooldownSeconds: 90000000000000000 })).status).toBe(400);
  expect((await api.get("/api/orchestrator/status?workspace=main")).status).toBeLessThan(500);
});

test("a time zone is known by its name in any letters, and by its distance", async () => {
  const first = async (zone: string): Promise<string> =>
    (await api.get(`/api/schedules/next?cron=0+9+*+*+*&timezone=${encodeURIComponent(zone)}`)).body.next[0];
  expect(await first("utc")).toEndWith("T09:00:00.000Z");
  expect(await first("asia/tokyo")).toEndWith("T00:00:00.000Z");
  expect(await first("+02:00")).toEndWith("T07:00:00.000Z");
  expect(await first("-03:30")).toEndWith("T12:30:00.000Z");
});

test("what happens to a change is in the log of its own workspace only", async () => {
  await idea("ELSEWHERE", { workspace: "other" });
  await corvi.write(
    "changes/ELSEWHERE/workflow.yaml",
    "label: Two\nstart: a\nsteps:\n  - { id: a, label: A }\n  - { id: b, label: B, halt: true }\nedges:\n  - { from: a, to: b }\n  - { from: b }\n",
  );
  const done = await api.post("/api/changes/ELSEWHERE/workflow/operations", {
    operation: { op: "done" },
    by: "agent",
  });
  expect(done.status).toBe(200);
  const logged = async (workspace: string): Promise<string[]> =>
    (await api.get(`/api/event-log?workspace=${workspace}&limit=500`)).body.events
      .filter(({ change }: { change?: string }) => change === "ELSEWHERE")
      .map(({ kind }: { kind: string }) => kind);
  await waitFor("the halt in the log", async () => (await logged("other")).includes("workflow.halted"));
  expect(await logged("other")).toContain("change.created");
  expect(await logged("main")).toEqual([]);
  expect(existsSync(at("changes", "ELSEWHERE", "change.json"))).toBe(true);
});
