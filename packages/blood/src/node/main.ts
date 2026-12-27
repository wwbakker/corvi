/**
 * Runs the pinned Blood where it is called, installed or not:
 *
 *   cd apps/android/core && bun ../../../packages/blood/src/node/main.ts test
 */
import { Refusal, runBlood } from "./blood.ts";

await runBlood(process.argv.slice(2), { cwd: process.cwd() }).catch((failure: unknown) => {
  console.error(failure instanceof Refusal ? failure.message : failure);
  process.exitCode = 1;
});
