/** Bytes handed over as they come, for a reader that takes them at its own pace. */
export type ChunkQueue = {
  readonly push: (chunk: Uint8Array) => void;
  /** No more follow; with an error, the reader fails with it once it has read what came. */
  readonly end: (error?: Error) => void;
  readonly chunks: AsyncIterable<Uint8Array>;
};

/** A queue of chunks read as an async iterable, ended or failed from outside. One reader. */
export const chunkQueue = (): ChunkQueue => {
  const held: Uint8Array[] = [];
  let done = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  const signal = (): void => {
    wake?.();
    wake = undefined;
  };
  return {
    push: (chunk) => {
      held.push(chunk);
      signal();
    },
    end: (error) => {
      done = true;
      failure = error;
      signal();
    },
    chunks: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = held.shift();
          if (next !== undefined) yield next;
          else if (failure !== undefined) throw failure;
          else if (done) return;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    },
  };
};
