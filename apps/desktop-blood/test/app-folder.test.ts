import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { placeParts } from "../src/parts.ts";

const folders: string[] = [];
const folder = async (): Promise<string> => {
  const made = await testTempDir("app-folder");
  folders.push(made);
  return made;
};
afterEach(async () => {
  for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
});

const part = async (root: string, name: string, text: string): Promise<string> => {
  const path = join(root, "built", name);
  await mkdir(join(root, "built"), { recursive: true });
  await writeFile(path, text);
  await chmod(path, 0o755);
  return path;
};

test("the folder has the programs, what the harnesses load, and where the checkout is", async () => {
  const root = await folder();
  const app = join(root, "share", "app");
  await placeParts([await part(root, "corvi", "one"), await part(root, "corvi-window", "two")], app);
  expect((await readdir(app)).sort()).toEqual(["checkout", "corvi", "corvi-window", "integrations"]);
  expect((await stat(join(app, "corvi"))).mode & 0o111).not.toBe(0);
  const checkout = (await readFile(join(app, "checkout"), "utf8")).trim();
  expect(existsSync(join(checkout, "apps/desktop-blood/src/parts.ts"))).toBe(true);
  for (const path of [
    "claude/.claude-plugin/plugin.json",
    "claude/bin/hook",
    "pi/src/index.ts",
    "opencode/src/index.ts",
    "antigravity/plugin/plugin.json",
  ])
    expect(existsSync(join(app, "integrations", path))).toBe(true);
  expect(existsSync(join(app, "integrations/claude/test"))).toBe(false);
  // Nothing of the work is left beside it.
  expect(await readdir(join(root, "share"))).toEqual(["app"]);
});

test("a newer Corvi takes the place of the one that is there, of whatever kind that is", async () => {
  const root = await folder();
  const app = join(root, "app");
  // As the app in Electron left it.
  await mkdir(join(app, "integrations", "old"), { recursive: true });
  for (const name of ["main.cjs", "package.json", "integrations/old/gone"])
    await writeFile(join(app, name), "old");
  await placeParts([await part(root, "corvi", "one")], app);
  const before = await stat(join(app, "corvi"));
  await placeParts([await part(root, "corvi", "two")], app);
  expect((await readdir(app)).sort()).toEqual(["checkout", "corvi", "integrations"]);
  expect(existsSync(join(app, "integrations/old/gone"))).toBe(false);
  expect(await readFile(join(app, "corvi"), "utf8")).toBe("two");
  // Another file, so that a Corvi that runs keeps the one it started with.
  expect((await stat(join(app, "corvi"))).ino).not.toBe(before.ino);
});

test("a build that is not complete leaves the folder as it was", async () => {
  const root = await folder();
  const app = join(root, "app");
  await placeParts([await part(root, "corvi", "one")], app);
  await expect(placeParts([join(root, "nowhere")], app)).rejects.toThrow();
  expect(await readFile(join(app, "corvi"), "utf8")).toBe("one");
  expect((await readdir(root)).sort()).toEqual(["app", "built"]);
});
