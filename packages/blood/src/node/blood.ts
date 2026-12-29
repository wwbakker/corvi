/**
 * The Blood compiler that Corvi's Blood code is built with: which one, where it is, and running it.
 *
 * It uses the Blood of the pinned version when that is installed, or else downloads it into Corvi's own
 * cache. An installed Blood is left as it is. It imports only `node:` modules, so that it runs before
 * anything is installed.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** The one version. Each `package.blood` and `workspace.blood` names it as its toolchain too, which their
 * tests hold them to: a newer Blood may change the language, so moving is a change of its own. */
export const BLOOD_VERSION = "0.0.26";

/** What `SHA256SUMS.txt` of that release says, by system and processor. */
const RELEASES: Readonly<Record<string, { readonly target: string; readonly sha256: string }>> = {
  "linux-x64": {
    target: "linux-x86_64",
    sha256: "48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6",
  },
  "linux-arm64": {
    target: "linux-arm64",
    sha256: "5dfb7513c951b806aa32caf6c2bfedefd07e509571634624f5f27062ad219870",
  },
  "darwin-arm64": {
    target: "macos-arm64",
    sha256: "d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028",
  },
};

/** Something the person who builds can do something about. */
export class Refusal extends Error {}

/** Run it to its end, and answer what a `quiet` one said. */
const run = async (
  command: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv; readonly quiet?: boolean },
): Promise<string> => {
  const [program = "", ...args] = command;
  const output = options.quiet === true ? "pipe" : "inherit";
  const child = spawn(program, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", output, output],
  });
  const said: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => said.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => said.push(chunk));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const text = Buffer.concat(said).toString();
  if (code !== 0)
    throw new Refusal(`${basename(program)} ${args.join(" ")} failed (${code})\n${text}`.trim());
  return text;
};

const installed = (): string => join(homedir(), ".blood", "toolchains", `v${BLOOD_VERSION}`, "blood");
const release = RELEASES[`${process.platform}-${process.arch}`];

/** Why there can be no Blood on this computer, if so. It downloads nothing. */
export const bloodRefusal = (): string | undefined =>
  release !== undefined || existsSync(installed())
    ? undefined
    : `there is no Blood for ${process.platform} on ${process.arch}`;

const downloaded = async (): Promise<string> => {
  const directory = join(homedir(), ".cache", "corvi", "blood", BLOOD_VERSION);
  const compiler = join(directory, "blood");
  if (existsSync(compiler)) return compiler;
  if (release === undefined) throw new Refusal(bloodRefusal());
  const archive = `blood-${BLOOD_VERSION}-${release.target}.tar.gz`;
  const url = `https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/${archive}`;
  console.error(`downloading Blood ${BLOOD_VERSION}`);
  const response = await fetch(url).catch((cause: unknown) => {
    throw new Refusal(`${url} could not be downloaded: ${String(cause)}`);
  });
  if (!response.ok) throw new Refusal(`${url} could not be downloaded: ${response.status}`);
  const contents = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(contents).digest("hex");
  if (sha256 !== release.sha256)
    throw new Refusal(`${url} is not the file it should be: its SHA-256 is ${sha256}, not ${release.sha256}`);
  await mkdir(dirname(directory), { recursive: true });
  // Unpacked beside it and then moved, so that a half unpacked one is never used.
  const fresh = await mkdtemp(`${directory}.`);
  try {
    const file = join(fresh, archive);
    await writeFile(file, contents);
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

/** Run Blood in `cwd`. It fails with what Blood said, which a `quiet` one says nowhere else, except that Blood compiles
 * without its caches: that works, but takes the full time on every build. `inside` is a command that runs the compiler
 * given after it, such as a sandbox with a library the build needs. */
export const runBlood = async (
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly quiet?: boolean;
    readonly inside?: readonly string[];
  },
): Promise<void> => {
  const compiler = existsSync(installed()) ? installed() : await downloaded();
  const said = await run([...(options.inside ?? []), compiler, ...args], {
    ...options,
    // By name: a newer Blood refuses a checkout that names an old one, unless it is told to trust it.
    env: { ...(options.env ?? process.env), BLOOD_TOOLCHAIN: BLOOD_VERSION },
  });
  const slow = said.split("\n").find((line) => line.includes("compiler caches disabled"));
  if (slow !== undefined) console.error(slow);
};
