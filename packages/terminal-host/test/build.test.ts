import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { hostProgram } from "../src/node/host-identity.ts";
import { testTempDir } from "@corvi/test-support/temp";

const SCRIPT = fileURLToPath(new URL("../src/node/build.ts", import.meta.url));

/** Run the build as a user without Blood, whose `clang` ends with `clang`, or who has none. A download gets
 * a file that is not Blood: nothing here reaches the network. `kept` is whether it left anything in its cache. */
const build = async (
  args: readonly string[],
  clang?: number,
): Promise<{ readonly code: number; readonly said: string; readonly kept: boolean }> => {
  const home = await testTempDir("host-build");
  const bin = join(home, "bin");
  mkdirSync(bin);
  if (clang !== undefined) {
    writeFileSync(join(bin, "clang"), `#!/bin/sh\nexit ${clang}\n`);
    chmodSync(join(bin, "clang"), 0o755);
  }
  const preload = join(home, "no-network.ts");
  writeFileSync(preload, 'globalThis.fetch = (async () => new Response("not Blood")) as never;\n');
  const child = Bun.spawn([process.execPath, "--preload", preload, SCRIPT, ...args], {
    env: { HOME: home, PATH: bin },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const kept = existsSync(join(home, ".cache"));
  await rm(home, { recursive: true, force: true });
  return { code, said: out + err, kept };
};

test("a host that is built is left as it is, and nothing is needed for it", async () => {
  const before = statSync(hostProgram()).mtimeMs;
  const { code, said } = await build([]);
  expect({ code, said }).toEqual({ code: 0, said: "" });
  expect(statSync(hostProgram()).mtimeMs).toBe(before);
});

test("without Clang, or with one that only says to install it, the build says what is missing", async () => {
  for (const clang of [undefined, 1]) {
    const { code, said, kept } = await build(["--test"], clang);
    expect(code).toBe(1);
    expect(said).toMatch(/^the terminal host cannot be built: Clang .*missing: /);
    expect(kept).toBe(false);
  }
});

test("a compiler that is not the pinned file is refused and not kept", async () => {
  const { code, said, kept } = await build(["--test"], 0);
  expect(code).toBe(1);
  expect(said).toContain("is not the file it should be: its SHA-256 is ");
  expect(kept).toBe(false);
});
