/**
 * Builds the terminal host, whose code is in Blood (`host/`).
 *
 *   bun run build:host         # the program, in packages/terminal-host/out; at once when it is there
 *   bun run build:host --test  # its checks, lints and tests instead
 *
 * It uses the Blood that `host/package.blood` names: the one that is installed, or else one it downloads
 * into Corvi's cache. Clang has to be there. It imports only `node:` modules and its own package.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { HOST_PACKAGE, hostBuildId, hostProgram } from "./host-identity.ts";

/** What `SHA256SUMS.txt` of Blood's release says, by system and processor: change it together with the
 * version in `host/package.blood`. */
const BLOOD: Readonly<Record<string, { readonly archive: string; readonly sha256: string }>> = {
  "linux-x64": {
    archive: "blood-0.0.25-linux-x86_64.tar.gz",
    sha256: "0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84",
  },
  "linux-arm64": {
    archive: "blood-0.0.25-linux-arm64.tar.gz",
    sha256: "68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249",
  },
  "darwin-arm64": {
    archive: "blood-0.0.25-macos-arm64.tar.gz",
    sha256: "d480f13c805a11a829297fd5dcc9cb0cef71fbcbbacae87725dd3edaabdbe566",
  },
};

/** Something the person who builds can do something about. */
class Refusal extends Error {}

const CLANG =
  process.platform === "darwin"
    ? "Clang is missing: run `xcode-select --install`"
    : "Clang 16 or newer is missing: install it with this system's package manager (its package is called `clang`)";

const pinnedVersion = (): string => {
  const version = /^\s*toolchain:\s*"([^"]+)"/m.exec(
    readFileSync(join(HOST_PACKAGE, "package.blood"), "utf8"),
  )?.[1];
  if (version === undefined) throw new Error("host/package.blood names no toolchain");
  return version;
};

const run = async (
  command: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv; readonly quiet?: boolean },
): Promise<void> => {
  const [program = "", ...args] = command;
  const child = spawn(program, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: [
      "ignore",
      options.quiet === true ? "pipe" : "inherit",
      options.quiet === true ? "pipe" : "inherit",
    ],
  });
  const said: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => said.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => said.push(chunk));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0)
    throw new Refusal(
      `${basename(program)} ${args.join(" ")} failed (${code})\n${Buffer.concat(said).toString()}`.trim(),
    );
};

/** Get Blood into Corvi's cache, and answer where its compiler is. An installed Blood is left as it is. */
const downloaded = async (version: string): Promise<string> => {
  const directory = join(homedir(), ".cache", "corvi", "blood", version);
  const compiler = join(directory, "blood");
  if (existsSync(compiler)) return compiler;
  const release = BLOOD[`${process.platform}-${process.arch}`];
  if (release === undefined)
    throw new Refusal(
      `there is no Blood for ${process.platform} on ${process.arch}, which builds the terminal host`,
    );
  if (!release.archive.startsWith(`blood-${version}-`))
    throw new Error(`build.ts has the checksums of another Blood than ${version}`);
  const url = `https://github.com/anomalyco/blood/releases/download/v${version}/${release.archive}`;
  console.error(`downloading Blood ${version}, which builds the terminal host`);
  const response = await fetch(url).catch((cause: unknown) => {
    throw new Refusal(`${url} could not be downloaded: ${String(cause)}`);
  });
  if (!response.ok) throw new Refusal(`${url} could not be downloaded: ${response.status}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (sha256 !== release.sha256)
    throw new Refusal(`${url} is not the file it should be: its SHA-256 is ${sha256}, not ${release.sha256}`);
  await mkdir(dirname(directory), { recursive: true });
  // Unpacked beside it and then moved, so that a half unpacked one is never used.
  const fresh = await mkdtemp(`${directory}.`);
  try {
    const file = join(fresh, release.archive);
    await writeFile(file, archive);
    await run(["tar", "-xzf", file, "-C", fresh], { cwd: fresh, quiet: true });
    await rm(file);
    await rename(fresh, directory).catch((failure: unknown) => {
      // Another build got there first.
      if (!existsSync(compiler)) throw failure;
    });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
  return compiler;
};

const compilerOf = async (version: string): Promise<string> => {
  const installed = join(homedir(), ".blood", "toolchains", `v${version}`, "blood");
  return existsSync(installed) ? installed : downloaded(version);
};

/** Run rather than looked for: macOS has a `clang` that only says to install the real one. */
const hasClang = (): boolean => spawnSync("clang", ["--version"], { stdio: "ignore" }).status === 0;

/** The compiler in the host's package, as a function that runs it. */
const readyBlood = async (): Promise<(args: readonly string[], quiet: boolean) => Promise<void>> => {
  if (!hasClang()) throw new Refusal(CLANG);
  const version = pinnedVersion();
  const compiler = await compilerOf(version);
  const env = { ...process.env, BLOOD_TOOLCHAIN: version };
  const blood = (args: readonly string[], quiet: boolean): Promise<void> =>
    run([compiler, ...args], { cwd: HOST_PACKAGE, env, quiet });
  await blood(["pkg", "fetch"], true);
  return blood;
};

/** Build the host of these sources, and remove those of others. A host that runs keeps its program. */
const build = async (): Promise<void> => {
  const id = hostBuildId();
  const program = hostProgram(id);
  if (existsSync(program)) return;
  const blood = await readyBlood();
  const [directory, all] = [dirname(program), dirname(dirname(program))];
  await mkdir(directory, { recursive: true });
  const fresh = `${program}.${process.pid}`;
  try {
    await blood(["build", "terminal_host.main.main", "-o", fresh], true);
    await rename(fresh, program);
  } finally {
    await rm(fresh, { force: true });
  }
  for (const other of await readdir(all))
    if (other !== id) await rm(join(all, other), { recursive: true, force: true });
  console.error(`built the terminal host ${id}`);
};

const test = async (): Promise<void> => {
  const blood = await readyBlood();
  await blood(["check"], false);
  await blood(["lint"], false);
  await blood(["test"], false);
  // Once more as the program runs, with every use of memory watched. What a seed drives runs only in Blood's own way.
  await blood(["test", "--asan", "--skip-tag", "seeded"], false);
};

await (process.argv.includes("--test") ? test() : build()).catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the terminal host cannot be built: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
