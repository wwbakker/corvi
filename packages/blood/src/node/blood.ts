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
 * tests hold them to, so that all of Corvi moves to a newer Blood together. */
export const BLOOD_VERSION = "0.0.28";

/** What `SHA256SUMS.txt` of that release says, by system and processor. */
const RELEASES: Readonly<Record<string, { readonly target: string; readonly sha256: string }>> = {
  "linux-x64": {
    target: "linux-x86_64",
    sha256: "6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b",
  },
  "linux-arm64": {
    target: "linux-arm64",
    sha256: "657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce",
  },
  "darwin-arm64": {
    target: "macos-arm64",
    sha256: "67037f4b13d6e8eacfd9f320dac2a02f9f6fe393263bed06d02ba281db2d9ee1",
  },
};

/** Something the person who builds can do something about. */
export class Refusal extends Error {}

/** Run it to its end, and answer what a `quiet` one said. A signal that asks this process to stop goes to that program and all that
 * it started, and this then fails as when the program does. They are a group of their own for that: what runs a program inside
 * something, such as `bwrap` or `dbus-run-session`, ends on a signal without ending what is in it. */
const run = async (
  command: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv; readonly quiet?: boolean },
): Promise<string> => {
  const [program = "", ...args] = command;
  const output = options.quiet === true ? "pipe" : "inherit";
  const said: Buffer[] = [];
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let group: number | undefined;
  const stop = (signal: NodeJS.Signals): void => {
    if (group === undefined) return;
    try {
      process.kill(-group, signal);
    } catch {
      // All of them have ended already.
    }
  };
  // Before it starts: one that comes while it does would end this process alone, and is heard once it has started.
  for (const signal of signals) process.on(signal, stop);
  const end = await new Promise<number | string | null>((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", output, output],
      detached: true,
    });
    group = child.pid;
    child.stdout?.on("data", (chunk: Buffer) => said.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => said.push(chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? signal));
  }).finally(() => {
    for (const signal of signals) process.off(signal, stop);
  });
  const text = Buffer.concat(said).toString();
  if (end !== 0) throw new Refusal(`${basename(program)} ${args.join(" ")} failed (${end})\n${text}`.trim());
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
    // Without the time zone: for another one Blood links the same program again, over one that may be running.
    env: { ...(options.env ?? process.env), BLOOD_TOOLCHAIN: BLOOD_VERSION, TZ: undefined },
  });
  const slow = said.split("\n").find((line) => line.includes("compiler caches disabled"));
  if (slow !== undefined) console.error(slow);
};
