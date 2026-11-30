import { Effect, ManagedRuntime } from "effect";
import type { Shell } from "@corvi/contracts/capabilities";
import { toResponse } from "./http.ts";
import { ShellLive } from "../../integrations/services.ts";

let routeRuntime: ManagedRuntime.ManagedRuntime<Shell, never> | undefined;

/**
 * The shared Effect `ManagedRuntime` that route handlers execute on, constructed lazily on first
 * use so importing this module allocates nothing and never races module initialization.
 */
const runtime = (): ManagedRuntime.ManagedRuntime<Shell, never> =>
  (routeRuntime ??= ManagedRuntime.make(ShellLive));

/**
 * Execute a route effect against the shared server `ManagedRuntime`, mapping both expected errors
 * and escaped defects through `http.ts`.
 */
export const runRoute = (effect: Effect.Effect<Response, unknown, Shell>): Promise<Response> =>
  runtime().runPromise(
    effect.pipe(
      Effect.catch((error) => Effect.succeed(toResponse(error))),
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          console.error("unhandled route defect:", defect);
          return toResponse(defect);
        }),
      ),
    ),
  );

/** Dispose the shared route runtime on server shutdown. */
export const disposeRouteRuntime = async (): Promise<void> => {
  const current = routeRuntime;
  routeRuntime = undefined;
  if (current) await current.dispose();
};
