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
export const BLOOD_VERSION = "0.0.25";

/** What `SHA256SUMS.txt` of that release says, by system and processor. */
const RELEASES: Readonly<Record<string, { readonly target: string; readonly sha256: string }>> = {
  "linux-x64": {
    target: "linux-x86_64",
    sha256: "0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84",
  },
  "linux-arm64": {
    target: "linux-arm64",
    sha256: "68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249",
  },
  "darwin-arm64": {
    target: "macos-arm64",
    sha256: "d480f13c805a11a829297fd5dcc9cb0cef71fbcbbacae87725dd3edaabdbe566",
  },
};

/** Something the person who builds can do something about. */
export class Refusal extends Error {}

const run = async (
  command: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv; readonly quiet?: boolean },
): Promise<void> => {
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
  if (code !== 0)
    throw new Refusal(
      `${basename(program)} ${args.join(" ")} failed (${code})\n${Buffer.concat(said).toString()}`.trim(),
    );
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

/** Run Blood in `cwd`. It fails with what Blood said, which a `quiet` one says nowhere else. `inside` is a
 * command that runs the compiler given after it, such as a sandbox with a library the build needs. */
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
  await run([...(options.inside ?? []), compiler, ...args], {
    ...options,
    // By name: a newer Blood refuses a checkout that names an old one, unless it is told to trust it.
    env: { ...(options.env ?? process.env), BLOOD_TOOLCHAIN: BLOOD_VERSION },
  });
};
