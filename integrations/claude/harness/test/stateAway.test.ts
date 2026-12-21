import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { testTempDir } from "@corvi/test-support/temp";
import { claude } from "../src/node/index.ts";
import { claudeProjectDirectoryName } from "../src/transcriptFormat.ts";

let tmp: string;
beforeEach(async () => {
  tmp = await testTempDir("claude-away");
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

const line = (cwd: string, text: string): string =>
  `${JSON.stringify({ type: "user", cwd, message: { role: "user", content: text } })}\n`;

const session = async (root: string, cwd: string, id: string, text: string): Promise<string> => {
  const folder = join(root, claudeProjectDirectoryName(cwd));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${id}.jsonl`), line(cwd, text));
  return join(folder, `${id}.jsonl`);
};

const away = async (
  config: string,
): Promise<Exclude<Effect.Success<ReturnType<typeof claude.stateAway>>, "none">> => {
  const state = await Effect.runPromise(claude.stateAway({ CLAUDE_CONFIG_DIR: config }, join(tmp, "home")));
  if (state === "none") throw new Error("claude has a state to take");
  return state;
};

test("claude's state goes as its login, its global file and the user's own settings, in one directory", async () => {
  const state = await away(join(tmp, "config"));
  expect(state.carried).toContainEqual({ from: join(tmp, "config", ".claude.json"), as: ".claude.json" });
  // The login is the one file both machines write.
  expect(state.carried.filter((entry) => entry.follows === true)).toEqual([
    { from: join(tmp, "config", ".credentials.json"), as: ".credentials.json", follows: true },
  ]);
  expect(state.carried.map((entry) => entry.as)).toContain("settings.json");
  // Never every session, nor plugins whose records name this machine's paths.
  expect(state.carried.map((entry) => entry.as)).not.toContain("projects");
  expect(state.carried.map((entry) => entry.as)).not.toContain("plugins");
  expect(state.variables("/there/state")).toEqual({ CLAUDE_CONFIG_DIR: "/there/state" });
});

test("without a named configuration directory the global file is the one beside the default", async () => {
  const state = await Effect.runPromise(claude.stateAway({ PATH: "" }, "/home/me"));
  if (state === "none") throw new Error("claude has a state to take");
  expect(state.carried).toContainEqual({ from: "/home/me/.claude.json", as: ".claude.json" });
  expect(state.sessions).toMatchObject({ root: "/home/me/.claude/projects", as: "projects" });
});

test("the sessions of a directory are copied as sessions of another, there and back", async () => {
  const state = await away(join(tmp, "config"));
  if (state.sessions === "stay") throw new Error("claude's sessions go");
  const here = "/srv/changes/PROJ-1";
  const there = "/Users/me/worker/changes/PROJ-1";
  const root = state.sessions.root;
  await session(root, here, "top", `look at ${here}/repo/a.ts, not ${here}-other/b.ts`);
  await session(root, `${here}/subagents/reviewer`, "below", "a subagent's");
  // A neighbour whose folder only starts the same, and another change, are not the change's.
  await session(root, `${here}-other`, "neighbour", "not ours");
  await session(root, "/srv/changes/PROJ-2", "elsewhere", "not ours either");
  // What a session keeps beside its file goes with it.
  const beside = join(root, claudeProjectDirectoryName(here), "top", "subagents");
  await mkdir(beside, { recursive: true });
  await writeFile(join(beside, "side.jsonl"), line(here, "a side chain"));

  const out = join(tmp, "out");
  const copied = await Effect.runPromise(
    state.sessions.copy({ from: { root, directories: [here] }, to: { root: out, directory: there } }),
  );
  expect(copied).toBe(2);
  expect((await readdir(out)).sort()).toEqual(
    [claudeProjectDirectoryName(there), claudeProjectDirectoryName(`${there}/subagents/reviewer`)].sort(),
  );
  const top = await readFile(join(out, claudeProjectDirectoryName(there), "top.jsonl"), "utf8");
  expect(JSON.parse(top)).toMatchObject({
    cwd: there,
    message: { content: `look at ${there}/repo/a.ts, not ${here}-other/b.ts` },
  });
  expect(
    JSON.parse(
      await readFile(join(out, claudeProjectDirectoryName(there), "top", "subagents", "side.jsonl"), "utf8"),
    ),
  ).toMatchObject({ cwd: there });

  // And back: what was written there is a session of the directory here.
  await session(out, there, "made-there", `wrote ${there}/repo/new.ts`);
  const back = join(tmp, "back");
  expect(
    await Effect.runPromise(
      state.sessions.copy({ from: { root: out, directories: [there] }, to: { root: back, directory: here } }),
    ),
  ).toBe(3);
  expect(
    JSON.parse(await readFile(join(back, claudeProjectDirectoryName(here), "made-there.jsonl"), "utf8")),
  ).toMatchObject({ cwd: here, message: { content: `wrote ${here}/repo/new.ts` } });
  expect(await readFile(join(back, claudeProjectDirectoryName(here), "top.jsonl"), "utf8")).toBe(
    await readFile(join(root, claudeProjectDirectoryName(here), "top.jsonl"), "utf8"),
  );
});

test("a session filed under two spellings of one directory goes as the one written last", async () => {
  const state = await away(join(tmp, "config"));
  if (state.sessions === "stay") throw new Error("claude's sessions go");
  const root = state.sessions.root;
  const [real, named, there] = ["/data/changes/PROJ-1", "/home/me/changes/PROJ-1", "/w/PROJ-1"];
  const stale = await session(root, named, "same", "before the first stay");
  const current = await session(root, real, "same", "after the first stay");
  await utimes(stale, new Date(1_000_000), new Date(1_000_000));
  await utimes(current, new Date(2_000_000), new Date(2_000_000));
  const copy = (directories: string[], out: string): Promise<number> =>
    Effect.runPromise(
      state.sessions === "stay"
        ? Effect.succeed(0)
        : state.sessions.copy({ from: { root, directories }, to: { root: out, directory: there } }),
    );
  // Whichever is read first.
  for (const [directories, out] of [
    [[real, named], join(tmp, "one")],
    [[named, real], join(tmp, "two")],
  ] as const) {
    await copy([...directories], out);
    expect(
      JSON.parse(await readFile(join(out, claudeProjectDirectoryName(there), "same.jsonl"), "utf8")),
    ).toMatchObject({ message: { content: "after the first stay" } });
  }
});
