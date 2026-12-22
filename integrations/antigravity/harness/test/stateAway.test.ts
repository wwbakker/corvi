import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { AwaySessions, AwayState } from "@corvi/agents/harnesses";
import { testTempDir } from "@corvi/test-support/temp";
import { antigravity } from "../src/node/index.ts";

let tmp: string;
beforeEach(async () => {
  tmp = await realpath(await testTempDir("agy-away"));
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

const away = async (home: string): Promise<AwayState> => {
  const state = await Effect.runPromise(antigravity.stateAway({}, home));
  if (state === "none") throw new Error("agy has a state to take");
  return state;
};
const sessionsOf = async (home: string): Promise<AwaySessions> => {
  const { sessions } = await away(home);
  if (sessions.kind !== "files") throw new Error("agy's conversations go");
  return sessions;
};

/** The script a pane there finds as `agy`, in the state's own directory. */
const script = async (dir: string): Promise<string> => {
  const programs = join(dir, "programs");
  await mkdir(programs, { recursive: true });
  await writeFile(join(programs, "agy"), (await away("/home/me")).programs!(dir).agy!);
  await chmod(join(programs, "agy"), 0o755);
  return programs;
};

test("only the login follows, and one that is in a keyring is kept apart", async () => {
  const { carried } = await away("/home/me");
  expect(carried.filter((entry) => entry.follows === true)).toEqual([
    {
      from: "/home/me/.gemini/antigravity-cli/antigravity-oauth-token",
      as: "antigravity-cli/antigravity-oauth-token",
      follows: true,
      keptApart: true,
    },
  ]);
});

test("agy there starts the real one on the carried state, as in an SSH session", async () => {
  const dir = join(tmp, "it's a state");
  const programs = await script(dir);
  const real = join(tmp, "bin");
  await mkdir(real);
  await writeFile(join(real, "agy"), '#!/bin/sh\nprintf "%s\\n" "$SSH_TTY" "$@"\n');
  await chmod(join(real, "agy"), 0o755);
  const run = (path: string): Bun.SyncSubprocess<"pipe", "pipe"> =>
    Bun.spawnSync(["agy", "--continue", "-i", "two words"], { env: { PATH: path } });
  expect(run(`${programs}:${real}:/usr/bin:/bin`).stdout.toString().split("\n")).toEqual([
    "/dev/null",
    `--gemini_dir=${dir}`,
    "--continue",
    "-i",
    "two words",
    "",
  ]);
  // It never finds itself.
  const none = run(`${programs}:${join(tmp, "empty")}`);
  expect(none.exitCode).toBe(127);
  expect(none.stderr.toString()).toContain("not installed on this machine");
});

const conversation = async (root: string, cwd: string, id: string, said: string): Promise<void> => {
  await mkdir(join(root, "conversations"), { recursive: true });
  await mkdir(join(root, "brain", id), { recursive: true });
  await mkdir(join(root, "cache"), { recursive: true });
  await writeFile(join(root, "conversations", `${id}.db`), said);
  await writeFile(join(root, "brain", id, "task.md"), said);
  const map = join(root, "cache", "last_conversations.json");
  const before = JSON.parse(await readFile(map, "utf8").catch(() => "{}")) as object;
  await writeFile(map, JSON.stringify({ ...before, [cwd]: id }));
};

test("no conversation goes, and one made there comes back as history alone", async () => {
  const home = join(tmp, "home");
  const { root, go, back: bring } = await sessionsOf(home);
  // agy would go on with a moved one in the directory it began in.
  expect((await away(home)).notCarried.join()).toContain("its earlier conversations");
  const out = join(tmp, "out");
  const [here, there] = ["/srv/changes/P-1", "/w/P-1"];
  await conversation(root, `${here}/subagents/r`, "aaa-1", "begun here");
  expect(go).toBeUndefined();

  await conversation(out, `${there}/subagents/r`, "ccc-3", "made there");
  await writeFile(join(out, "conversations", "ccc-3.db-wal"), "not yet in it");
  // A second one in the same directory, which agy's map then names in place of the first.
  await conversation(out, `${there}/subagents/r`, "ddd-4", "made there after it");
  // Not an id: taken for one, it would bring the whole state, the login and the map with it.
  await writeFile(join(out, "conversations", "...db"), "stray");
  const back = { from: { root: out, directories: [there] }, to: { root, directory: here } };
  expect(await Effect.runPromise(bring(back))).toBe(2);
  expect((await readdir(join(root, "conversations"))).sort()).toEqual([
    "aaa-1.db",
    "ccc-3.db",
    "ccc-3.db-wal",
    "ddd-4.db",
  ]);
  expect(await readFile(join(root, "brain", "ccc-3", "task.md"), "utf8")).toBe("made there");
  // What is gone on with here is still the one that began here.
  expect(JSON.parse(await readFile(join(root, "cache", "last_conversations.json"), "utf8"))).toEqual({
    [`${here}/subagents/r`]: "aaa-1",
  });
});

test("an MCP server that runs a file of this machine is named", async () => {
  await mkdir(join(tmp, ".gemini", "config"), { recursive: true });
  await writeFile(
    join(tmp, ".gemini", "config", "mcp_config.json"),
    JSON.stringify({
      mcpServers: { notes: { command: "~/notes/run" }, docs: { command: "npx", args: ["docs"] } },
    }),
  );
  expect((await away(tmp)).notCarried.slice(1)).toEqual(["the MCP server notes, which runs ~/notes/run"]);
});

/** The installed agy, with no home, bus or login of the user's: a flag its help does not list may
 * go with any update, and then this says so. */
test.skipIf(Bun.which("agy") === null)(
  "the installed agy still keeps its state where the flag says",
  async () => {
    const dir = join(tmp, "state");
    const home = join(tmp, "nobody");
    await mkdir(home);
    const programs = await script(dir);
    const id = "0a6d19e7-a04a-45c2-b00e-f98948fa48d5";
    await conversation(join(dir, "antigravity-cli"), home, id, "x".repeat(4096));
    const ran = Bun.spawnSync(["agy", "conversations", "list"], {
      cwd: home,
      env: {
        PATH: `${programs}:${process.env.PATH ?? ""}`,
        HOME: home,
        XDG_RUNTIME_DIR: home,
        DBUS_SESSION_BUS_ADDRESS: "disabled:",
      },
      timeout: 30_000,
    });
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString()).toContain(id.slice(0, 8));
    expect(await readdir(home)).not.toContain(".gemini");
  },
  40_000,
);
