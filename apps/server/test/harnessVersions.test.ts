/** The versions of the harness programs an image is to have (`src/harnesses/server/versions.ts`),
 * asked of stand-ins. */
import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { harnessRegistry } from "@corvi/agents/harnesses";
import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { harnessVersions, programVersion, versionIn } from "../src/harnesses/server/versions.ts";
import { runEffect } from "./helpers.ts";

test("a version is read out of what each program prints, and nothing else is one", () => {
  expect(versionIn("2.1.354 (Claude Code)\n")).toBe("2.1.354");
  expect(versionIn("1.10.0\n")).toBe("1.10.0");
  expect(versionIn("opencode v2.6.6\n")).toBe("2.6.6");
  expect(versionIn("tool 3.0.0-rc.1\n")).toBe("3.0.0-rc.1");
  expect(versionIn("Version 3.0.0-rc.1.\n")).toBe("3.0.0-rc.1");
  expect(versionIn("Version 3.0.0.\n")).toBe("3.0.0");
  expect(versionIn("")).toBeUndefined();
  expect(versionIn("listening on 127.0.0.1")).toBeUndefined();
  // It is written into a Containerfile: what a shell would read is never part of it.
  expect(versionIn('1.2.3"; rm -rf /')).toBe("1.2.3");
});

test("each harness turned on and installed has its program's version, any other an empty one", async () => {
  using errors = captureErrors();
  const root = await testTempDir("harness-versions");
  const bin = join(root, "bin");
  await mkdir(bin);
  const [works, off, fails, missing] = HARNESSES.all;
  if (works === undefined || off === undefined || fails === undefined || missing === undefined)
    throw new Error("four harnesses expected");
  const install = (program: string, script: string): Promise<void> =>
    writeFile(join(bin, program), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  try {
    await install(works.program, `[ "$1" = --version ] && echo "${works.program} v1.2.3"`);
    await install(off.program, "echo 4.5.6");
    await install(fails.program, "echo 7.8.9; exit 1");
    const inputs = {
      harnesses: harnessRegistry([works, off, fails, missing]),
      path: bin,
      disabled: [off.id],
    };
    expect(await runEffect(harnessVersions(inputs))).toEqual({
      [works.id]: "1.2.3",
      [off.id]: "",
      [fails.id]: "",
      [missing.id]: "",
    });
    expect(errors.lines).toEqual([
      expect.stringContaining(`no version from ${join(bin, fails.program)} --version`),
    ]);

    // One turned off is not even run.
    const asked: string[] = [];
    await runEffect(
      harnessVersions(inputs, (path) => {
        asked.push(path);
        return Effect.succeed("1.0.0");
      }),
    );
    expect(asked.toSorted()).toEqual([join(bin, works.program), join(bin, fails.program)].toSorted());

    // One that does not end is given up on, and ended.
    await install("hangs", "exec sleep 60");
    const started = Date.now();
    expect(await runEffect(programVersion(join(bin, "hangs"), 200))).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(errors.lines.slice(1)).toEqual([
      expect.stringContaining(`no version from ${join(bin, "hangs")} --version`),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
