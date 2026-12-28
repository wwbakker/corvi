import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { testTempDir } from "@corvi/test-support/temp";
import { runningCorvi } from "../src/server.ts";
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

// CI's job `test` does not have those libraries: its job `window` does, and runs the same command.
test.skipIf(!canBuild)(
  "the window's own tests pass: it draws every screen and clicks through them",
  async () => {
    const said = await checks("--test");
    expect(said).toMatch(/\bfailed=0\b/);
    expect(said).not.toContain("is skipped");
  },
  240_000,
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

test("a wgpu-native that is not the pinned file is refused and not kept, and one that is there is used", async () => {
  const cache = await testTempDir("wgpu");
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

test("a Corvi that runs is found by what it wrote about itself, the newest first", async () => {
  const state = await testTempDir("state");
  const servers = [1, 2].map(() =>
    Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }),
  );
  const urls = servers.map(({ port }) => `http://127.0.0.1:${port}`);
  const write = (name: string, url: string | undefined, startedAt: string, pid = process.pid): void =>
    writeFileSync(join(state, `corvi-app-${name}.json`), JSON.stringify({ url, port: 1, pid, startedAt }));
  try {
    expect(await runningCorvi(join(state, "none"))).toBeUndefined();
    write("1", urls[0], "2026-01-01T00:00:00Z");
    write("2", urls[1], "2026-01-02T00:00:00Z");
    // Newer, but one that answers nothing, one whose process is gone, and one that is no record.
    write("3", "http://127.0.0.1:1", "2026-01-03T00:00:00Z");
    write("4", urls[0], "2026-01-04T00:00:00Z", 2 ** 30);
    writeFileSync(join(state, "corvi-app-5.json"), "{");
    expect(await runningCorvi(state)).toBe(urls[1]!);
  } finally {
    await Promise.all(servers.map((server) => server.stop(true)));
    await rm(state, { recursive: true, force: true });
  }
});
