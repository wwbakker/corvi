/** The same rule as the server's `envNumber` (`apps/server/src/capabilities/effect/support.ts`),
 * kept here because the host cannot import the application (the session bridge has its own in
 * `@corvi/terminals`). Change all three together. */

/** A number from the environment, or the fallback: an invalid, empty or too-small value falls back
 * instead of disabling the bound it sets. Every terminal bound and cadence that a test may tune
 * (`CORVI_HOST_REPLAY_BYTES`, `CORVI_SCREEN_CADENCE_MS`, …) reads through this. */
export const envNumber = (name: string, fallback: number, min = 1): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= min ? value : fallback;
};
