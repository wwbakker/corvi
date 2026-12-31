/**
 * How a script ends: its cleanup runs once, and a signal runs it before exiting. It exits with the signal's code (130 for
 * SIGINT, 143 for SIGTERM, 129 for SIGHUP, which a terminal sends that is closed) unless the script names another. That
 * holds only while nothing else exits the process on the same signal.
 */
const SIGNAL_EXIT_CODES: ReadonlyArray<readonly [NodeJS.Signals, number]> = [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
];

/** Run `cleanup` at most once, whatever asks for it: the normal exit, a failure, or a signal. A
 * cleanup failure must not replace the run's own exit code. */
export const cleanupOnce = (cleanup: () => Promise<void>): (() => Promise<void>) => {
  let running: Promise<void> | undefined;
  return () =>
    (running ??= cleanup().catch((error: unknown) => {
      console.error(`cleanup: ${error instanceof Error ? error.message : String(error)}`);
    }));
};

/** Install the trap for these signals. They share the same one-shot cleanup. `exitCodes` names
 * the exit code of a signal that is not an interruption: the one a script is asked to stop with. */
export const installSignalCleanup = (
  cleanup: () => Promise<void>,
  interrupt: () => void,
  exitCodes: Partial<Record<NodeJS.Signals, number>> = {},
): void => {
  for (const [signal, code] of SIGNAL_EXIT_CODES) {
    process.on(signal, () => {
      interrupt();
      void cleanup().then(() => process.exit(exitCodes[signal] ?? code));
    });
  }
};
