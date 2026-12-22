/**
 * `corvi-worker`: run a server's terminals, scripts and agents on this machine.
 *
 *   corvi-worker pair <url> <code> [--name <name>]   once, with a code from Settings › Workers
 *   corvi-worker start [--name <name>] [--label key=value]...
 *
 * `--state <dir>` names where the worker keeps its pairing, its host's socket and the changes
 * placed on it (default `$XDG_STATE_HOME/corvi-worker`, or `~/.local/state/corvi-worker`).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { startWorker } from "./worker.ts";

const USAGE = `usage:
  corvi-worker pair <url> <code> [--name <name>] [--state <dir>]
  corvi-worker start [--name <name>] [--label key=value]... [--state <dir>]`;

const args = process.argv.slice(2);
const command = args[0];

/** The values of an option that may be given more than once. */
const optionsOf = (name: string): string[] =>
  args.flatMap((arg, at) => (arg === name && args[at + 1] !== undefined ? [args[at + 1] as string] : []));
const optionOf = (name: string): string | undefined => optionsOf(name).at(-1);

const VALUED = new Set(["--name", "--label", "--state"]);
/** What is left once the options and their values are taken out. */
const positional = args
  .slice(1)
  .filter((arg, at, rest) => !VALUED.has(arg) && !VALUED.has(rest[at - 1] ?? ""));

const stateDir =
  optionOf("--state") ??
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "corvi-worker");
const pairingFile = join(stateDir, "worker.json");

/** What every move of a checkout needs here: without one of them a change's files could be brought to
 * this machine and never leave it. Asked by running it: macOS has a `git` that only offers to
 * install one. */
const NEEDED = ["git", "tar"];
const missing = (): readonly string[] =>
  NEEDED.filter((program) => spawnSync(program, ["--version"], { stdio: "ignore" }).status !== 0);

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (command === "pair") {
  const [url, code] = positional;
  if (url === undefined || code === undefined) fail(USAGE);
  const name = optionOf("--name") ?? hostname();
  const answer = await fetch(new URL("/api/devices/pairing-codes/redeem", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  }).catch((error: unknown) => fail(`could not reach ${String(url)}: ${String(error)}`));
  const said = (await answer.json().catch(() => ({}))) as {
    token?: string;
    device?: { id?: string; role?: string };
    error?: string;
  };
  if (!answer.ok || said.token === undefined) fail(`pairing failed: ${said.error ?? answer.statusText}`);
  if (said.device?.role !== "worker")
    fail("that code pairs a device, not a worker: make one on Settings › Workers (“Add a worker”)");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    pairingFile,
    `${JSON.stringify({ url, token: said.token, name, id: said.device?.id }, null, 2)}\n`,
    {
      mode: 0o600,
    },
  );
  chmodSync(pairingFile, 0o600);
  console.log(`paired as "${name}". Start it with: corvi-worker start`);
} else if (command === "start") {
  if (!existsSync(pairingFile))
    fail(`this worker is not paired yet: corvi-worker pair <url> <code>\n(${pairingFile})`);
  const without = missing();
  if (without.length > 0)
    fail(
      `this worker needs ${without.join(" and ")}, not found on its PATH (${process.env.PATH ?? "unset"}): install it, or start the worker with a PATH that has it`,
    );
  const pairing = JSON.parse(readFileSync(pairingFile, "utf8")) as {
    url: string;
    token: string;
    name?: string;
  };
  const labels: Record<string, string> = {};
  for (const label of optionsOf("--label")) {
    const at = label.indexOf("=");
    if (at <= 0) fail(`a label is key=value: ${label}`);
    labels[label.slice(0, at)] = label.slice(at + 1);
  }
  const name = optionOf("--name") ?? pairing.name;
  const worker = await startWorker({
    url: pairing.url,
    token: pairing.token,
    stateDir,
    ...(name === undefined ? {} : { name }),
    labels,
  });
  console.log(`worker${name === undefined ? "" : ` "${name}"`} for ${pairing.url}`);
  const stop = (): void => {
    void worker.close().then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  void worker.refused.then((reason) => {
    console.error(reason);
    void worker.close().then(() => process.exit(1));
  });
} else {
  console.error(USAGE);
  process.exit(command === undefined || command === "--help" || command === "-h" ? 0 : 2);
}
