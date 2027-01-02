import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { placeParts } from "@corvi/window/node/parts";
import { LAUNCHER } from "../src/windows.ts";

const onWindows = test.skipIf(process.platform !== "win32");

/** Says how it was called; `wait` keeps it running until its input ends. */
const PROGRAM = `#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
  for (int i = 1; i < argc; i++) printf("%s|", argv[i]);
  fflush(stdout);
  if (argc > 1 && strcmp(argv[1], "wait") == 0) getchar();
  return argc > 1 && strcmp(argv[1], "fail") == 0 ? 7 : 0;
}
`;

let root = "";
let program = "";
beforeAll(async () => {
  if (process.platform !== "win32") return;
  root = await testTempDir("windows");
  await writeFile(join(root, "say.c"), PROGRAM);
  program = join(root, "say.exe");
  const built = spawnSync("clang", [join(root, "say.c"), "-o", program], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(built.stderr);
});
afterAll(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
});

test("the launcher has no path in it, and ends its lines as cmd wants", () => {
  expect(LAUNCHER).not.toMatch(/[A-Z]:\\/);
  expect(
    LAUNCHER.split("\n")
      .slice(0, -1)
      .every((line) => line.endsWith("\r")),
  ).toBe(true);
});

onWindows("`corvi start` opens the window with the options after it, all else goes to corvi", async () => {
  // A name that no code page of a console has.
  const home = join(root, "José 日本");
  await mkdir(join(home, "app"), { recursive: true });
  await mkdir(join(home, "bin"));
  for (const name of ["corvi", "corvi-window"]) await copyFile(program, join(home, "app", `${name}.exe`));
  const launcher = join(home, "bin", "corvi.cmd");
  await writeFile(launcher, LAUNCHER);
  const ran = (...args: readonly string[]): { readonly stdout: string; readonly status: number | null } =>
    spawnSync(`"${launcher}" ${args.join(" ")}`, { encoding: "utf8", shell: true });
  expect(ran("start").stdout).toBe("");
  expect(ran("start", "--screen", '"two words"').stdout).toBe("--screen|two words|");
  expect(ran("change", "start").stdout).toBe("change|start|");
  expect(ran("fail").status).toBe(7);
  expect(ran("start", "fail").stdout).toBe("fail|");
});

onWindows("an install replaces a program that runs", async () => {
  const folder = join(root, "installed", "app");
  await placeParts([program], folder);
  const running = spawn(join(folder, "say.exe"), ["wait"], { stdio: ["pipe", "pipe", "inherit"] });
  await once(running.stdout, "data");
  try {
    await placeParts([program], folder);
    expect(existsSync(join(folder, "say.exe"))).toBe(true);
    expect(running.exitCode).toBeNull();
  } finally {
    running.stdin.end();
    await once(running, "exit");
  }
  // What it ran from goes when nothing does any more.
  await placeParts([program], folder);
  expect(await readdir(join(root, "installed"))).toEqual(["app"]);
});
