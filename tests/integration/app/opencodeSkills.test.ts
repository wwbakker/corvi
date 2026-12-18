/**
 * Corvi's skills as the installed opencode finds them: a pane's skills folder (links to the skill
 * folders, as `writeSkillsDelivery` makes it) named in the pane's `OPENCODE_CONFIG_CONTENT`, beside
 * opencode's own skills. opencode loads skills in its server, which lists them (`GET /api/skill`,
 * opencode 2.4.5), so no model and no login are needed. Skipped where opencode is not installed.
 *
 * opencode runs with its own home, configuration and database, on a port of its own and with a
 * password of its own, and is stopped by the handle it was started with.
 *
 * The list is of every skill opencode loaded: the `skill` permission rules that hide a pane's own
 * skills apply to the model, not to it. Those rules are what `opencode debug agents` shows, and are
 * covered where they are made (`integrations/opencode/harness/test/skills.test.ts`).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { Effect } from "effect";

import { writeSkillsDelivery } from "@corvi/agents/node";
import { opencode } from "@corvi/opencode-harness/node";
import { budget, waitFor } from "@corvi/test-support/wait";
import { testTempDir } from "../helpers.ts";

const PASSWORD = "corvi-skills-trial";

let root = "";

beforeAll(async () => {
  root = await testTempDir("opencode-skills");
});

afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

const skill = async (dir: string, name: string): Promise<string> => {
  const folder = join(dir, name);
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: What ${name} does.\n---\nDo ${name}.\n`,
  );
  return folder;
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (typeof address === "object" && address !== null) resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });

type ListedSkill = { readonly name: string; readonly path?: string };

test.skipIf(Bun.which("opencode") === null)(
  "opencode finds the pane's Corvi skills through the folder of links, beside its own",
  async () => {
    const home = join(root, "home");
    const work = join(root, "work");
    await mkdir(work, { recursive: true });
    await mkdir(home, { recursive: true });
    // A workspace's skill, which Corvi links into the pane's skills folder.
    const review = await skill(join(root, "workspace", "skills"), "review");
    // opencode's own, in its configuration directory.
    await skill(join(root, "config", "opencode", "skills"), "mine");
    const skillsDir = await Effect.runPromise(
      writeSkillsDelivery({
        root: join(root, "state", "skills"),
        skills: [{ name: "review", path: review }],
      }),
    );
    expect(skillsDir).toBeDefined();
    const content = opencode.paneEnvironment(
      {},
      { ownSubagents: true, mcpEnvironment: {}, ...(skillsDir === undefined ? {} : { skillsDir }) },
    ).OPENCODE_CONFIG_CONTENT;
    expect(content).toBeDefined();

    const port = await freePort();
    const server = Bun.spawn(["opencode", "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: work,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "data"),
        XDG_STATE_HOME: join(root, "state-opencode"),
        XDG_CACHE_HOME: join(root, "cache"),
        OPENCODE_DB: join(root, "opencode.db"),
        OPENCODE_SERVER_PASSWORD: PASSWORD,
        OPENCODE_CONFIG_CONTENT: content ?? "",
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    // What it printed, complete once it has exited.
    const said = new Response(server.stderr).text();
    try {
      const listed = async (): Promise<readonly ListedSkill[]> => {
        const response = await fetch(
          `http://127.0.0.1:${port}/api/skill?directory=${encodeURIComponent(work)}`,
          { headers: { authorization: `Basic ${btoa(`opencode:${PASSWORD}`)}` } },
        ).catch(() => undefined);
        if (response?.ok !== true) return [];
        return ((await response.json()) as { data?: readonly ListedSkill[] }).data ?? [];
      };
      // opencode loads its skill sources after the server starts: the list fills in.
      let skills: readonly ListedSkill[] = [];
      await waitFor(
        "the skills opencode found",
        async () => {
          // A server that stopped will list nothing: said at once, with what it printed.
          if (server.exitCode !== null)
            throw new Error(`opencode serve exited ${server.exitCode}: ${await said}`);
          skills = await listed();
          const names = skills.map((one) => one.name);
          return names.includes("review") && names.includes("mine");
        },
        budget(30_000),
      );
      const found = skills.find((one) => one.name === "review");
      // Read through the pane's folder: the link, not the workspace's folder itself.
      expect(found?.path).toBe(join(skillsDir ?? "", "skills", "review", "SKILL.md"));
    } finally {
      // Stopped by its handle; one that does not stop on SIGTERM in time is killed.
      server.kill();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stopped = await Promise.race([
        server.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 5000);
        }),
      ]);
      clearTimeout(timer);
      if (!stopped) {
        server.kill("SIGKILL");
        await server.exited;
      }
    }
  },
  60_000,
);
