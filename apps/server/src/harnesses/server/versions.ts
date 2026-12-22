/** The versions of the harness programs a workspace offers here, for an image that is to have the same
 * ones: the program in a container and the one on this machine write one state directory.
 *
 * Asked of the programs themselves (`<program> --version`), fresh each time like availability: an
 * upgrade a moment ago is the version the next container is made with. */
import { execFile } from "node:child_process";
import { Effect } from "effect";

import { childEnv } from "../../capabilities/env.ts";
import { availabilityOf, type AvailabilityInputs } from "./availability.ts";

const ANSWERS_WITHIN_MS = 10_000;

/** The version in what a program prints: `2.1.354 (Claude Code)`, `opencode v2.6.6`. Only the
 * characters of a version, as it is written into a Containerfile. */
export const versionIn = (output: string): string | undefined =>
  /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)(?!\w|\.\d)/.exec(output)?.[1];

/** The version the program at `path` says it is, or undefined, with the reason logged, when it does
 * not say one in time. Never fails: an image is then made without it. */
export const programVersion = (
  path: string,
  withinMs: number = ANSWERS_WITHIN_MS,
): Effect.Effect<string | undefined> =>
  Effect.callback<string | undefined>((resume) => {
    let interrupted = false;
    const child = execFile(
      path,
      ["--version"],
      { env: childEnv(process.env), timeout: withinMs, killSignal: "SIGKILL" },
      (error, stdout) => {
        if (interrupted) return;
        const version = error === null ? versionIn(stdout) : undefined;
        if (version === undefined)
          console.error(
            `no version from ${path} --version, so a container gets no such program: ${error?.message.trim() ?? JSON.stringify(stdout.slice(0, 200))}`,
          );
        resume(Effect.succeed(version));
      },
    );
    child.stdin?.end();
    return Effect.sync(() => {
      interrupted = true;
      child.kill("SIGKILL");
    });
  });

/** Each harness's version by its id: empty for one that is turned off, not installed, or that does
 * not say. `read` is how a program is asked, for a caller that asks for several workspaces. */
export const harnessVersions = (
  inputs: AvailabilityInputs,
  read: (path: string) => Effect.Effect<string | undefined> = (path) => programVersion(path),
): Effect.Effect<Readonly<Record<string, string>>> =>
  Effect.map(
    Effect.forEach(
      inputs.harnesses.all,
      (harness) => {
        const { programPath, unavailable } = availabilityOf(harness, inputs);
        return programPath === undefined || unavailable !== undefined
          ? Effect.succeed([harness.id, ""] as const)
          : Effect.map(read(programPath), (version) => [harness.id, version ?? ""] as const);
      },
      { concurrency: "unbounded" },
    ),
    (versions) => Object.fromEntries(versions),
  );
