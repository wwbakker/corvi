import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { browserAvailable } from "@corvi/test-support/browser";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * The command that retakes the manual's pictures, run for real: nothing else uses the content it
 * makes over the API, so a change that broke it would be found by the next person to need it.
 */

const REPO = join(import.meta.dir, "..", "..", "..");
const usable = await browserAvailable();

const shotManual = async (args: readonly string[]): Promise<{ code: number; output: string }> => {
  const child = Bun.spawn(["bun", "scripts/screens/shot-manual.ts", ...args], {
    cwd: REPO,
    env: withoutPaneVariables(process.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, output: `${out}\n${err}` };
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await child.exited;
    }
  }
};

/** A PNG's size, from its header. */
const sizeOf = async (path: string): Promise<{ width: number; height: number }> => {
  const header = new DataView(await Bun.file(path).slice(0, 24).arrayBuffer());
  return { width: header.getUint32(16), height: header.getUint32(20) };
};

test.skipIf(!usable)(
  "shot:manual takes the manual's four pictures and leaves no sandbox behind",
  async () => {
    const out = await testTempDir("shot-manual");
    try {
      const { code, output } = await shotManual(["--out", out]);
      if (code !== 0) throw new Error(`bun run shot:manual failed (${code}):\n${output}`);
      const pictures = ["change.png", "home.png", "terminal.png", "themes.png"];
      expect((await readdir(out)).sort()).toEqual(pictures);
      for (const picture of pictures)
        expect(await sizeOf(join(out, picture))).toEqual({ width: 1280, height: 900 });
      const root = /root: +(\S+)/.exec(output)?.[1];
      expect(root).toBeDefined();
      expect(existsSync(root!)).toBe(false);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  },
  180_000,
);

test("shot:manual refuses a command line it does not know", async () => {
  for (const args of [["--out"], ["docs/images"]]) {
    const { code, output } = await shotManual(args);
    expect(code).toBe(2);
    expect(output).toContain("usage: bun run shot:manual");
  }
});
