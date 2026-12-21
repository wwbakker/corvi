/**
 * The test process's server runtime: installed once, before any test file loads, in a scope that
 * lives as long as the process. The server entrypoint installs its own in its application scope;
 * this is the same composition root for `bun test`, so no module ever constructs a runtime (or
 * reads the config file) implicitly. A test that needs a variant installs one for its body with
 * `withRuntime` (`apps/server/test/helpers.ts`).
 *
 * Wired in `bunfig.toml` after `scripts/test-isolation.ts`, whose isolated config path this reads.
 */
import { Effect, Scope } from "effect";
import { createRuntime, installRuntime } from "../src/capabilities/runtime.ts";
import { installRouteRuntime } from "../src/capabilities/effect/run.ts";

const processScope = Effect.runSync(Scope.make());
Effect.runSync(
  Effect.all([installRuntime(createRuntime()), installRouteRuntime]).pipe(Scope.provide(processScope)),
);
