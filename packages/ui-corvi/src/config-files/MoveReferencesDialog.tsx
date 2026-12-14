/** The question a move asks when other files, settings or changes name what it moves: each
 * reference as it reads now and as it would read after, then rewrite them, leave them (they will
 * name nothing), or do not move. */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { Effect } from "effect";

import type { ConfigReference } from "@corvi/contracts/config-files";
import type { RewriteAnswer } from "./compositeProvider.ts";

export function MoveReferencesDialog({
  references,
  onAnswer,
}: {
  references: readonly ConfigReference[];
  onAnswer: (answer: RewriteAnswer) => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const count = references.length;
  return (
    <dialog
      ref={ref}
      className="move-references-dialog"
      onCancel={() => onAnswer("cancel")}
      onClose={() => onAnswer("cancel")}
    >
      <h3>
        {count} reference{count === 1 ? " names" : "s name"} what you are moving
      </h3>
      <p className="hint">
        Rewrite them to the new place, or leave them as they are: then they name nothing.
      </p>
      <ul aria-label="references to rewrite">
        {references.map((one, index) => (
          <li key={`${one.where}\n${one.value}\n${index}`}>
            {one.where}: <code>{one.value}</code> → <code>{one.rewritten}</code>
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <button type="button" onClick={() => onAnswer("cancel")}>
          Cancel
        </button>
        <button type="button" onClick={() => onAnswer("leave")}>
          Move, leave them
        </button>
        <button type="button" className="primary" autoFocus onClick={() => onAnswer("rewrite")}>
          Move and rewrite
        </button>
      </div>
    </dialog>
  );
}

/** The question as a host asks it: `askRewrite` for `moveWithReferences`, and the dialog to render
 * while it is open. */
export const useRewriteQuestion = (): {
  readonly askRewrite: (references: readonly ConfigReference[]) => Effect.Effect<RewriteAnswer>;
  readonly dialog: JSX.Element | null;
} => {
  const [asking, setAsking] = useState<{
    readonly references: readonly ConfigReference[];
    readonly answer: (answer: RewriteAnswer) => void;
  } | null>(null);
  const askRewrite = useCallback(
    (references: readonly ConfigReference[]) =>
      Effect.callback<RewriteAnswer>((resume) => {
        let answered = false;
        setAsking({
          references,
          answer: (answer) => {
            if (answered) return;
            answered = true;
            setAsking(null);
            resume(Effect.succeed(answer));
          },
        });
        return Effect.sync(() => setAsking(null));
      }),
    [],
  );
  return {
    askRewrite,
    dialog:
      asking === null ? null : (
        <MoveReferencesDialog references={asking.references} onAnswer={asking.answer} />
      ),
  };
};
