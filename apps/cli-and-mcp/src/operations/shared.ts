/** What several operations share: outcomes, the change in scope, the force question, and the
 * configuration file lists. */
import { Schema } from "effect";

import { ClientError } from "@corvi/client";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { ChangeId } from "@corvi/contracts/changes";
import type { QueuedInDto } from "@corvi/contracts/pools";
import { BackendKind, type RunnerTargetDto } from "@corvi/contracts/runners";

import { CliFailure, EXIT } from "../errors.ts";
import { operation, type AnyOperation, type OperationContext, type Outcome, type Surface } from "./types.ts";

/** Where a window an operation starts is asked to run, over what its file, the change and the
 * settings say. Each is optional: one left out is answered by the level above. */
export const placementParameters = {
  backend: Schema.optionalKey(BackendKind).annotate({
    description: "run it directly on the machine (host) or in a container there (container)",
  }),
  container: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      "the container profile to run it in: a .container.md file, by its name, path or key; asks for a container",
  }),
  on: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      "the pool to run it in: <machine>/<pool>, or <machine> for its first (default: the change's, then the first its workspace may use)",
  }),
};

/** The target those parameters name, or undefined when none was given. */
export const runnerOf = (params: {
  readonly backend?: BackendKind;
  readonly container?: string;
  readonly on?: string;
}): RunnerTargetDto | undefined => {
  const target: RunnerTargetDto = {
    ...(params.on === undefined ? {} : { pool: params.on }),
    ...(params.backend === undefined ? {} : { backend: params.backend }),
    ...(params.container === undefined ? {} : { container: params.container }),
  };
  return Object.keys(target).length === 0 ? undefined : target;
};

/** What a caller is told when its work waits: `waits for a slot of the pool "mbp/heavy" (number 2 in its queue)`. */
export const queuedText = (queued: QueuedInDto): string =>
  `waits for a slot of the pool "${queued.pool}" (${queued.position === 1 ? "next" : `number ${queued.position}`} in its queue); ${
    queued.stuck === true
      ? "every place in it is taken and nothing in it works, so it does not start by itself: close a subagent that is done, or ask the user to start it on the Machines page"
      : queued.problem !== undefined
        ? `it starts by itself when it can: ${queued.problem}`
        : "it starts by itself"
  }`;

/** A successful outcome. */
export const done = (value: unknown, human: string, exitCode: number = EXIT.ok): Outcome => ({
  value,
  human,
  exitCode,
});

/** What ended a terminal session, to follow when it did: ` (signal 9)`, ` (exit code 1)`, or nothing
 * when the host did not keep it. The host records signal 0 for a session that ended by itself. */
export const endCause = (ended: { readonly exitCode?: number; readonly signal?: number }): string =>
  ended.signal !== undefined && ended.signal !== 0
    ? ` (signal ${ended.signal})`
    : ended.exitCode !== undefined
      ? ` (exit code ${ended.exitCode})`
      : "";

/** Sleep `ms`, or less when `signal` aborts first. */
export const pause = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/** The pauses between the tries of a request that cannot reach the server: quick at first, for a
 * server that is restarting, then every few seconds. */
const UNREACHABLE_PAUSES_MS = [500, 1000, 2000, 5000] as const;

/** A read that waits, asked again while it reaches no server (a restart, a moment of overload)
 * until `deadline` (on `performance.now()`'s clock): what an await answers once the server is back.
 * Before each new try the server is looked for again (`context.rediscover`): one that restarted has
 * another address. A refusal is an answer and ends it at once; a cancelled call (`context.signal`)
 * ends on the request's own error; a server still out of reach at the deadline ends it on
 * `unreachable`, given how long it was out of reach, counted from the first request that failed.
 * Only for reads: a write asked twice may land twice. */
export const untilAnswered = async <A>(
  context: Pick<OperationContext, "signal" | "rediscover">,
  deadline: number,
  ask: () => Promise<A>,
  unreachable: (unreachableMs: number) => Error,
): Promise<A> => {
  let since: number | undefined;
  const cancelled = (): boolean => context.signal?.aborted === true;
  for (let tries = 0; ; tries++) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof ClientError) || error.status !== undefined || cancelled()) throw error;
      const now = performance.now();
      since ??= now;
      const left = deadline - now;
      if (left <= 0) throw unreachable(now - since);
      await pause(
        Math.min(UNREACHABLE_PAUSES_MS[Math.min(tries, UNREACHABLE_PAUSES_MS.length - 1)] ?? 0, left),
        context.signal,
      );
      if (cancelled()) throw error;
      await context.rediscover();
      if (cancelled()) throw error;
    }
  }
};

/** The change an operation acts on. The surfaces resolve it before running a change-scoped
 * operation, so a missing one is the caller's usage mistake, stated the same everywhere. */
export const inChange = (context: Pick<OperationContext, "role" | "surface">): ChangeId => {
  if (context.role.role !== "change") {
    throw new CliFailure(
      context.role.role === "orchestrator"
        ? `no change given — pass ${context.surface.change}: the orchestrator's pane belongs to no change`
        : `no change given — pass ${context.surface.change}, or run inside a change directory`,
      EXIT.usage,
    );
  }
  return ChangeId.make(context.role.changeId);
};

/** A 409 that asks for `force` becomes a refusal saying what would be discarded and how to go
 * ahead, as the caller's surface spells it; any other error is left alone (undefined). */
export const forceRefusal = (error: unknown, surface: Surface): CliFailure | undefined => {
  if (!(error instanceof ClientError) || error.status !== 409) return undefined;
  const body = error.body as { needsForce?: unknown; reasons?: unknown } | undefined;
  if (!Array.isArray(body?.needsForce) || body.needsForce.length === 0) return undefined;
  const reasons = Array.isArray(body.reasons)
    ? body.reasons.flatMap((reason: unknown) => {
        const { repository, text } = (reason ?? {}) as { repository?: unknown; text?: unknown };
        if (typeof text !== "string") return [];
        return [typeof repository === "string" && repository ? `${repository}: ${text}` : text];
      })
    : [];
  const what = reasons.length
    ? reasons.join("; ")
    : `${body.needsForce.join(", ")} would discard work nobody else has`;
  return new CliFailure(`${what} — rerun with ${surface.enabled("force")} to discard it`, EXIT.refused);
};

/** A list of the configuration files of some types a change sees, as written, with their problems:
 * one line per file, its key, label, whether it is off, and what is wrong with it. The shipped files
 * are listed too, by their `builtin:` keys. */
export const configFileList = (options: {
  readonly name: string;
  readonly cliPath: readonly string[];
  readonly noun: string;
  readonly types: readonly ConfigFileType[];
}): AnyOperation =>
  operation({
    name: options.name,
    cliPath: options.cliPath,
    audience: { agent: "setup" },
    summary: `the ${options.noun} files, as written (with their problems)`,
    scope: "change",
    parameters: Schema.Struct({}),
    run: async (context) => {
      const index = await context.client.config.ofChange(inChange(context));
      const files = index.files.filter((file) => options.types.includes(file.type));
      return done(
        { files },
        files
          .map(
            (file) =>
              `${file.key}\t${file.label ?? ""}${file.enabled === false ? "\t(off)" : ""}${file.problems === undefined ? "" : `\t${file.problems.join("; ")}`}${file.warnings === undefined ? "" : `\twarnings: ${file.warnings.join("; ")}`}`,
          )
          .join("\n"),
      );
    },
  });
