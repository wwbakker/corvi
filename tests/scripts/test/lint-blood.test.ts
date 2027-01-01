/** `bun run lint` fails on all that Blood finds, and says it. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { testTempDir } from "@corvi/test-support/temp";

const ROOT = join(import.meta.dir, "../../..");
const ADVICE = "a.blood:1:1: advice lint[unused_needs] (a.b): `needs { c }` is never used";
const WARNING = "a.blood:9:1: warning lint[unused_local] (a.z): local binding `x` is never read";

/** The lint with a stand-in for Blood, which does `script` when it is asked to lint. */
const lint = async (
  script: string,
): Promise<{ readonly code: number; readonly said: string; readonly linted: readonly string[] }> => {
  const home = await testTempDir("lint-blood");
  try {
    const [program, folders] = [
      join(home, `.blood/toolchains/v${BLOOD_VERSION}/blood`),
      join(home, "folders"),
    ];
    mkdirSync(dirname(program), { recursive: true });
    writeFileSync(program, `#!/bin/sh\n[ "$1" = lint ] || exit 0\npwd >> '${folders}'\n${script}\n`, {
      mode: 0o755,
    });
    const child = Bun.spawn([process.execPath, join(ROOT, "scripts/lint-blood.ts")], {
      env: { HOME: home, PATH: process.env.PATH },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, said: out + err, linted: readFileSync(folders, "utf8").trimEnd().split("\n") };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

const ALL = [join(ROOT, "apps"), join(ROOT, "packages/terminal-host/host")];

test("Blood code without findings passes, and says nothing", async () => {
  expect(await lint("echo 'ok: 0 lint findings'")).toEqual({ code: 0, said: "", linted: ALL });
});

test("advice fails the lint, which Blood itself lets pass", async () => {
  expect(await lint(`echo '${ADVICE}' >&2`)).toEqual({
    code: 1,
    said: expect.stringContaining(ADVICE),
    linted: ALL,
  });
});

test("a warning fails the lint and is said, and the other code is linted too", async () => {
  expect(await lint(`echo '${WARNING}' >&2; exit 1`)).toEqual({
    code: 1,
    said: expect.stringContaining(WARNING),
    linted: ALL,
  });
});
