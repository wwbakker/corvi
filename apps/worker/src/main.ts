/**
 * `corvi-worker`: run a server's terminals, scripts and agents on this machine.
 *
 *   corvi-worker join <url> <code> [--name <name>]   pair, and keep running from now on
 *   corvi-worker join                                start it again as this shell would, paired as it is
 *   corvi-worker restart                             start the service again, on the program as it is now
 *   corvi-worker leave                               stop, and forget the pairing
 *   corvi-worker pair <url> <code> [--name <name>]   only pair, with a code from the Machines page
 *   corvi-worker start [--name <name>]               only run, in the foreground
 *
 * `--state <dir>` names where the worker keeps its pairing, its host's socket and the changes
 * placed on it (default `$XDG_STATE_HOME/corvi-worker`, or `~/.local/state/corvi-worker`).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";

import { programBuildId } from "@corvi/workers/node/host-identity";

import {
  forgetHolder,
  pairingFile,
  readPairing,
  runningFile,
  servedHolder,
  servingStateDir,
  type Pairing,
  type Running,
} from "@corvi/workers/node/remote";
import { cannotKeepRunning, installService, removeService, restartService } from "./service.ts";
import { startWorker } from "./worker.ts";

const USAGE = `usage:
  corvi-worker join [<url> <code>] [--name <name>] [--state <dir>]
  corvi-worker restart [--state <dir>]
  corvi-worker leave [--state <dir>]
  corvi-worker pair <url> <code> [--name <name>] [--state <dir>]
  corvi-worker start [--name <name>] [--state <dir>]`;

const args = process.argv.slice(2);
const command = args[0];

const optionOf = (name: string): string | undefined => {
  const at = args.lastIndexOf(name);
  return at < 0 ? undefined : args[at + 1];
};

const VALUED = new Set(["--name", "--state"]);
/** What is left once the options and their values are taken out. */
const positional = args
  .slice(1)
  .filter((arg, at, rest) => !arg.startsWith("--") && !VALUED.has(rest[at - 1] ?? ""));

const stateDir = optionOf("--state") ?? servingStateDir();

/** What every move of a checkout needs here: without one of them a change's files could be brought to
 * this machine and never leave it. Asked by running it: macOS has a `git` that only offers to
 * install one. */
const NEEDED = ["git", "tar"];

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const needPrograms = (): void => {
  const without = NEEDED.filter(
    (program) => spawnSync(program, ["--version"], { stdio: "ignore" }).status !== 0,
  );
  if (without.length > 0)
    fail(
      `${without.join(" and ")} not found on ${hostname()}: install it, or put it on the PATH (${process.env.PATH ?? "unset"})`,
    );
};

const keep = (pairing: Pairing): void => {
  mkdirSync(stateDir, { recursive: true });
  const file = pairingFile(stateDir);
  writeFileSync(file, `${JSON.stringify(pairing, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
};

/** Redeem the code, and keep what it gave. Answers the name this machine is known by. */
const pair = async (): Promise<string> => {
  const [url, code] = positional;
  if (url === undefined || code === undefined) return fail(USAGE);
  const name = optionOf("--name") ?? hostname().replace(/\.local$/, "");
  const answer = await fetch(new URL("/api/devices/pairing-codes/redeem", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  }).catch((error: unknown) => fail(`could not reach ${url}: ${String(error)}`));
  const said = (await answer.json().catch(() => ({}))) as {
    token?: string;
    device?: { id?: string; role?: string };
    error?: string;
  };
  if (!answer.ok || said.token === undefined) fail(`pairing failed: ${said.error ?? answer.statusText}`);
  if (said.device?.role !== "worker")
    fail("that code pairs a device, not a machine: make one on the Machines page (“Add a machine”)");
  keep({
    url,
    token: said.token ?? "",
    name,
    ...(said.device?.id === undefined ? {} : { id: said.device.id }),
  });
  return name;
};

const leave = async (options: { readonly running: boolean }): Promise<void> => {
  removeService(stateDir, options);
  rmSync(pairingFile(stateDir), { force: true });
  rmSync(runningFile(stateDir), { force: true });
  await forgetHolder(servedHolder(stateDir)).catch((error: unknown) => console.error(String(error)));
};

if (command === "join") {
  needPrograms();
  const before = readPairing(stateDir);
  if (before !== undefined && positional[0] !== undefined && before.url !== positional[0])
    fail(`${hostname()} already runs sessions for ${before.url}: stop that first, on its own Machines page`);
  const why = cannotKeepRunning(stateDir);
  if (why !== undefined) fail(why);
  const again = positional.length === 0 ? before : undefined;
  const name = again === undefined ? await pair() : (again.name ?? hostname());
  const failed = await installService(stateDir);
  if (failed !== undefined) {
    // As it was before: a pairing that nothing runs would have this machine say that it serves, and
    // refuse the next try.
    if (before === undefined) await leave({ running: true });
    else keep(before);
    fail(`the program that runs its sessions could not be started on ${hostname()}: ${failed}`);
  }
  console.log(`paired as "${name}", and running from now on`);
} else if (command === "restart") {
  const failed = restartService(stateDir);
  if (failed !== undefined) fail(`it could not be started again on ${hostname()}: ${failed}`);
  console.log("started again");
} else if (command === "leave") {
  await leave({ running: true });
  console.log("stopped");
} else if (command === "pair") {
  console.log(`paired as "${await pair()}". Start it with: corvi-worker start`);
} else if (command === "start") {
  const pairing =
    readPairing(stateDir) ??
    fail(`this machine is not paired yet: corvi-worker join <url> <code>\n(${pairingFile(stateDir)})`);
  needPrograms();
  // Under a service manager a refusal is an end, not a failure: a failure is started again.
  const service = args.includes("--service");
  const name = optionOf("--name") ?? pairing.name;
  if (service) {
    const program = realpathSync(fileURLToPath(import.meta.url));
    const running: Running = { program, build: programBuildId(program) };
    writeFileSync(runningFile(stateDir), `${JSON.stringify(running, null, 2)}\n`, { mode: 0o600 });
  }
  const worker = await startWorker({
    url: pairing.url,
    token: pairing.token,
    stateDir,
    ...(name === undefined ? {} : { name }),
  });
  console.log(`worker${name === undefined ? "" : ` "${name}"`} for ${pairing.url}`);
  const stop = (): void => {
    void worker.close().then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  void worker.refused.then(async ({ reason, removed }) => {
    console.error(reason);
    if (service && removed) await leave({ running: false });
    await worker.close();
    process.exit(service ? 0 : 1);
  });
} else {
  console.error(USAGE);
  process.exit(command === undefined || command === "--help" || command === "-h" ? 0 : 2);
}
