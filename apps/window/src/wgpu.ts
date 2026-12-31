/**
 * wgpu-native, the library Blood's UI draws with on Linux: the installed one, or a copy of its own release
 * that is given to the build without installing it.
 *
 * Blood lets a package it fetched read headers only from its own folder and from the system's. A copy
 * therefore has to be at `/usr/local` while the compiler runs, which a bubblewrap sandbox does for that
 * command alone.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";

/** Blood is written for version 29 of its C interface. */
export const WGPU_VERSION = "29.0.1.1";

/** The digests GitHub shows for that release, by processor. */
const RELEASES: Readonly<Record<string, { readonly target: string; readonly sha256: string }>> = {
  x64: {
    target: "linux-x86_64",
    sha256: "95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a",
  },
  arm64: {
    target: "linux-aarch64",
    sha256: "015fcdf1dbae82e614a783cc38017e5399ae0927a889fe9b69c9b664bc61b47a",
  },
};

const INSTALL = `install wgpu-native ${WGPU_VERSION} (on Arch Linux the AUR has \`wgpu-native\`)`;

/** How to build a program that draws with it. */
export type Wgpu = {
  /** The command the compiler runs inside, if any. */
  readonly inside: readonly string[];
  /** What the compiler's environment has besides. */
  readonly env: Readonly<Record<string, string>>;
  /** The library, which has to be beside the program; none when it is installed. */
  readonly library?: string;
};

/** The sandbox that has the copy in `directory` at `/usr/local`, and is the computer itself otherwise. What
 * else is installed in those two folders is out of sight in it: Blood's UI needs only the system's own. */
export const sandboxOf = (directory: string): readonly string[] => [
  "bwrap",
  // A build that is killed outright cannot end what runs in it.
  "--die-with-parent",
  ...["--dev-bind", "/", "/"],
  ...["--tmpfs", "/usr/local/include"],
  ...["--ro-bind", join(directory, "include", "webgpu"), "/usr/local/include/webgpu"],
  ...["--tmpfs", "/usr/local/lib"],
  ...["--ro-bind", join(directory, "lib", "libwgpu_native.so"), "/usr/local/lib/libwgpu_native.so"],
  "--",
];

const runs = (program: string, ...args: readonly string[]): boolean =>
  spawnSync(program, args, { stdio: "ignore" }).status === 0;

/** The copy in the folder `cache`, downloaded when it is not there yet. */
export const downloadedWgpu = async (
  cache: string,
  get: (url: string) => Promise<Response> = fetch,
): Promise<string> => {
  const directory = join(cache, WGPU_VERSION);
  if (existsSync(join(directory, "lib", "libwgpu_native.so"))) return directory;
  const release = RELEASES[process.arch];
  if (release === undefined) throw new Refusal(`there is no wgpu-native for ${process.arch}: ${INSTALL}`);
  const url = `https://github.com/gfx-rs/wgpu-native/releases/download/v${WGPU_VERSION}/wgpu-${release.target}-release.zip`;
  console.error(`downloading wgpu-native ${WGPU_VERSION}`);
  const response = await get(url).catch((cause: unknown) => {
    throw new Refusal(`${url} could not be downloaded: ${String(cause)}`);
  });
  if (!response.ok) throw new Refusal(`${url} could not be downloaded: ${response.status}`);
  const contents = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(contents).digest("hex");
  if (sha256 !== release.sha256)
    throw new Refusal(`${url} is not the file it should be: its SHA-256 is ${sha256}, not ${release.sha256}`);
  if (!runs("unzip", "-v")) throw new Refusal(`\`unzip\` is missing: install it, or ${INSTALL}`);
  await mkdir(cache, { recursive: true });
  // Unpacked beside it and then moved, so that a half unpacked one is never used.
  const fresh = await mkdtemp(`${directory}.`);
  try {
    const file = join(fresh, "release.zip");
    await writeFile(file, contents);
    if (!runs("unzip", "-q", file, "-d", fresh)) throw new Refusal(`${url} could not be unpacked`);
    await rm(file);
    await rename(fresh, directory).catch((failure: unknown) => {
      // Another build got there first.
      if (!existsSync(directory)) throw failure;
    });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
  return directory;
};

/** The installed one when there is one; else a copy, and a sandbox to build with it. */
export const findWgpu = async (): Promise<Wgpu> => {
  const isInstalled = ["/usr/include", "/usr/local/include"].some((include) =>
    existsSync(join(include, "webgpu", "wgpu.h")),
  );
  if (process.platform !== "linux" || isInstalled) return { inside: [], env: {} };
  if (
    !runs(
      "bwrap",
      "--dev-bind",
      "/",
      "/",
      "--tmpfs",
      "/usr/local/include",
      "--tmpfs",
      "/usr/local/lib",
      "true",
    )
  )
    throw new Refusal(
      `bubblewrap (\`bwrap\`) is missing, or cannot cover /usr/local here: install it, or ${INSTALL}`,
    );
  const directory = await downloadedWgpu(join(homedir(), ".cache", "corvi", "wgpu-native"));
  return {
    inside: sandboxOf(directory),
    env: { BLOOD_CC: fileURLToPath(new URL("beside-clang", import.meta.url)) },
    library: join(directory, "lib", "libwgpu_native.so"),
  };
};
