import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { AwayState } from "@corvi/agents/harnesses";
import { testTempDir } from "@corvi/test-support/temp";
import { pi } from "../src/node/index.ts";
import { piSessionDirectoryName } from "../src/transcriptFormat.ts";

let tmp: string;
let home: string;
let agentDir: string;
beforeEach(async () => {
  tmp = await testTempDir("pi-away");
  home = join(tmp, "home");
  agentDir = join(home, ".pi", "agent");
  await mkdir(agentDir, { recursive: true });
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

const away = async (env: Record<string, string> = {}): Promise<AwayState> => {
  const state = await Effect.runPromise(pi.stateAway(env, home));
  if (state === "none") throw new Error("pi has a state to take");
  return state;
};

const session = async (folder: string, cwd: string, id: string, text: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, `${id}.jsonl`),
    [
      JSON.stringify({ type: "session", id, cwd }),
      JSON.stringify({ type: "message", message: { role: "user", content: text } }),
      "",
    ].join("\n"),
  );
};

test("pi's logins follow, and what is built for this machine stays", async () => {
  const state = await away();
  expect(state.carried.filter((entry) => entry.follows === true).map((entry) => entry.as)).toEqual([
    "auth.json",
    "mcp-auth.json",
  ]);
  const places = state.carried.map((entry) => entry.as);
  expect(places).toContain("extensions");
  for (const stays of ["npm", "bin", "sessions"]) expect(places).not.toContain(stays);
  // That machine's own choice of a session directory would win over the carried state.
  expect(state.unset).toEqual(["PI_CODING_AGENT_SESSION_DIR"]);
  // Made there, so pi can install its packages through the pane's link to them.
  expect(state.made).toContain("npm");
});

test("pi trusts there what it trusts of the change here, and is told of no other directory", async () => {
  const rewrite = (await away()).carried.find((entry) => entry.as === "trust.json")!.rewrite!;
  const change = { from: ["/srv/changes/P-1", "/link/P-1"], to: "/w/P-1" };
  const text = JSON.stringify({
    "/srv/changes/P-1": true,
    "/link/P-1/app": false,
    "/srv/changes/P-10": true,
    "/home/me/private": true,
  });
  expect(JSON.parse(rewrite(text, change))).toEqual({ "/w/P-1": true, "/w/P-1/app": false });
  expect(JSON.parse(rewrite("{ half", change))).toEqual({});
});

test("a pane's generated directory names nothing of this machine once it is made for another", async () => {
  await mkdir(join(home, ".agents", "skills"), { recursive: true });
  const from = join(tmp, "generated");
  const to = join(tmp, "made");
  await mkdir(from);
  await mkdir(to);
  await symlink(join(agentDir, "auth.json"), join(from, "auth.json"));
  await symlink(join(agentDir, "npm"), join(from, "npm"));
  await writeFile(join(from, "AGENTS.md"), "be brief\n");
  await writeFile(
    join(from, "settings.json"),
    JSON.stringify({
      theme: "dark",
      sessionDir: join(home, "pi-sessions"),
      extensions: [
        join(agentDir, "extensions"),
        "/checkout/integrations/pi/src",
        "/opt/mine/extension.ts",
        "+builtin:mcp",
        "-/opt/other.ts",
      ],
      skills: [`+${join(home, ".agents", "skills", "grill")}`],
      packages: ["npm:@example/tools@1.0.0", "/srv/pi-footer", { source: "/srv/pi-header", skills: [] }],
    }),
  );
  await writeFile(
    join(from, "mcp.json"),
    JSON.stringify({ mcpServers: { notes: { command: `${home}/notes` }, docs: { command: "npx" } } }),
  );
  const state = await away();
  const left = await Effect.runPromise(
    state.generatedEnvironment!({
      from,
      to,
      state: "/w/state/pi",
      delivered: (path) =>
        path.startsWith("/checkout/") ? path.replace("/checkout", "/w/corvi") : undefined,
    }),
  );
  expect(await readlink(join(to, "auth.json"))).toBe("/w/state/pi/auth.json");
  expect(await readlink(join(to, "npm"))).toBe("/w/state/pi/npm");
  expect(await readFile(join(to, "AGENTS.md"), "utf8")).toBe("be brief\n");
  const text = await readFile(join(to, "settings.json"), "utf8");
  expect(JSON.parse(text)).toEqual({
    theme: "dark",
    extensions: ["/w/state/pi/extensions", "/w/corvi/integrations/pi/src", "+builtin:mcp"],
    skills: ["/w/state/pi/agents-skills", "+/w/state/pi/agents-skills/grill"],
    packages: ["npm:@example/tools@1.0.0"],
  });
  expect(text).not.toContain(home);
  expect([...left].sort()).toEqual([
    "/opt/mine/extension.ts",
    "/srv/pi-footer",
    "/srv/pi-header",
    `the MCP server notes, which runs ${home}/notes`,
  ]);
});

