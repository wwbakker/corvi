import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { testTempDir } from "@corvi/test-support/temp";
import { claudeLogin } from "../src/node/away.ts";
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
  if (state.sessions.kind !== "files") throw new Error("claude's sessions go");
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

  // An image is no text to rewrite, whatever bytes it has.
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0xc3]);
  await writeFile(join(beside, "shot.png"), image);

  const out = join(tmp, "out");
  const copied = await Effect.runPromise(
    state.sessions.go!({ from: { root, directories: [here] }, to: { root: out, directory: there } }),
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

  expect(
    await readFile(join(out, claudeProjectDirectoryName(there), "top", "subagents", "shot.png")),
  ).toEqual(image);

  // And back: what was written there is a session of the directory here.
  await session(out, there, "made-there", `wrote ${there}/repo/new.ts`);
  const back = join(tmp, "back");
  expect(
    await Effect.runPromise(
      state.sessions.back({ from: { root: out, directories: [there] }, to: { root: back, directory: here } }),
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
  if (state.sessions.kind !== "files") throw new Error("claude's sessions go");
  const root = state.sessions.root;
  const [real, named, there] = ["/data/changes/PROJ-1", "/home/me/changes/PROJ-1", "/w/PROJ-1"];
  const stale = await session(root, named, "same", "before the first stay");
  const current = await session(root, real, "same", "after the first stay");
  await utimes(stale, new Date(1_000_000), new Date(1_000_000));
  await utimes(current, new Date(2_000_000), new Date(2_000_000));
  const copy = (directories: string[], out: string): Promise<number> =>
    Effect.runPromise(
      state.sessions.kind !== "files"
        ? Effect.succeed(0)
        : state.sessions.go!({ from: { root, directories }, to: { root: out, directory: there } }),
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

test("a directory of another machine is trusted with each repository in it, though nothing of it is here", async () => {
  const config = join(tmp, "trusted");
  await mkdir(config, { recursive: true });
  const kept = "/w/changes/PROJ-0";
  await writeFile(
    join(config, ".claude.json"),
    JSON.stringify({ projects: { [kept]: { hasTrustDialogAccepted: true } } }),
  );
  await Effect.runPromise(
    claude.trust!({
      root: "/w/changes",
      directory: "/w/changes/PROJ-1",
      env: { CLAUDE_CONFIG_DIR: config },
      home: join(tmp, "home"),
      repositoriesThere: ["/w/changes/PROJ-1/app", "/w/changes/PROJ-1/lib"],
    }),
  );
  const { projects } = JSON.parse(await readFile(join(config, ".claude.json"), "utf8")) as {
    projects: Record<string, { hasTrustDialogAccepted?: boolean }>;
  };
  for (const directory of ["/w/changes", "/w/changes/PROJ-1/app", "/w/changes/PROJ-1/lib", kept])
    expect(projects[directory]?.hasTrustDialogAccepted).toBe(true);
});

test("what the user's settings need of this machine is named", async () => {
  const config = join(tmp, "settings");
  await mkdir(config, { recursive: true });
  const home = join(tmp, "home");
  await writeFile(
    join(config, "settings.json"),
    JSON.stringify({
      enabledPlugins: { "tidy@market": true, "off@market": false },
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: `python3 "${home}/hooks/stop.py" --quiet` }] }],
        PreToolUse: [{ hooks: [{ type: "command", command: "jq -r .tool" }] }],
      },
      statusLine: { type: "command", command: "~/bin/line" },
    }),
  );
  await writeFile(
    join(config, ".claude.json"),
    JSON.stringify({
      mcpServers: { notes: { command: "node", args: [`${home}/notes.js`] }, docs: { command: "npx" } },
    }),
  );
  expect((await away(config)).notCarried).toEqual([
    "the plugin tidy@market",
    `${home}/hooks/stop.py, which a hook or the status line runs`,
    "~/bin/line, which a hook or the status line runs",
    `the MCP server notes, which runs ${home}/notes.js`,
  ]);
  // Nothing to say of settings that need nothing, or that are not there.
  expect((await away(join(tmp, "none"))).notCarried).toEqual([]);
});

test("on macOS, where the login is in the keychain, one made on a worker is kept apart", () => {
  expect(claudeLogin("/c", "darwin")).toMatchObject({ follows: true, keptApart: true });
  expect(claudeLogin("/c", "linux").keptApart).toBeUndefined();
});

test("what claude learned in the change goes with its sessions, and the newer of two stands", async () => {
  const state = await away(join(tmp, "learned"));
  if (state.sessions.kind !== "files") throw new Error("claude's sessions go");
  const { root, go, back } = state.sessions;
  const [here, there, out] = ["/srv/changes/P-1", "/w/P-1", join(tmp, "learned-out")];
  const memory = (store: string, cwd: string): string =>
    join(store, claudeProjectDirectoryName(cwd), "memory");
  const learn = async (store: string, cwd: string, text: string, at: number): Promise<void> => {
    await mkdir(memory(store, cwd), { recursive: true });
    await writeFile(join(memory(store, cwd), "MEMORY.md"), text);
    await utimes(join(memory(store, cwd), "MEMORY.md"), at, at);
  };
  const read = (store: string, cwd: string): Promise<string> =>
    readFile(join(memory(store, cwd), "MEMORY.md"), "utf8");
  // A session below the repository: what was learned is the repository's.
  await session(root, `${here}/app/src`, "one", "hello");
  await learn(root, `${here}/app`, `see ${here}/app/a.ts`, 1000);
  await symlink(tmp, join(memory(root, `${here}/app`), "elsewhere"));
  // The change's own, where no session is left.
  await learn(root, here, "of the change", 1000);
  // Filed under a name that begins the same.
  await learn(root, `${here}-2`, "another change's", 1000);
  await Effect.runPromise(go!({ from: { root, directories: [here] }, to: { root: out, directory: there } }));
  expect(await read(out, there)).toBe("of the change");
  expect(await read(out, `${there}/app`)).toBe(`see ${there}/app/a.ts`);
  expect(await readdir(out)).not.toContain(claudeProjectDirectoryName(`${there}-2`));

  await learn(out, `${there}/app`, `also ${there}/app/b.ts`, 2000);
  const bring = back({ from: { root: out, directories: [there] }, to: { root, directory: here } });
  await Effect.runPromise(bring);
  expect(await read(root, `${here}/app`)).toBe(`also ${here}/app/b.ts`);
  await learn(root, `${here}/app`, "newer here", 3000);
  await Effect.runPromise(bring);
  expect(await read(root, `${here}/app`)).toBe("newer here");
});
