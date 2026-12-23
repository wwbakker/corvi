/** An agent's program as it is run on this machine and on a worker: the environment its state gives
 * it there, and, for one that gives out its login and sessions itself, asking it on either. */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import { variablesSet, type AskedProgram, type AwayState } from "@corvi/agents/harnesses";
import { attempt } from "@corvi/agents/node";
import { stateDir } from "@corvi/configuration/node";
import type { WorkerId } from "@corvi/contracts/runners";
import { remoteWorkerFacts, workerFiles } from "@corvi/terminals/node/workers";
import type { RemoteExecResult, RpcPeer } from "@corvi/workers/node/remote";

import { machineBase } from "../../terminals/server/window-env.ts";

/** What points a program on the worker at the state in `there`, laid over that machine's own
 * environment. A login that machine has in it is not the program's: it gets this one's, or none. */
export const environmentThere = (
  state: AwayState,
  there: string,
): { readonly variables: Readonly<Record<string, string>>; readonly unset: readonly string[] } => ({
  variables: { ...variablesSet(machineBase(), state.credentials), ...state.variables(there) },
  unset: [...state.credentials, ...(state.unset ?? [])],
});

/** Looking for a program takes no time. A connection that hangs must not hold what waits for the
 * look: one for a subagent that queues is made in the turn of the workspace's pools. */
const LOOK_TIMEOUT_MS = 10_000;

/** Whether a program is on a worker, where a pane there looks for it: that machine's own `PATH`, with
 * its `corvi` first. Asked of the process that dials the server. Its sessions are held by an older
 * one when only the first was started again, whose `PATH` may then be another. Throws when the
 * worker does not answer. */
export const isOnWorker = async (worker: WorkerId, program: string): Promise<boolean> => {
  const facts = remoteWorkerFacts(worker);
  if (facts === undefined) throw new Error(`the worker ${worker} is not connected`);
  // Before the limit is set: it throws when only the worker's sessions are connected.
  const files = workerFiles(worker);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the worker ${worker} did not answer`)), LOOK_TIMEOUT_MS);
  });
  const looked = files.call("exec", {
    file: "/bin/sh",
    args: ["-c", 'PATH="$1${PATH:+:$PATH}"; command -v "$2"', "corvi-program", facts.cliDir, program],
    cwd: facts.root,
    timeoutMs: LOOK_TIMEOUT_MS,
  }) as Promise<RemoteExecResult>;
  try {
    return (await Promise.race([looked, silent])).exitCode === 0;
  } finally {
    clearTimeout(timer);
  }
};

/** No answer of a program takes longer: one that hangs must not hold the change's turn. */
const ASKED_TIMEOUT_MS = 60_000;

/** The program on this machine, with its state where it always is. */
export const programHere = (program: string): AskedProgram => ({
  run: (args, options = {}) =>
    attempt(
      `could not ask ${program} here`,
      () =>
        new Promise<string>((resolve, reject) => {
          const child = execFile(
            program,
            [...args],
            {
              cwd: homedir(),
              env: machineBase(),
              maxBuffer: 256 * 1024 * 1024,
              timeout: ASKED_TIMEOUT_MS,
            },
            // Not its message: that repeats the arguments and what the program printed.
            (error, stdout) =>
              error === null
                ? resolve(stdout)
                : reject(
                    new Error(`${program} ${args.slice(0, 2).join(" ")} failed (${error.code ?? "stopped"})`),
                  ),
          );
          child.stdin?.on("error", () => undefined);
          child.stdin?.end(options.stdin ?? "");
        }),
    ),
  makeDirectory: (path) =>
    Effect.asVoid(attempt(`could not make ${path}`, () => mkdir(path, { recursive: true }))),
  withFile: (content, use) => {
    const path = join(stateDir(), "away", `${randomUUID()}.json`);
    return Effect.ensuring(
      Effect.andThen(
        attempt(`could not write ${path}`, async () => {
          await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          await writeFile(path, content, { mode: 0o600 });
        }),
        use(path),
      ),
      Effect.promise(() => rm(path, { force: true }).catch(() => undefined)),
    );
  },
});

/** The program on the worker, with its state in the directory that was made for it there. */
export const programThere = (
  peer: RpcPeer,
  program: string,
  state: AwayState,
  there: string,
): AskedProgram => {
  const environment = environmentThere(state, there);
  return {
    run: (args, options = {}) =>
      attempt(`could not ask ${program} on the worker`, async () => {
        const ran = (await peer.call("exec", {
          file: program,
          args,
          cwd: there,
          env: environment.variables,
          unset: environment.unset,
          timeoutMs: ASKED_TIMEOUT_MS,
          ...(options.stdin === undefined ? {} : { stdin: Buffer.from(options.stdin).toString("base64") }),
        })) as RemoteExecResult;
        if (ran.exitCode !== 0)
          throw new Error(`${program} ${args.slice(0, 2).join(" ")} failed (${ran.exitCode})`);
        return Buffer.from(ran.stdout, "base64").toString("utf8");
      }),
    makeDirectory: (path) =>
      Effect.asVoid(attempt(`could not make ${path}`, () => peer.call("fs.mkdir", { path }))),
    withFile: (content, use) => {
      const path = join(there, `${randomUUID()}.json`);
      return Effect.ensuring(
        Effect.andThen(
          attempt(`could not write ${path} on the worker`, () =>
            peer.call("fs.write", { path, content: Buffer.from(content).toString("base64"), mode: 0o600 }),
          ),
          use(path),
        ),
        Effect.promise(() => peer.call("fs.remove", { path }).catch(() => undefined)),
      );
    },
  };
};
