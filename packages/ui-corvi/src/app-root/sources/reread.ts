/** A read the page depends on, repeated after a failure until it answers.
 *
 * No event asks the page to read again after a read fails: a list read once on mount would stay
 * missing until something else (a settings save, a page reload) happened to read it. A rereader
 * owns one such read: `start` reads now, a failure reads again after a bounded backoff, and a
 * newer `start` supersedes whatever is in flight or waiting. Its lifetime is its owner's: after
 * `dispose` it reads nothing and applies nothing.
 */

/** How long a failed read waits before the next one: half a second doubling to thirty. */
export const rereadMs = (failures: number): number => Math.min(30_000, 500 * 2 ** failures);

/** The wait between a failed read and the next one, for an owner with its own rule for which read is
 * the newest. It counts the failures in a row; the owner says when the count ends. */
export type Repeat = {
  /** A read failed: `run` the next one after this failure's wait, in place of one that waits. */
  readonly failed: (run: () => void) => void;
  /** Drop the run that waits, and start from no failures. */
  readonly stop: () => void;
};

export const makeRepeat = (delayMs: (failures: number) => number = rereadMs): Repeat => {
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    failed: (run) => {
      clearTimeout(timer);
      timer = setTimeout(run, delayMs(failures));
      failures += 1;
    },
    stop: () => {
      clearTimeout(timer);
      failures = 0;
    },
  };
};

export type RereaderOptions<T> = {
  readonly read: () => Promise<T>;
  /** The answer of the newest read; a superseded read's answer is dropped. */
  readonly onAnswer: (answer: T) => void;
  /** Once, after the first read answers or fails: what is known is all there will be for a while. */
  readonly onSettled?: () => void;
  /** The wait after `failures` failed reads in a row (from 0). Defaults to `rereadMs`. */
  readonly delayMs?: (failures: number) => number;
};

export type Rereader = {
  /** Read now, superseding any read in flight or waiting, with the failure count back at zero. */
  readonly start: () => void;
  /** Stop for good: no more reads, and no answer applied. */
  readonly dispose: () => void;
};

export const makeRereader = <T>(options: RereaderOptions<T>): Rereader => {
  const repeat = makeRepeat(options.delayMs);
  let seq = 0;
  let settled = false;
  let disposed = false;

  const settle = (): void => {
    if (settled) return;
    settled = true;
    options.onSettled?.();
  };

  const attempt = (): void => {
    if (disposed) return;
    const mine = ++seq;
    // A read that throws instead of rejecting is a failed read like any other.
    new Promise<T>((resolve) => resolve(options.read())).then(
      (answer) => {
        if (disposed || mine !== seq) return;
        options.onAnswer(answer);
        settle();
      },
      () => {
        if (disposed || mine !== seq) return;
        settle();
        repeat.failed(attempt);
      },
    );
  };

  return {
    start: () => {
      repeat.stop();
      attempt();
    },
    dispose: () => {
      disposed = true;
      repeat.stop();
    },
  };
};
