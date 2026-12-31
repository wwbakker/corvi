/** A Corvi server for the window's tests, and to try the window on. */
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

/** The script that starts a sandbox, stops it, and turns its second server off and on. */
export const SANDBOX = fileURLToPath(new URL("../../../scripts/sandbox-server.ts", import.meta.url));

export interface Sandbox {
  readonly url: string;
  /** Its folder, by which it is stopped and its second server is turned off and on. */
  readonly root: string;
  readonly change: string;
  /** A shell of that change with nothing running in it. */
  readonly pane: string;
  /** The process of the sandbox, which starts its server again on SIGUSR2. */
  readonly keeper: number;
}

/** Take `--far`, and the commit after it when there is one, out of the words of a command. */
export const farIn = (
  args: readonly string[],
): { readonly far: readonly string[]; readonly rest: readonly string[] } => {
  const at = args.indexOf("--far");
  if (at === -1) return { far: [], rest: args };
  const commit = args[at + 1];
  const end = commit === undefined || commit.startsWith("--") ? at + 1 : at + 2;
  return { far: args.slice(at, end), rest: [...args.slice(0, at), ...args.slice(end)] };
};

/** What is tried, for the window to say: the branch, or the commit when there is none. */
export const branchTried = (): string => {
  const git = (...args: readonly string[]): string =>
    (spawnSync("git", [...args], { cwd: CHECKOUT, encoding: "utf8" }).stdout ?? "").trim();
  return git("branch", "--show-current") || git("rev-parse", "--short", "HEAD") || "a checkout";
};

/** What the window is told to be one that is tried on this sandbox. */
export const triedOn = ({ url, keeper }: Sandbox): readonly string[] => [
  ...["--trying", branchTried()],
  ...["--server", url],
  ...["--keeper", String(keeper)],
];

/** What a sandbox has when one tries the window on it: an agent in each state. */
export const TO_TRY = "working,done,input";

/** Use a server for tests, which shares nothing with a Corvi that is used, and has one change with a shell. `far` are the words
 * that ask for a second one (`farIn`). */
export const withSandbox = async <T>(
  use: (sandbox: Sandbox) => Promise<T>,
  { agents = "input", far = [] }: { readonly agents?: string; readonly far?: readonly string[] } = {},
): Promise<T> => {
  const child = spawn("bun", [SANDBOX, "--agents", agents, ...far, "--json"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise<void>((done) => child.once("close", () => done()));
  // It is asked to stop also when this is, so that it never stays behind.
  const stop = (): void => void child.kill("SIGTERM");
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, stop);
  try {
    const lines = createInterface({ input: child.stdout });
    const line = await new Promise<string>((done, fail) => {
      lines.once("line", done);
      lines.once("close", () => fail(new Refusal("the sandbox server did not start")));
      child.once("error", fail);
    });
    const { url, root } = JSON.parse(line) as { readonly url: string; readonly root: string };
    const all = (await (await fetch(`${url}/api/terminals`)).json()) as Record<
      string,
      readonly { readonly activePane: string }[]
    >;
    const [change, windows] = Object.entries(all)[0] ?? [];
    const pane = windows?.[0]?.activePane;
    if (change === undefined || pane === undefined) throw new Refusal("the sandbox server has no terminal");
    return await use({ url, root, change, pane, keeper: child.pid! });
  } finally {
    stop();
    await ended;
    for (const signal of signals) process.off(signal, stop);
  }
};
