/**
 * libcurl for Windows, which has none to build with. macOS and Linux have it from the system, which also keeps it up to date;
 * this one is Corvi's own to bump, when curl has a release that mends something (`docs/manual/install.md`).
 *
 * It is built with Clang alone, as curl's `config-win32.h` is made for, and with the TLS and the certificates of Windows itself.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { homeDirectory, Refusal } from "@corvi/blood/node/blood";

const VERSION = "8.24.0";
/** Of `curl-<version>.tar.gz`, as GitHub says of the release. */
const SHA256 = "879678355aba249bff88332d297dae28c606dbd435720faa52d166c2abf15ef4";

/** Where `tls/package.blood` looks. */
const PLACE = fileURLToPath(new URL("../tls/curl", import.meta.url));

/** Only HTTPS, over SChannel. */
const FLAGS = [
  ...["-O2", "-w", "-D_WIN32_WINNT=0x0A00", "-DBUILDING_LIBCURL", "-DCURL_STATICLIB"],
  ...["-DHTTP_ONLY", "-DUSE_SCHANNEL", "-DUSE_WINDOWS_SSPI"],
];

const run = (command: string, args: readonly string[], cwd: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
    child.once("error", (failure) =>
      reject(new Refusal(`libcurl cannot be built: ${command}: ${failure.message}`)),
    );
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Refusal(`libcurl cannot be built: ${command} failed`)),
    );
  });

const fetched = async (): Promise<Buffer> => {
  const url = `https://github.com/curl/curl/releases/download/curl-${VERSION.replaceAll(".", "_")}/curl-${VERSION}.tar.gz`;
  const response = await fetch(url).catch((cause: unknown) => {
    throw new Refusal(`could not download curl from ${url}: ${String(cause)}`);
  });
  if (!response.ok) throw new Refusal(`could not download curl from ${url}: ${response.status}`);
  const contents = Buffer.from(await response.arrayBuffer());
  const sum = createHash("sha256").update(contents).digest("hex");
  if (sum !== SHA256) throw new Refusal(`what ${url} gave is not curl ${VERSION}: its checksum is ${sum}`);
  return contents;
};

/** Builds it in `folder`, which then has `include` and `lib`. */
const buildIn = async (folder: string): Promise<void> => {
  const archive = `curl-${VERSION}.tar.gz`;
  await writeFile(join(folder, archive), await fetched());
  // The one of Windows: that of Git takes `C:` for another computer.
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  await run(tar, ["-xzf", archive], folder);
  const source = join(folder, `curl-${VERSION}`);
  const objects = join(folder, "objects");
  await mkdir(objects);
  await mkdir(join(folder, "lib"));
  const files = (await readdir(join(source, "lib"), { recursive: true })).filter(
    (path) => path.endsWith(".c") && path !== "dllmain.c",
  );
  const waiting = [...files];
  const compile = async (): Promise<void> => {
    for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
      const object = join(objects, `${file.replaceAll(/[\\/]/g, "-")}.obj`);
      const to = ["-c", join("lib", file), "-o", object];
      await run("clang", [...FLAGS, "-Iinclude", "-Ilib", ...to], source);
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, compile));
  await writeFile(
    join(objects, "all"),
    files.map((file) => `"${file.replaceAll(/[\\/]/g, "-")}.obj"`).join("\n"),
  );
  await run("lld-link", ["/lib", `/out:${join(folder, "lib", "curl.lib")}`, "@all"], objects);
  await cp(join(source, "include"), join(folder, "include"), { recursive: true });
  for (const path of [join(folder, archive), source, objects]) await rm(path, { recursive: true });
};

/** Sees to it that `tls` can be built. What was built is kept for other checkouts, by its version and how it was built. */
export const prepareLibcurl = async (): Promise<void> => {
  if (process.platform !== "win32") return;
  const key = createHash("sha256")
    .update(`${SHA256} ${FLAGS.join(" ")}`)
    .digest("hex")
    .slice(0, 12);
  const name = `${VERSION}-${key}`;
  if (existsSync(join(PLACE, name))) return;
  const kept = join(homeDirectory(), ".cache", "corvi", "curl", name);
  if (!existsSync(kept)) {
    console.error(`building libcurl ${VERSION}`);
    await mkdir(dirname(kept), { recursive: true });
    const fresh = await mkdtemp(`${kept}.`);
    try {
      await buildIn(fresh);
      await rename(fresh, kept).catch((failure: unknown) => {
        // Another build got there first.
        if (!existsSync(kept)) throw failure;
      });
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  }
  await rm(PLACE, { recursive: true, force: true });
  await cp(kept, PLACE, { recursive: true });
  await writeFile(join(PLACE, name), "");
};
