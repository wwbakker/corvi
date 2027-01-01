import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { desktopEntry, launcher, waitingIcon } from "../src/linux.ts";

test("the icon for what waits is the usual one with a dot over it", () => {
  const own = readFileSync(new URL("../../../assets/icon.svg", import.meta.url), "utf8");
  const waiting = waitingIcon(own);
  expect(waiting.match(/<circle /g)).toHaveLength(1);
  expect(waiting.trimEnd()).toEndWith("/></svg>");
  expect(waiting.replace(/<circle [^>]*>/, "").trimEnd()).toBe(own.trimEnd());
});

test("the desktop's launcher starts Corvi, and has an action for another window", () => {
  const [entry, action] = desktopEntry("/home/me/.local/bin/corvi").split("\n\n");
  expect(entry).toContain('\nExec="/home/me/.local/bin/corvi" start\n');
  expect(entry).toContain("\nActions=new-window;");
  expect(action?.trimEnd().split("\n")).toEqual([
    "[Desktop Action new-window]",
    "Name=New window",
    'Exec="/home/me/.local/bin/corvi" start --another',
  ]);
});

test("`corvi start` opens the window with the options after it, and every other command goes to corvi", async () => {
  const root = await testTempDir("launcher");
  const app = join(root, "it's here");
  try {
    await mkdir(app);
    for (const name of ["corvi", "corvi-window"])
      await writeFile(join(app, name), `#!/bin/sh\nprintf '%s|' ${name} "$@"\n`, { mode: 0o755 });
    const script = join(app, "launcher");
    await writeFile(script, launcher(app), { mode: 0o755 });
    const said = (...args: readonly string[]): string =>
      spawnSync(script, [...args], { encoding: "utf8" }).stdout;
    expect(said("start")).toBe("corvi-window|");
    expect(said("start", "--help")).toBe("corvi-window|--help|");
    expect(said("start", "--screen", "two words")).toBe("corvi-window|--screen|two words|");
    expect(said("change", "start")).toBe("corvi|change|start|");
    expect(said()).toBe("corvi|");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
