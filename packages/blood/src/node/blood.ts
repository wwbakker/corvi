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
export const BLOOD_VERSION = "0.0.30";

/** What `SHA256SUMS.txt` of that release says, by system and processor. */
const RELEASES: Readonly<Record<string, { readonly target: string; readonly sha256: string }>> = {
  "linux-x64": {
    target: "linux-x86_64",
    sha256: "634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab",
  },
  "linux-arm64": {
    target: "linux-arm64",
    sha256: "db755c912a1de54152ba1cb7bebcc0cf7266356416df4f29e650df3bae96a387",
  },
  "darwin-arm64": {
    target: "macos-arm64",
    sha256: "302e8fa1c7cdf15822870f8c4577eb7fd1f4796f06beedba6f545f2ac55007ed",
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

/** Where an install of Corvi keeps what it built, to be quick the next time. Removing it only makes the next install slow. */
export const INSTALL_CACHE = join(homedir(), ".cache", "corvi", "install");

/** What Blood's environment has besides in an install, for which somebody waits. Otherwise every build of this user shares one
 * cache that drops its oldest above a limit, and agents that build in other worktrees push out what the install before built.
 * What `env` sets of it stays, and a cache that it names gets no limit from here. No guide of Blood has these variables: a test holds the pinned one to the folder. */
export const installSettings = (env: NodeJS.ProcessEnv): Readonly<Record<string, string>> => {
  // The limit goes with the folder: on a cache that the user chose it would remove what is theirs.
  if (env["BLOOD_CACHE_DIR"] !== undefined) return {};
  return { BLOOD_CACHE_DIR: INSTALL_CACHE, BLOOD_CACHE_MAX_GB: env["BLOOD_CACHE_MAX_GB"] ?? "4" };
};

/** Do `work` with these settings in the environment of this process, for what starts programs of its own. They are gone after it: an
 * app that is opened next would hand them to its terminals, and agents would build in the cache of installs. */
export const withInstallSettings = async <Result>(work: () => Promise<Result>): Promise<Result> => {
  const settings = installSettings(process.env);
  const before = Object.keys(settings).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, settings);
  try {
    return await work();
  } finally {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
};

type BloodOptions = {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly quiet?: boolean;
  readonly inside?: readonly string[];
};

const ask = async (args: readonly string[], options: BloodOptions): Promise<string> => {
  const compiler = existsSync(installed()) ? installed() : await downloaded();
  return run([...(options.inside ?? []), compiler, ...args], {
    ...options,
    // By name: a newer Blood refuses a checkout that names an old one, unless it is told to trust it.
    // Without the time zone: for another one Blood links the same program again, over one that may be running.
    env: { ...(options.env ?? process.env), BLOOD_TOOLCHAIN: BLOOD_VERSION, TZ: undefined },
  });
};

/** Run Blood in `cwd`. It fails with what Blood said, which a `quiet` one says nowhere else, except that Blood compiles
 * without its caches: that works, but takes the full time on every build. `inside` is a command that runs the compiler
 * given after it, such as a sandbox with a library the build needs. */
export const runBlood = async (args: readonly string[], options: BloodOptions): Promise<void> => {
  const said = await ask(args, options);
  const slow = said.split("\n").find((line) => line.includes("compiler caches disabled"));
  if (slow !== undefined) console.error(slow);
};

/** Lint all packages of the workspace or package in `cwd`. It fails with what Blood found, also when that is only advice, which
 * Blood itself lets pass: advice that fails nothing piles up, and hides the warning that does. A rule that is not worth
 * fixing everywhere is off, in `blood-lint.json`. */
export const lintBlood = async (cwd: string): Promise<void> => {
  await ask(["pkg", "fetch"], { cwd, quiet: true });
  // A slot of its own, since two runs in one stop each other.
  const said = await ask(["lint", "--slot", "lint"], { cwd, quiet: true });
  const advice = said.split("\n").filter((line) => line.includes(" advice lint["));
  if (advice.length > 0) throw new Refusal(`blood lint has advice, which fails here\n${advice.join("\n")}`);
};
