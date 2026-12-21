/**
 * Corvi's skills as the installed Claude Code finds them: a pane's skills folder (Claude's manifest
 * beside links to the skill folders, as `writeSkillsDelivery` makes it) is a plugin named in the
 * pane's `CLAUDE_CODE_PLUGIN_DIRS`. `claude plugin details` lists a plugin's skills without a
 * session (Claude Code 2.1.337), so no model and no login are needed. Skipped where claude is not
 * installed.
 *
 * Claude Code runs with an empty configuration directory and home of its own: nothing of the
 * user's is read, and no login is copied in.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { writeSkillsDelivery } from "@corvi/agents/node";
import { claude } from "@corvi/claude-harness/node";
import { testTempDir } from "../helpers.ts";

let root = "";

beforeAll(async () => {
  root = await testTempDir("claude-skills");
});

afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

test.skipIf(Bun.which("claude") === null)(
  "Claude Code finds the pane's Corvi skills through the plugin's folder of links",
  async () => {
    const review = join(root, "workspace", "skills", "review");
    await mkdir(review, { recursive: true });
    await writeFile(
      join(review, "SKILL.md"),
      "---\nname: review\ndescription: What review does.\n---\nDo it.\n",
    );
    const skillsDir = await Effect.runPromise(
      writeSkillsDelivery({
        root: join(root, "state", "skills"),
        skills: [{ name: "review", path: review }],
        files: claude.skills?.folderFiles ?? [],
      }),
    );
    expect(skillsDir).toBeDefined();
    const pane = claude.paneEnvironment?.(
      {},
      { ownSubagents: true, mcpEnvironment: {}, ...(skillsDir === undefined ? {} : { skillsDir }) },
    );
    const work = join(root, "work");
    await mkdir(join(root, "config"), { recursive: true });
    await mkdir(join(root, "home"), { recursive: true });
    await mkdir(work, { recursive: true });
    const run = Bun.spawn(["claude", "plugin", "details", "corvi-skills"], {
      cwd: work,
      env: {
        PATH: process.env.PATH ?? "",
        TERM: "dumb",
        HOME: join(root, "home"),
        CLAUDE_CONFIG_DIR: join(root, "config"),
        ...Object.fromEntries(
          Object.entries(pane ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toMatch(/Skills \(1\)\s+review/);
  },
  60_000,
);
