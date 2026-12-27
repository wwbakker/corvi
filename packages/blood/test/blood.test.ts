import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { testTempDir } from "@corvi/test-support/temp";

const MAIN = fileURLToPath(new URL("../src/node/main.ts", import.meta.url));

test("a download that is not the pinned file is refused and not kept", async () => {
  const home = await testTempDir("blood");
  try {
    // As for a user without Blood, and off the network.
    const preload = join(home, "no-network.ts");
    writeFileSync(preload, 'globalThis.fetch = (async () => new Response("not Blood")) as never;\n');
    const child = Bun.spawn([process.execPath, "--preload", preload, MAIN, "--version"], {
      env: { HOME: home, PATH: process.env.PATH },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [said, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(code).toBe(1);
    expect(said).toContain("is not the file it should be: its SHA-256 is ");
    expect(existsSync(join(home, ".cache"))).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
