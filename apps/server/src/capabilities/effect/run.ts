import { Effect, ManagedRuntime, type Scope } from "effect";
import type { Shell } from "@corvi/contracts/capabilities";
import { toResponse } from "./http.ts";
import { isCorviError } from "@corvi/contracts/errors";
import { ShellLive } from "../../integrations/services.ts";

type RouteRuntime = ManagedRuntime.ManagedRuntime<Shell, never>;

let installed: RouteRuntime | undefined;

/**
 * Construct the `ManagedRuntime` route handlers execute on and install it for the lifetime of the
 * surrounding scope. Closing the scope disposes the runtime and restores the previous one. The
 * server entrypoint installs it in its application scope; the test preload installs one for the
 * test process. Nothing is constructed on import or on first use.
 */
export const installRouteRuntime: Effect.Effect<void, never, Scope.Scope> = Effect.acquireRelease(
  Effect.sync(() => {
    const previous = installed;
    const runtime: RouteRuntime = ManagedRuntime.make(ShellLive);
    installed = runtime;
    return { previous, runtime };
  }),
  ({ previous, runtime }) =>
    Effect.promise(() => runtime.dispose()).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          installed = previous;
        }),
      ),
    ),
).pipe(Effect.asVoid);

/** How a route is run: `signal`, when given, interrupts the route's fiber as it aborts. */
export type RouteRunOptions = { readonly signal?: AbortSignal | undefined };

/**
 * Execute a route effect against the installed route runtime, mapping both expected errors and
 * escaped defects through `http.ts`.
 *
 * A route that parks (a long poll) passes its request's signal: `serve` aborts it when the client
 * hangs up, which interrupts the fiber so its finalizers free the park at once. The returned
 * promise then rejects, which `serve` takes as the normal end of an aborted request. Other routes
 * leave it out and finish their work even when nobody waits for the answer.
 */
export const runRoute = (
  effect: Effect.Effect<Response, unknown, Shell>,
  options: RouteRunOptions = {},
): Promise<Response> => {
  if (installed === undefined) throw new Error("the route runtime has not been installed");
  return installed.runPromise(
    effect.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          // A failure outside the taxonomy is ours, answered as a 500: leave a trace of it here.
          if (!isCorviError(error)) console.error("unhandled route failure:", error);
          return toResponse(error);
        }),
      ),
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          console.error("unhandled route defect:", defect);
          return toResponse(defect);
        }),
      ),
    ),
    options.signal === undefined ? undefined : { signal: options.signal },
  );
};
