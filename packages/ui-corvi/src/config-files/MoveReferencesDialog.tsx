/** The question a move asks when other files, settings or changes name what it moves: each
 * reference as it reads now and as it would read after, then rewrite them, leave them (they will
 * name nothing), or do not move. A move to another place (`across`) cannot take them along: it
 * lists them, and moves only when told to anyway. */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { Effect } from "effect";

import type { ConfigReference } from "@corvi/contracts/config-files";
import type { AskRewrite, RewriteAnswer } from "./compositeProvider.ts";

export function MoveReferencesDialog({
  references,
  across,
  onAnswer,
}: {
  references: readonly ConfigReference[];
  /** The place the files go to, when it is another one. */
  across?: string;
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
        {across === undefined
          ? "Rewrite them to the new place, or leave them as they are: then they name nothing."
          : `They stay where they are: moved to ${across}, the files are out of their reach, and they name nothing.`}
      </p>
      <ul aria-label={across === undefined ? "references to rewrite" : "references left naming nothing"}>
        {references.map((one, index) => (
          <li key={`${one.where}\n${one.value}\n${index}`}>
            {one.where}: <code>{one.value}</code>
            {across === undefined && (
              <>
                {" "}
                → <code>{one.rewritten}</code>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <button type="button" autoFocus={across !== undefined} onClick={() => onAnswer("cancel")}>
          Cancel
        </button>
        <button type="button" onClick={() => onAnswer("leave")}>
          {across === undefined ? "Move, leave them" : "Move anyway"}
        </button>
        {across === undefined && (
          <button type="button" className="primary" autoFocus onClick={() => onAnswer("rewrite")}>
            Move and rewrite
          </button>
        )}
      </div>
    </dialog>
  );
}

/** The question as a host asks it: `askRewrite` for `moveWithReferences`, and the dialog to render
 * while it is open. */
export const useRewriteQuestion = (): {
  readonly askRewrite: AskRewrite;
  readonly dialog: JSX.Element | null;
} => {
  const [asking, setAsking] = useState<{
    readonly references: readonly ConfigReference[];
    readonly across?: string;
    readonly answer: (answer: RewriteAnswer) => void;
  } | null>(null);
  const askRewrite = useCallback<AskRewrite>(
    (references, across) =>
      Effect.callback<RewriteAnswer>((resume) => {
        let answered = false;
        setAsking({
          references,
          ...(across === undefined ? {} : { across }),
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
        <MoveReferencesDialog
          references={asking.references}
          {...(asking.across === undefined ? {} : { across: asking.across })}
          onAnswer={asking.answer}
        />
      ),
  };
};