test("a profile that turns the shared skills off has them off there too", async () => {
  await mkdir(join(home, ".agents", "skills"), { recursive: true });
  const from = join(tmp, "generated");
  const to = join(tmp, "made");
  await mkdir(from);
  await mkdir(to);
  await writeFile(
    join(from, "settings.json"),
    JSON.stringify({ skills: [`!${join(home, ".agents", "skills")}/*`] }),
  );
  await Effect.runPromise(
    (await away()).generatedEnvironment!({ from, to, state: "/w/pi", delivered: () => undefined }),
  );
  expect(JSON.parse(await readFile(join(to, "settings.json"), "utf8"))).toEqual({
    skills: ["!/w/pi/agents-skills/*"],
  });
});

const here = "/srv/changes/PROJ-1";
const there = "/Users/me/worker/PROJ-1";

test("the change's sessions go and come back as sessions of the directory they are on", async () => {
  const { sessions } = await away();
  if (sessions.kind !== "files") throw new Error("pi's sessions go");
  const folder = (root: string, cwd: string): string => join(root, piSessionDirectoryName(cwd));
  await session(folder(sessions.root, `${here}/app`), `${here}/app`, "one", `look at ${here}/app/a.ts`);
  await session(folder(sessions.root, `${here}-2`), `${here}-2`, "neighbour", "not ours");
  const out = join(tmp, "out");
  expect(
    await Effect.runPromise(
      sessions.go!({
        from: { root: sessions.root, directories: [here] },
        to: { root: out, directory: there },
      }),
    ),
  ).toBe(1);
  expect(await readdir(out)).toEqual([piSessionDirectoryName(`${there}/app`)]);
  const text = await readFile(join(folder(out, `${there}/app`), "one.jsonl"), "utf8");
  expect(text).toContain(`"cwd":"${there}/app"`);
  expect(text).toContain(`look at ${there}/app/a.ts`);

  await session(folder(out, there), there, "two", "made there");
  await Effect.runPromise(
    sessions.back({
      from: { root: out, directories: [there] },
      to: { root: sessions.root, directory: here },
    }),
  );
  expect(await readFile(join(folder(sessions.root, here), "two.jsonl"), "utf8")).toContain(`"cwd":"${here}"`);
});

test("sessions kept in a directory the user chose are found there, and come back to it", async () => {
  const chosen = join(tmp, "chosen");
  const { sessions } = await away({ PI_CODING_AGENT_SESSION_DIR: chosen });
  if (sessions.kind !== "files") throw new Error("pi's sessions go");
  await session(chosen, here, "flat", "kept flat");
  // One from before the directory was chosen.
  await session(join(agentDir, "sessions", piSessionDirectoryName(here)), here, "older", "kept by directory");
  const out = join(tmp, "out");
  expect(
    await Effect.runPromise(
      sessions.go!({ from: { root: chosen, directories: [here] }, to: { root: out, directory: there } }),
    ),
  ).toBe(2);
  await rm(chosen, { recursive: true });
  await Effect.runPromise(
    sessions.back({ from: { root: out, directories: [there] }, to: { root: chosen, directory: here } }),
  );
  expect((await readdir(chosen)).sort()).toEqual(["flat.jsonl", "older.jsonl"]);
});
