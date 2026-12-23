/** This machine running sessions for another Corvi: the program that does (`corvi-worker`), started,
 * stopped and asked about. It is given an address and a code, and nothing else: what it runs and with
 * which `PATH` are this server's own, so asking for it hands over no more than that. */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { BadRequestError } from "@corvi/contracts/errors";
import type { ServeCorviDto, ServedCorviDto } from "@corvi/contracts/machines";
import { programBuildId } from "@corvi/workers/node/host-identity";
import { readPairing, readRunning } from "@corvi/workers/node/remote";

import { parseHttpUrl } from "../../capabilities/url.ts";

const PROGRAM = fileURLToPath(new URL("../../../../worker/bin/corvi-worker", import.meta.url));
const SOURCE = fileURLToPath(new URL("../../../../worker/src/main.ts", import.meta.url));

export const servedCorvi = (): ServedCorviDto => {
  const pairing = readPairing();
  return pairing === undefined
    ? {}
    : { url: pairing.url, ...(pairing.id === undefined ? {} : { id: pairing.id }) };
};

const MINUTE_MS = 60_000;

const runProgram = (...args: readonly string[]): Effect.Effect<void, BadRequestError> =>
  Effect.callback<void, BadRequestError>((resume) => {
    const child = spawn(PROGRAM, args, { stdio: ["ignore", "ignore", "pipe"], timeout: MINUTE_MS });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    const refuse = (message: string): void => resume(Effect.fail(new BadRequestError({ message })));
    child.on("error", (error) => refuse(error.message));
    child.on("close", (code) => {
      if (code === 0) resume(Effect.void);
      else refuse(said.trim() || `it ended with ${code ?? "no code, after a minute"}`);
    });
  });

export const serveCorvi = ({ url, code }: ServeCorviDto): Effect.Effect<ServedCorviDto, BadRequestError> =>
  Effect.gen(function* () {
    // An address or a code that starts with a dash would be read as an option.
    if (parseHttpUrl(url) === undefined || code.startsWith("-"))
      return yield* new BadRequestError({ message: "the address must be a full http or https URL" });
    yield* runProgram("join", url, code);
    return servedCorvi();
  });

export const stopServing = (): Effect.Effect<ServedCorviDto, BadRequestError> =>
  Effect.map(runProgram("leave"), servedCorvi);

/** After this Corvi was updated, the service still runs the program from before: start it again. Asked
 * once, as the server starts, which it does after an update. Only for a service of this very checkout:
 * another's (a sandbox, a development server) is not this server's to touch. */
export const keepServiceCurrent: Effect.Effect<void> = Effect.suspend(() => {
  const running = readRunning();
  if (readPairing() === undefined || running === undefined) return Effect.void;
  const program = realpathSync(SOURCE);
  if (running.program !== program || running.build === programBuildId(program)) return Effect.void;
  return runProgram("restart");
}).pipe(
  Effect.catch((error) =>
    Effect.sync(() =>
      console.error(`the program that runs another Corvi's sessions is still the old one: ${error.message}`),
    ),
  ),
);
