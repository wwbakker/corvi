import { testTempDir } from "@corvi/test-support/temp";
import { expect, test } from "bun:test";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import {
  describeExtensionProblem as describeProblem,
  extensionLinked,
  extensionsLinkedInto as linkedInto,
  inspectGlobalExtension as inspect,
  resolvesWithin,
  type GlobalExtension,
} from "@corvi/agents/node";
import { HARNESSES } from "../src/harnesses/registry.ts";

type Dirs = { readonly opencode: string; readonly antigravity: string };

/** The global extension of the harness `id`, if it has one. */
const globalExtensionOf = (id: string): GlobalExtension | undefined => HARNESSES.get(id)?.globalExtension;
const extensionNamed = (id: string): GlobalExtension => {
  const extension = globalExtensionOf(id);
  if (extension === undefined) throw new Error(`harness ${id} has no global extension`);
  return extension;
};
// As the old by-name calls read: the extension is named by its harness.
const inspectGlobalExtension = (id: string, dirs: Dirs): ReturnType<typeof inspect> =>
  inspect(extensionNamed(id), dirs);
const describeExtensionProblem = (
  id: string,
  inspection: Parameters<typeof describeProblem>[1],
): string | undefined => describeProblem(extensionNamed(id), inspection);
const extensionsLinkedInto = (dirs: Dirs, directory: string): ReturnType<typeof linkedInto> =>
  linkedInto(HARNESSES.globalExtensions, dirs, directory);

