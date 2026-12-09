/** A step's outcomes on the graph editor: the list a step has, the one a way out takes, and the question
 * which one a new way out is. */
import { type JSX, useEffect, useRef, useState } from "react";

import { CommitField } from "./CommitField.tsx";

/** What a way out that takes every outcome is called: a block's workflow may also end without one. */
export const anyOutcome = (isBlock: boolean): string => (isBlock ? "however it ends" : "any outcome");

/** A connection waiting to hear which outcome it is. */
export type PendingConnection = {
  readonly from: string;
  readonly to: string | undefined;
  /** The step's one unnamed way out needs an outcome too. */
  readonly existing: boolean;
  /** The outcomes to pick from; without them the names are typed. */
  readonly outcomes?: readonly string[];
  /** What taking every outcome is called, when this way out may. */
  readonly any?: string;
};

/** The outcome a way out takes: one no other way out has, or all of them when it is the only way. A
 * name the step no longer has stays listed while it is set. */
export function OutcomeSelect({
  value,
  taken,
  outcomes,
  any,
  disabled,
  onChange,
}: {
  value: string | undefined;
  /** What the step's other ways out take. */
  taken: readonly (string | undefined)[];
  outcomes: readonly string[];
  any: string;
  disabled: boolean;
  onChange: (outcome: string) => void;
}): JSX.Element {
  const offered = [...new Set([...(value === undefined ? [] : [value]), ...outcomes])];
  return (
    <select
      aria-label="outcome"
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {(taken.length === 0 || value === undefined) && <option value="">{any}</option>}
      {offered
        .filter((outcome) => !taken.includes(outcome))
        .map((outcome) => (
          <option key={outcome} value={outcome}>
            {outcome}
          </option>
        ))}
    </select>
  );
}

/** The outcomes of a step: renamed in place, taken away, and added. Read-only where they are the step
 * file's. */
export function StepOutcomes({
  outcomes,
  disabled,
  hint,
  onAdd,
  onRename,
  onRemove,
}: {
  outcomes: readonly string[];
  disabled: boolean;
  hint: string;
  onAdd: (outcome: string) => void;
  onRename: (from: string, to: string) => void;
  onRemove: (outcome: string) => void;
}): JSX.Element {
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const fits = (name: string): boolean => {
    const twice = outcomes.includes(name);
    setProblem(twice ? `"${name}" is already an outcome of this step` : null);
    return name !== "" && !twice;
  };
  const add = (): void => {
    const name = draft.trim();
    if (!fits(name)) return;
    setDraft("");
    onAdd(name);
  };
  return (
    <div className="workflow-step-outcomes">
      <h5>Outcomes</h5>
      <p className="hint">{hint}</p>
      <ul className="workflow-ways">
        {outcomes.map((outcome) => (
          <li key={outcome}>
            {disabled ? (
              <code>{outcome}</code>
            ) : (
              <>
                <CommitField
                  label={`outcome ${outcome}`}
                  value={outcome}
                  onCommit={(next) => {
                    if (fits(next.trim())) onRename(outcome, next.trim());
                  }}
                />
                <button
                  type="button"
                  aria-label={`delete the outcome ${outcome}`}
                  title="delete this outcome"
                  onClick={() => onRemove(outcome)}
                >
                  ✕
                </button>
              </>
            )}
          </li>
        ))}
        {!disabled && (
          <li>
            <input
              aria-label="new outcome"
              value={draft}
              placeholder="e.g. approved"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") add();
              }}
            />
            <button type="button" disabled={draft.trim() === ""} onClick={add}>
              Add
            </button>
          </li>
        )}
      </ul>
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

/** Which outcome a new way out is: picked from the step's, or typed when it lists none. */
export function OutcomeDialog({
  pending,
  taken,
  labelOf,
  onCancel,
  onConfirm,
}: {
  pending: PendingConnection;
  /** The outcome names the step's ways out already have. */
  taken: readonly string[];
  labelOf: (id: string | undefined) => string;
  onCancel: () => void;
  onConfirm: (outcome: string, existing: string | undefined) => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const { outcomes } = pending;
  const [outcome, setOutcome] = useState(outcomes?.[0] ?? "");
  const [existing, setExisting] = useState(pending.existing ? (outcomes?.[1] ?? "") : "");
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const name = outcome.trim();
  const other = existing.trim();
  const problem =
    name !== "" && taken.includes(name)
      ? `"${name}" is already a way out of this step`
      : pending.existing && name !== "" && name === other
        ? "the two ways out need different names"
        : null;
  const ready =
    (name !== "" || pending.any !== undefined) && (!pending.existing || other !== "") && problem === null;
  const options = (outcomes ?? []).map((one) => (
    <option key={one} value={one}>
      {one}
    </option>
  ));
  return (
    <dialog ref={ref} onCancel={onCancel} onClose={onCancel}>
      <h3>
        {labelOf(pending.from)} → {labelOf(pending.to)}
      </h3>
      <p className="hint">
        {outcomes === undefined
          ? `"${labelOf(pending.from)}" now has more than one way out, so each needs a name: whoever finishes the step picks one.`
          : pending.existing
            ? `"${labelOf(pending.from)}" now has more than one way out, so each takes one of its outcomes.`
            : `Which outcome of "${labelOf(pending.from)}" leads there?`}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onConfirm(outcome, pending.existing ? existing : undefined);
        }}
      >
        <label>
          This way out
          {outcomes === undefined ? (
            <input
              autoFocus
              value={outcome}
              placeholder="e.g. approved"
              onChange={(e) => setOutcome(e.target.value)}
            />
          ) : (
            <select
              autoFocus
              value={outcome}
              onChange={(e) => {
                // Picking what the other way out has swaps the two.
                if (e.target.value === existing) setExisting(outcome);
                setOutcome(e.target.value);
              }}
            >
              {options}
              {pending.any !== undefined && <option value="">{pending.any}</option>}
            </select>
          )}
        </label>
        {problem && <p className="error">{problem}</p>}
        {pending.existing && (
          <label>
            The way out it already has
            {outcomes === undefined ? (
              <input
                value={existing}
                placeholder="e.g. changes-requested"
                onChange={(e) => setExisting(e.target.value)}
              />
            ) : (
              <select
                value={existing}
                onChange={(e) => {
                  if (e.target.value === outcome) setOutcome(existing);
                  setExisting(e.target.value);
                }}
              >
                {options}
              </select>
            )}
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            Connect
          </button>
        </div>
      </form>
    </dialog>
  );
}
