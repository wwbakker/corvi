/** Completing or cancelling a change keeps Corvi's global agent extension links working: a link
 * into the change's directory is repointed at the app's checkout before the worktree goes
 * (`src/change/server/extensions.ts`). */
import { expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import type { ExtensionDirs } from "@corvi/agents/node";
import { CliError } from "@corvi/contracts/errors";
import { testTempDir } from "@corvi/test-support/temp";
import { preserveExtensionLinks } from "../src/change/server/extensions.ts";

type Fixture = {
  readonly root: string;
  readonly dirs: ExtensionDirs;
  readonly change: string;
  readonly app: string;
};

const withFixture = async (body: (f: Fixture) => Promise<void>): Promise<void> => {
  const root = await realpath(await testTempDir("change-extensions"));
  const f: Fixture = {
    root,
    dirs: { opencode: join(root, "opencode"), antigravity: join(root, "agy") },
    change: join(root, "changes", "update-dependencies-2"),
    app: join(root, "app"),
  };
  await mkdir(f.dirs.opencode, { recursive: true });
  await mkdir(f.dirs.antigravity, { recursive: true });
  // agy's plugin is linked into the change's worktree; opencode's into the app's own checkout.
  const plugin = join(f.change, "corvi", "agy-plugin");
  await mkdir(plugin, { recursive: true });
  await symlink(plugin, join(f.dirs.antigravity, "corvi"));
  const entry = join(f.app, "opencode-plugin", "index.ts");
  await mkdir(join(entry, ".."), { recursive: true });
  await writeFile(entry, "export {}");
  await symlink(entry, join(f.dirs.opencode, "corvi.ts"));
  try {
    await body(f);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

type Call = { command: readonly string[]; cwd: string };

const recorder = (): {
  readonly calls: Call[];
  readonly run: (command: readonly string[], cwd: string) => Effect.Effect<void>;
} => {
  const calls: Call[] = [];
  const run = (command: readonly string[], cwd: string): Effect.Effect<void> =>
    Effect.sync(() => {
      calls.push({ command, cwd });
    });
  return { calls, run };
};

test("the installed app repoints a link into the change at its own checkout, and only that one", () =>
  withFixture(async (f) => {
    const { calls, run } = recorder();
    const notes = await Effect.runPromise(
      preserveExtensionLinks({ dirs: f.dirs, appRoot: f.app, repoint: true }, f.change, run),
    );
    // The install writes into exactly the folders Corvi inspected, whatever the server's own env says.
    expect(calls).toEqual([
      {
        command: [
          "env",
          `OPENCODE_PLUGIN_DIR=${f.dirs.opencode}`,
          `ANTIGRAVITY_PLUGIN_DIR=${f.dirs.antigravity}`,
          "bun",
          "scripts/extension.ts",
          "install:antigravity",
        ],
        cwd: f.app,
      },
    ]);
    expect(notes).toEqual([`repointed Corvi's antigravity extension at ${f.app}`]);
  }));

test("nothing linked into the change: nothing to do", () =>
  withFixture(async (f) => {
    const { calls, run } = recorder();
    const other = join(f.root, "changes", "another");
    const notes = await Effect.runPromise(
      preserveExtensionLinks({ dirs: f.dirs, appRoot: f.app, repoint: true }, other, run),
    );
    expect(calls).toEqual([]);
    expect(notes).toEqual([]);
  }));

test("a development instance does not touch the links; it says what will dangle", () =>
  withFixture(async (f) => {
    const { calls, run } = recorder();
    const notes = await Effect.runPromise(
      preserveExtensionLinks({ dirs: f.dirs, appRoot: f.app, repoint: false }, f.change, run),
    );
    expect(calls).toEqual([]);
    expect(notes.join("")).toContain("Corvi's antigravity extension link points into");
    expect(notes.join("")).toContain("bun run extension:install:antigravity");
  }));

test("an app running from the change itself refuses: there is nothing left to point at", () =>
  withFixture(async (f) => {
    const { calls, run } = recorder();
    const appInChange = join(f.change, "corvi");
    const exit = await Effect.runPromiseExit(
      preserveExtensionLinks({ dirs: f.dirs, appRoot: appInChange, repoint: true }, f.change, run),
    );
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("switch the app to another checkout first");
    expect(calls).toEqual([]);
  }));

test("a repoint that fails refuses the completion with the reason", () =>
  withFixture(async (f) => {
    const failing = (): Effect.Effect<never, CliError> =>
      Effect.fail(
        new CliError({ message: "bun exploded", tool: "bun", command: "bun", stderr: "", exitCode: 1 }),
      );
    const exit = await Effect.runPromiseExit(
      preserveExtensionLinks({ dirs: f.dirs, appRoot: f.app, repoint: true }, f.change, failing),
    );
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("could not repoint Corvi's antigravity extension");
  }));

test("a process that manages no extensions checks none", async () => {
  expect(await Effect.runPromise(preserveExtensionLinks(undefined, "/anything"))).toEqual([]);
});
