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
  const delayMs = options.delayMs ?? rereadMs;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let disposed = false;

  const settle = (): void => {
    if (settled) return;
    settled = true;
    options.onSettled?.();
  };

  const attempt = (failures: number): void => {
    if (disposed) return;
    clearTimeout(timer);
    timer = undefined;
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
        timer = setTimeout(() => attempt(failures + 1), delayMs(failures));
      },
    );
  };

  return {
    start: () => attempt(0),
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
};
