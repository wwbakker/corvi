/**
 * The view's operations on its provider: each a fiber, interrupted when the view goes away (a
 * new root is a new view), with its answer dropped if it comes anyway. An operation that `holds`
 * the view (a delete, a move) is the only one at a time: a second is refused while it runs, and
 * the view draws it as busy (its dialog's buttons wait).
 */
import { useCallback, useEffect, useRef } from "react";
import { Effect, Fiber } from "effect";
import type { Action } from "./browserState.ts";
import { causeMessage } from "./failure.ts";
import type { FileBrowserError } from "./provider.ts";

export type RunOptions<A> = {
  readonly onSuccess: (value: A) => void;
  /** Without it, the failure is the view's notice. */
  readonly onFailure?: (message: string) => void;
  /** The operation may change files: what the view has listed is read again once it answers. */
  readonly changes?: boolean;
  /** The only operation at a time, drawn as busy until it answers. */
  readonly holds?: boolean;
};

/** Start an operation; `false` when it was refused (another that holds the view runs). */
export type Run = <A>(effect: Effect.Effect<A, FileBrowserError>, options: RunOptions<A>) => boolean;

export const useOperations = (dispatch: (action: Action) => void, reload: () => void): Run => {
  const pending = useRef(new Set<Fiber.Fiber<void>>());
  /** The view is gone: whatever still answers is dropped. */
  const gone = useRef(false);
  /** An operation that holds the view runs. Read by callbacks made in earlier renders too. */
  const holding = useRef(false);
  const reloadNow = useRef(reload);
  reloadNow.current = reload;

  useEffect(() => {
    gone.current = false;
    const fibers = pending.current;
    return () => {
      gone.current = true;
      holding.current = false;
      for (const fiber of fibers) Effect.runFork(Fiber.interrupt(fiber));
      fibers.clear();
    };
  }, []);

  return useCallback<Run>(
    (effect, { onSuccess, onFailure, changes = true, holds = false }) => {
      if (holds) {
        if (holding.current) return false;
        holding.current = true;
        dispatch({ type: "operationStarted" });
      }
      /** The view is still there: the hold ends. The answer comes first (a move or a delete
       * forgets its folders), then what may have changed is read again. */
      const settle = (answer: () => void): void => {
        if (gone.current) return;
        if (holds) {
          holding.current = false;
          dispatch({ type: "operationEnded" });
        }
        answer();
        if (changes) reloadNow.current();
      };
      const fiber = Effect.runFork(
        effect.pipe(
          Effect.matchCause({
            onSuccess: (value) => settle(() => onSuccess(value)),
            // A defect fails as a refusal would; an interruption ends the hold and says nothing.
            onFailure: (cause) =>
              settle(() => {
                const message = causeMessage(cause);
                if (message === null) return;
                if (onFailure === undefined) dispatch({ type: "noticed", message });
                else onFailure(message);
              }),
          }),
        ),
      );
      if (fiber.pollUnsafe() === undefined) {
        pending.current.add(fiber);
        fiber.addObserver(() => pending.current.delete(fiber));
      }
      return true;
    },
    [dispatch],
  );
};
