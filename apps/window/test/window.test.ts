import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import { iconFont } from "../src/icons.ts";
import { downloadedWgpu, sandboxOf, WGPU_VERSION } from "../src/wgpu.ts";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const build = async (
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly code: number; readonly said: string }> => {
  const child = Bun.spawn([process.execPath, at("../src/build.ts"), ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, said: out + err };
};

const checks = async (...args: readonly string[]): Promise<string> => {
  const { code, said } = await build(args);
  if (code !== 0) throw new Error(said);
  return said;
};

/** What Blood's UI is compiled against on Linux, also for a test that opens no window. */
const LIBRARIES = ["wayland-client", "xcb", "xkbcommon", "freetype2", "harfbuzz", "fontconfig"];
const canBuild =
  process.platform !== "linux" || spawnSync("pkg-config", ["--exists", ...LIBRARIES]).status === 0;

test("the window's types and lints are right", async () => {
  expect(await checks("--check")).toContain("ok: check");
}, 240_000);

test.skipIf(!canBuild)(
  "the window's own tests pass: it draws every screen and clicks through them",
  async () => {
    const said = await checks("--test");
    expect(said).toMatch(/\bfailed=0\b/);
    expect(said).not.toContain("is skipped");
  },
  // They compute for minutes, and GitHub's macOS runner has few cores: it took 144 to 256 seconds there.
  480_000,
);

test.skipIf(!canBuild)(
  "tests are run by name with what they need: a server, and the folder that the font is found from",
  async () => {
    const said = await checks("--test", "a real server says what there is", "the symbols that agents print");
    expect(said).toMatch(/\bpicked=2 executed=2 passed=2 failed=0\b/);
  },
  240_000,
);

test.skipIf(!canBuild)(
  "a name that no test has is refused, also beside one that a test has",
  async () => {
    const { code, said } = await build(["--test", "a real server says what there is", "no test has this"]);
    expect(code).toBe(1);
    expect(said).toContain("refused no test has this");
    expect(said).not.toContain("passed=1");
  },
  240_000,
);

/** What `build.ts` asks of a Blood that does only `accepted`, and refuses what comes after. */
const askedOfBlood = async (
  accepted: readonly string[],
  args: readonly string[],
): Promise<{ readonly code: number; readonly said: string; readonly asked: readonly string[] }> => {
  const home = await testTempDir("stand-in");
  try {
    const verbs = join(home, "verbs");
    const program = (path: string, script: string): void => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    };
    program("bin/clang", "exit 0");
    program(
      `.blood/toolchains/v${BLOOD_VERSION}/blood`,
      `echo "$1" >> '${verbs}'
case "$1" in ${accepted.join("|")}) exit 0 ;; esac
echo "$1 is refused"
exit 1`,
    );
    const { code, said } = await build(args, { HOME: home, PATH: join(home, "bin") });
    return { code, said, asked: readFileSync(verbs, "utf8").trimEnd().split("\n") };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

test("code that Blood refuses is said before any test is started", async () => {
  for (const names of [[], ["a name"]])
    expect(await askedOfBlood(["pkg"], ["--test", ...names])).toEqual({
      code: 1,
      said: expect.stringContaining("check is refused"),
      asked: ["pkg", "check"],
    });
});

test("`bun run test:window` lints before all tests, and not before those with a name", async () => {
  const accepted = ["pkg", "check"];
  expect((await askedOfBlood(accepted, ["--verify"])).asked).toEqual(["pkg", "check", "lint"]);
  expect((await askedOfBlood(accepted, ["--verify", "a name"])).asked).toEqual(["pkg", "check", "test"]);
});

test("the window is written for the Blood that Corvi runs", () => {
  expect(readFileSync(at("../../workspace.blood"), "utf8")).toContain(`toolchain: "${BLOOD_VERSION}"`);
});

test("the sandbox puts the copy of wgpu-native where Blood looks for it, and leaves it read-only", () => {
  const command = sandboxOf("/copy").join(" ");
  expect(command).toContain("--ro-bind /copy/include/webgpu /usr/local/include/webgpu");
  expect(command).toContain("--ro-bind /copy/lib/libwgpu_native.so /usr/local/lib/libwgpu_native.so");
  // Without it the compiler goes on when the build is killed outright.
  expect(command).toContain(" --die-with-parent ");
  expect(command).toEndWith(" --");
});

test("the Clang for a library beside the program adds to a link alone, and answers Blood's questions as Clang does", async () => {
  const folder = await testTempDir("clang");
  try {
    writeFileSync(join(folder, "clang"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
    const asked = (...args: readonly string[]): string =>
      spawnSync(at("../src/beside-clang"), [...args], {
        encoding: "utf8",
        env: { PATH: `${folder}:${process.env.PATH}` },
      }).stdout.trimEnd();
    expect(asked("@objects.rsp", "-o", "window")).toBe("-Wl,-rpath,$ORIGIN @objects.rsp -o window");
    for (const other of [
      "--version",
      "-v --target=x",
      "-### -v -o /dev/null",
      "-E -MD a.c",
      "-c -O3 a.c -o a.o",
    ])
      expect(asked(...other.split(" "))).toBe(other);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a wgpu-native that is not the pinned file is refused and not kept, and one that is there is used", async () => {
  const cache = await testTempDir("wgpu");
  using _said = captureErrors();
  try {
    const other = async (): Promise<Response> => new Response("not wgpu-native");
    await expect(downloadedWgpu(cache, other)).rejects.toThrow(
      "is not the file it should be: its SHA-256 is ",
    );
    expect(existsSync(join(cache, WGPU_VERSION))).toBe(false);

    mkdirSync(join(cache, WGPU_VERSION, "lib"), { recursive: true });
    writeFileSync(join(cache, WGPU_VERSION, "lib", "libwgpu_native.so"), "");
    expect(await downloadedWgpu(cache, other)).toBe(join(cache, WGPU_VERSION));
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});

test("a font of icons that is not the pinned one is not kept, and the window is built without", async () => {
  const cache = await testTempDir("icons");
  using errors = captureErrors();
  try {
    expect(await iconFont(cache, async () => new Response("no font"))).toBeUndefined();
    expect(await iconFont(cache, () => Promise.reject(new Error("no network")))).toBeUndefined();
    expect(errors.lines[0]).toContain("not fe471e53");
    expect(errors.lines[1]).toContain("no network");
    expect(existsSync(join(cache, "v3.5.1"))).toBe(false);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});
