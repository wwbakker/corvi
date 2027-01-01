import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BLOOD_VERSION,
  bloodRefusal,
  INSTALL_CACHE,
  installSettings,
  runBlood,
} from "@corvi/blood/node/blood";
import { testTempDir } from "@corvi/test-support/temp";
import { until } from "@corvi/test-support/wait";

const MAIN = fileURLToPath(new URL("../src/node/main.ts", import.meta.url));

/** Run Blood as a user who has a compiler at each path in `has`, which says that path, and nothing else of Blood.
 * A download gets a file that is not Blood, so nothing here reaches the network. */
const blood = async (
  has: readonly string[],
  program: readonly string[] = [MAIN, "test", "-k", "x"],
): Promise<{
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly cached: boolean;
}> => {
  const home = await testTempDir("blood");
  try {
    for (const path of has) {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), `#!/bin/sh\necho "${path} $BLOOD_TOOLCHAIN $*"\n`);
      chmodSync(join(home, path), 0o755);
    }
    const preload = join(home, "no-network.ts");
    writeFileSync(preload, 'globalThis.fetch = (async () => new Response("not Blood")) as never;\n');
    const child = Bun.spawn([process.execPath, "--preload", preload, ...program], {
      env: { HOME: home, PATH: process.env.PATH },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, out, err, cached: existsSync(join(home, ".cache")) };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

const INSTALLED = `.blood/toolchains/v${BLOOD_VERSION}/blood`;
const DOWNLOADED = `.cache/corvi/blood/${BLOOD_VERSION}/blood`;

test("an installed Blood of the version is used, then one that was downloaded, and each is told the version", async () => {
  const says = (path: string): object => ({ code: 0, out: `${path} ${BLOOD_VERSION} test -k x\n`, err: "" });
  expect(await blood([INSTALLED, DOWNLOADED])).toMatchObject(says(INSTALLED));
  expect(await blood([DOWNLOADED])).toMatchObject(says(DOWNLOADED));
});

test("a build that needs a sandbox runs the compiler inside it", async () => {
  const module = JSON.stringify(new URL("../src/node/blood.ts", import.meta.url).href);
  const script = `const { runBlood } = await import(${module});
    await runBlood(["build"], { cwd: "/", inside: ["sh", "-c", 'echo "inside: $*"; exec "$@"', "sh"] });`;
  const { out } = await blood([INSTALLED], ["-e", script]);
  expect(out).toMatch(/^inside: .*\/blood build\n/);
  expect(out).toEndWith(`${INSTALLED} ${BLOOD_VERSION} build\n`);
});

test("the time zone is kept from Blood, which links the same program again for another one", async () => {
  const module = JSON.stringify(new URL("../src/node/blood.ts", import.meta.url).href);
  const script = `process.env.TZ = "Asia/Tokyo";
    const { runBlood } = await import(${module});
    const inside = ["sh", "-c", 'echo "zone: \${TZ-none}"', "sh"];
    await runBlood(["build"], { cwd: "/", inside });
    await runBlood(["build"], { cwd: "/", inside, env: { ...process.env, TZ: "Europe/Paris" } });`;
  expect(await blood([INSTALLED], ["-e", script])).toMatchObject({
    code: 0,
    out: "zone: none\nzone: none\n",
  });
});

test("a quiet run says only that Blood has its caches off", async () => {
  const module = JSON.stringify(new URL("../src/node/blood.ts", import.meta.url).href);
  const off = "blood: cannot verify Clang; compiler caches disabled";
  const script = `const { runBlood } = await import(${module});
    const say = (text) => ["sh", "-c", 'echo "$1" >&2; echo "$1" >&2; exec "$2"', "sh", text];
    await runBlood(["build"], { cwd: "/", quiet: true, inside: say("warning: another thing") });
    await runBlood(["build"], { cwd: "/", quiet: true, inside: say(${JSON.stringify(off)}) });`;
  expect(await blood([INSTALLED], ["-e", script])).toMatchObject({ code: 0, out: "", err: `${off}\n` });
});

test("what is asked to stop while it runs Blood stops Blood too, also inside another program", async () => {
  const module = JSON.stringify(new URL("../src/node/blood.ts", import.meta.url).href);
  // The outer one ends on a signal and leaves the inner one, which says its process and then takes a minute.
  const inside = JSON.stringify(["sh", "-c", "sh -c 'echo $$; exec sleep 60'; true", "sh"]);
  const script = `const { runBlood } = await import(${module});
    await runBlood(["build"], { cwd: "/", inside: ${inside} }).catch((failure) => {
      console.error(failure.message);
      process.exit(1);
    });`;
  const home = await testTempDir("blood");
  const isThere = (pid: number): boolean => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  try {
    mkdirSync(dirname(join(home, INSTALLED)), { recursive: true });
    writeFileSync(join(home, INSTALLED), "");
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const child = Bun.spawn([process.execPath, "-e", script], {
        env: { HOME: home, PATH: process.env.PATH },
        stdout: "pipe",
        stderr: "pipe",
      });
      const { value } = await child.stdout.getReader().read();
      const inner = Number(new TextDecoder().decode(value));
      expect(inner).toBeGreaterThan(0);
      child.kill(signal);
      const [code, said] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect([signal, code, said]).toEqual([signal, 1, expect.stringContaining(`failed (${signal})`)]);
      try {
        await until(async () => isThere(inner), false);
      } finally {
        if (isThere(inner)) process.kill(inner);
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 45_000);

test("a download that is not the pinned file is refused and not kept", async () => {
  // An installed Blood of another version is not used.
  const { code, err, cached } = await blood([".blood/toolchains/v0.0.1/blood"]);
  expect(code).toBe(1);
  expect(err).toContain("is not the file it should be: its SHA-256 is ");
  expect(cached).toBe(false);
});

test("an install has a cache of its own with a limit, and leaves one that the user chose as it is", () => {
  expect(installSettings({})).toEqual({ BLOOD_CACHE_DIR: INSTALL_CACHE, BLOOD_CACHE_MAX_GB: "4" });
  expect(installSettings({ BLOOD_CACHE_DIR: "/elsewhere" })).toEqual({});
  expect(installSettings({ BLOOD_CACHE_MAX_GB: "off" })).toEqual({
    BLOOD_CACHE_DIR: INSTALL_CACHE,
    BLOOD_CACHE_MAX_GB: "off",
  });
});

test("the settings of an install end with its build, also one that fails", async () => {
  const script = `const { withInstallSettings } = await import(${JSON.stringify(new URL("../src/node/blood.ts", import.meta.url).href)});
    const now = () => [process.env.BLOOD_CACHE_DIR?.replace(process.env.HOME, "~"), process.env.BLOOD_CACHE_MAX_GB].join(" ");
    console.log(await withInstallSettings(async () => now()), "then", now());
    process.env.BLOOD_CACHE_MAX_GB = "7";
    await withInstallSettings(async () => { throw new Error(now()); }).catch(({ message }) => console.log(message, "then", now()));`;
  expect(await blood([], ["-e", script])).toMatchObject({
    code: 0,
    out: "~/.cache/corvi/install 4 then  \n~/.cache/corvi/install 7 then  7\n",
    err: "",
  });
});

// Blood does not document this. One that no longer heeds it would make updates slow again, and nothing else would say so.
test("the pinned Blood keeps what it builds in the cache of an install", async () => {
  const folder = await testTempDir("blood");
  const [cache, source] = [join(folder, "cache"), join(folder, "tiny")];
  try {
    mkdirSync(join(source, "src"), { recursive: true });
    writeFileSync(join(source, "package.blood"), 'Package { name: "tiny" }\n');
    writeFileSync(join(source, "src", "main.blood"), "namespace tiny\n\npub fn main() -> u8 { 0 }\n");
    await runBlood(["build", "tiny.main", "-o", join(folder, "program")], {
      cwd: source,
      quiet: true,
      env: { ...process.env, ...installSettings({}), BLOOD_CACHE_DIR: cache },
    });
    expect(readdirSync(cache)).toEqual(expect.arrayContaining(["objs", "v1"]));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60_000);

test("the computers Corvi supports can have Blood", () => {
  expect(bloodRefusal()).toBeUndefined();
});
