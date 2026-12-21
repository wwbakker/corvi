import { type JSX, useState } from "react";
import { SourceContext } from "../app-root/sources/sources.ts";
import { StepHost, type StepContext, type StepInfo, type StepPick } from "../integrations/client.tsx";
import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";

/**
 * One step, collapsed to what its pick is: the field that shows it and the browser behind
 * "Edit…", which is the step's own component in a dialog. The core knows nothing about what is
 * picked — a step that has picked nothing shows "none" and its browser opens on the question.
 */
export function StepField({
  info,
  ctx,
  pick,
  source,
}: {
  info: StepInfo;
  ctx: StepContext;
  pick: StepPick | undefined;
  /** The source this draft is being made in: the step's own provider reads go through it, so a
   * remote context's Jira/GitHub board is the remote's. */
  source: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useDialog(open);
  useConfirmShortcut(ref, open, () => setOpen(false));

  return (
    <div className="field">
      <span className="label">{info.title}</span>
      <div className="row">
        <input
          aria-label={info.title}
          value={pick?.label ?? "none"}
          readOnly
          title={pick?.name}
          className={pick ? "" : "none"}
        />
        <button type="button" className="choose" data-leader-edit onClick={() => setOpen(true)}>
          Edit…
        </button>
      </div>
      <dialog ref={ref} className="wide" onClose={() => setOpen(false)}>
        <h3>{info.title}</h3>
        <SourceContext.Provider value={source}>
          <StepHost info={info} ctx={ctx} />
        </SourceContext.Provider>
        <div className="dialog-actions">
          <button type="button" onClick={() => setOpen(false)}>
            Close
            <kbd className="key-hint" aria-hidden="true">
              Ctrl+Enter
            </kbd>
          </button>
        </div>
      </dialog>
    </div>
  );
}
