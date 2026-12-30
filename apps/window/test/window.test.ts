import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { captureErrors } from "@corvi/test-support/console";
import { testTempDir } from "@corvi/test-support/temp";
import { iconFont } from "../src/icons.ts";
import { downloadedWgpu, sandboxOf, WGPU_VERSION } from "../src/wgpu.ts";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const checks = async (flag: "--check" | "--test"): Promise<string> => {
  const child = Bun.spawn(["bun", at("../src/build.ts"), flag], { stdout: "pipe", stderr: "pipe" });
  const [said, failed, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${said}${failed}`);
  return said + failed;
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

test("the window is written for the Blood that Corvi runs", () => {
  expect(readFileSync(at("../../workspace.blood"), "utf8")).toContain(`toolchain: "${BLOOD_VERSION}"`);
});

test("the sandbox puts the copy of wgpu-native where Blood looks for it, and leaves it read-only", () => {
  const command = sandboxOf("/copy").join(" ");
  expect(command).toContain("--ro-bind /copy/include/webgpu /usr/local/include/webgpu");
  expect(command).toContain("--ro-bind /copy/lib/libwgpu_native.so /usr/local/lib/libwgpu_native.so");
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