const withDirs = async (body: (root: string, dirs: Dirs) => Promise<void>): Promise<void> => {
  const root = await realpath(await testTempDir("global-extensions"));
  const dirs: Dirs = { opencode: join(root, "opencode"), antigravity: join(root, "agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  try {
    await body(root, dirs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

/** A stand-in for agy's plugin folder in a checkout, with the files agy loads. */
const agyPlugin = async (checkout: string, files = ["plugin.json", "hooks.json"]): Promise<string> => {
  const plugin = join(checkout, "integrations", "antigravity", "plugin");
  await mkdir(plugin, { recursive: true });
  for (const file of files) await writeFile(join(plugin, file), "{}");
  return plugin;
};

test("only agy and opencode depend on a global extension", () => {
  expect(globalExtensionOf("antigravity")?.name).toBe("antigravity");
  expect(globalExtensionOf("opencode")?.name).toBe("opencode");
  expect(globalExtensionOf("claude")).toBeUndefined();
  expect(globalExtensionOf("pi")).toBeUndefined();
});

test("a link to a complete plugin is installed", () =>
  withDirs(async (root, dirs) => {
    const plugin = await agyPlugin(join(root, "checkout"));
    await symlink(plugin, join(dirs.antigravity, "corvi"));
    const inspection = await Effect.runPromise(inspectGlobalExtension("antigravity", dirs));
    expect(inspection).toEqual({ _tag: "Installed", path: join(dirs.antigravity, "corvi"), target: plugin });
    expect(describeExtensionProblem("antigravity", inspection)).toBeUndefined();
  }));

test("nothing at the install path is missing, and says how to install it", () =>
  withDirs(async (_root, dirs) => {
    const inspection = await Effect.runPromise(inspectGlobalExtension("opencode", dirs));
    expect(inspection._tag).toBe("Missing");
    expect(extensionLinked(inspection)).toBe(false);
    expect(describeExtensionProblem("opencode", inspection)).toContain("bun run extension:install:opencode");
  }));

test("a link into a removed worktree dangles, and names where it pointed", () =>
  withDirs(async (root, dirs) => {
    const gone = join(root, "removed", "integrations", "antigravity", "plugin");
    await symlink(gone, join(dirs.antigravity, "corvi"));
    const inspection = await Effect.runPromise(inspectGlobalExtension("antigravity", dirs));
    expect(inspection).toEqual({ _tag: "Dangling", path: join(dirs.antigravity, "corvi"), target: gone });
    expect(extensionLinked(inspection)).toBe(true);
    const problem = describeExtensionProblem("antigravity", inspection) ?? "";
    expect(problem).toContain("Antigravity plugin is not installed");
    expect(problem).toContain(gone);
    expect(problem).toContain("bun run extension:install:antigravity");
  }));

test("an agy plugin without its hooks is incomplete", () =>
  withDirs(async (root, dirs) => {
    const plugin = await agyPlugin(join(root, "checkout"), ["plugin.json"]);
    await symlink(plugin, join(dirs.antigravity, "corvi"));
    const inspection = await Effect.runPromise(inspectGlobalExtension("antigravity", dirs));
    expect(inspection).toMatchObject({ _tag: "Incomplete", missing: ["hooks.json"] });
    expect(describeExtensionProblem("antigravity", inspection)).toContain("hooks.json");
  }));

test("a real file is somebody else's install: usable, never linked", () =>
  withDirs(async (_root, dirs) => {
    await writeFile(join(dirs.opencode, "corvi.ts"), "export {}");
    const inspection = await Effect.runPromise(inspectGlobalExtension("opencode", dirs));
    expect(inspection._tag).toBe("Foreign");
    expect(describeExtensionProblem("opencode", inspection)).toBeUndefined();
    expect(extensionLinked(inspection)).toBe(false);
  }));

test("the links into a directory are the ones that would dangle if it were removed", () =>
  withDirs(async (root, dirs) => {
    const change = join(root, "changes", "a");
    const other = join(root, "app");
    await symlink(await agyPlugin(join(change, "corvi")), join(dirs.antigravity, "corvi"));
    const entry = join(other, "opencode-plugin", "index.ts");
    await mkdir(join(entry, ".."), { recursive: true });
    await writeFile(entry, "export {}");
    await symlink(entry, join(dirs.opencode, "corvi.ts"));
    expect(await Effect.runPromise(extensionsLinkedInto(dirs, change))).toEqual(["antigravity"]);
    expect(await Effect.runPromise(extensionsLinkedInto(dirs, other))).toEqual(["opencode"]);
    // A sibling whose name starts the same is not inside.
    expect(await Effect.runPromise(extensionsLinkedInto(dirs, join(root, "changes", "a-")))).toEqual([]);
    expect(await Effect.runPromise(extensionsLinkedInto(dirs, `${change}x`))).toEqual([]);
  }));

test("a link of the wrong kind is incomplete: opencode needs a file, agy a directory", () =>
  withDirs(async (root, dirs) => {
    const folder = join(root, "checkout", "opencode-src");
    await mkdir(folder, { recursive: true });
    await symlink(folder, join(dirs.opencode, "corvi.ts"));
    const opencode = await Effect.runPromise(inspectGlobalExtension("opencode", dirs));
    expect(opencode).toMatchObject({ _tag: "Incomplete", missing: ["an entry file"] });
    const file = join(root, "checkout", "plugin.json");
    await writeFile(file, "{}");
    await symlink(file, join(dirs.antigravity, "corvi"));
    const agy = await Effect.runPromise(inspectGlobalExtension("antigravity", dirs));
    expect(agy).toMatchObject({ _tag: "Incomplete", missing: ["a plugin directory"] });
  }));

test("a link into a directory counts whichever way either is spelled", () =>
  withDirs(async (root, dirs) => {
    const change = join(root, "changes", "a");
    await symlink(await agyPlugin(join(change, "corvi")), join(dirs.antigravity, "corvi"));
    // The same change directory through a symlinked parent, as `~/corvi` or macOS's `/var` would.
    await symlink(join(root, "changes"), join(root, "alias"));
    expect(await Effect.runPromise(extensionsLinkedInto(dirs, join(root, "alias", "a")))).toEqual([
      "antigravity",
    ]);
    expect(await Effect.runPromise(resolvesWithin(join(root, "alias", "a"), join(change, "x", "gone")))).toBe(
      true,
    );
    expect(await Effect.runPromise(resolvesWithin(join(root, "alias", "b"), change))).toBe(false);
  }));
