import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BLOOD_VERSION } from "@corvi/blood/node/blood";
import { ensureHost, type HostClient } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";
import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import { withHost } from "../src/host.ts";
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

test("the mockup's types and lints are right", async () => {
  expect(await checks("--check")).toContain("ok: check");
}, 240_000);

// CI's runners do not have those libraries.
test.skipIf(!canBuild)(
  "the mockup's own tests pass: it draws every screen and clicks through them",
  async () => {
    const said = await checks("--test");
    expect(said).toMatch(/\bfailed=0\b/);
    expect(said).not.toContain("is skipped");
  },
  240_000,
);

test("the mockup is written for the Blood that Corvi runs", () => {
  expect(readFileSync(at("../app/package.blood"), "utf8")).toContain(`toolchain: "${BLOOD_VERSION}"`);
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

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A second connection to the window's host, as the window has, with a program running in it. */
const started = async (
  socket: string,
): Promise<{ readonly client: HostClient; readonly pid: number; readonly host: number }> => {
  const { client } = await ensureHost({ socket, checkout: process.cwd(), buildId: hostBuildId() });
  await client.open("a", { cwd: "/", command: ["sleep", "1000"], cols: 80, rows: 24 });
  const pid = (await client.list())[0]!.pid;
  return { client, pid, host: (await client.info()).pid };
};

test("the window's host ends with the window, and leaves no process and no folder", async () => {
  const left = await withHost(async (socket) => {
    const { client, pid, host } = await started(socket);
    expect([isAlive(pid), isAlive(host), existsSync(dirname(socket))]).toEqual([true, true, true]);
    client.close();
    return { pid, host, folder: dirname(socket) };
  });
  expect([isAlive(left.host), existsSync(left.folder)]).toEqual([false, false]);
  // The host tells its programs to end, and is gone itself before the last one is.
  await waitFor("the program to end", async () => !isAlive(left.pid));
});

test("a window's host that ended by itself is no failure, and its folder goes too", async () => {
  const folder = await withHost(async (socket) => {
    const { client, host } = await started(socket);
    await client.shutdown();
    await waitFor("the host to end", async () => !isAlive(host));
    client.close();
    return dirname(socket);
  });
  expect(existsSync(folder)).toBe(false);
});
