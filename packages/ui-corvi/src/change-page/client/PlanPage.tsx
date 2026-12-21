import { type JSX } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import { ClientError } from "@corvi/client";
import { changeKey, useChangeClient } from "../../app-root/sources/sources.ts";
import {
  MarkdownDocument,
  MarkdownModeSwitch,
  useMarkdownMode,
} from "../../editor/client/MarkdownDocument.tsx";
import { documentKey } from "../../app-root/remember.ts";
import { useSavedText } from "../../editor/client/useSavedText.ts";

/**
 * The plan of a change: the document the human and the agent shape before any work exists, and
 * that stays readable — and editable — once the work has started. It is the change's own file,
 * not a phase's, so it does not disappear when the state moves on. Its own tab, and the tab's
 * frame: the source fills it, a document of the change rather than a card beside its status.
 *
 * The Markdown source editor, or the plan as it reads, over the save contract the notes share (useSavedText) — load,
 * debounce, flush on blur and on unmount, never overwrite what is being typed. It reads and
 * writes `PLAN.md` at the change root through the change's own route, so the file the agent
 * edits and the file here are one file. When that file changes outside here — the agent or an
 * IDE writing it — the text refreshes if nothing is being typed, and otherwise the banner asks:
 * reload, or keep what is here. A save is based on the revision it read, so a plan that moved
 * underneath is refused rather than overwritten.
 *
 * Briefing the agent about it is a prompt in the change's menu
 * (packages/ui-corvi/src/scripts-and-prompts/menu.ts), not this page's.
 */
export function PlanPage({
  changeId,
  source,
  generation,
  readOnly = false,
}: {
  changeId: string;
  /** Which server owns the change: the plan file lives there. */
  source: string;
  /** The owning source's target generation: cached plan text is keyed by it, so a same-id retarget
   * cannot show the old target's document. */
  generation?: string;
  /** A finished (or unavailable) change's plan is a record: readable, not editable. */
  readOnly?: boolean;
}): JSX.Element {
  const client = useChangeClient();
  const key = changeKey(source, changeId);
  const { text, change, saved, flush, stale, reload, keepMine } = useSavedText({
    key: `${key}@${generation ?? ""}:plan`,
    // A read-only plan (finished, or its workspace unavailable) is held, not written: the server
    // refuses a finished plan's write anyway, and a blocked one has no reachable target.
    canSave: !readOnly,
    load: () =>
      client.changes.plan(ChangeId.make(changeId)).then(({ text, revision }) => ({ text, revision })),
    save: (value, baseRevision) =>
      client.changes
        .writePlan(ChangeId.make(changeId), {
          text: value,
          ...(baseRevision !== undefined ? { baseRevision } : {}),
        })
        .then(({ revision }) => ({ revision }))
        .catch((e: unknown) => {
          // A save against a plan that changed underneath: nothing was written, and the banner
          // asks which text goes. Every other failure stays an ordinary "unsaved".
          if (e instanceof ClientError && e.status === 409) return "conflict" as const;
          throw e;
        }),
  });
  const mode = useMarkdownMode(flush);
  return (
    <section className="plan-page">
      <div className="plan-toolbar">
        <span className="spacer" />
        <span className="summary">{saved ? "" : "unsaved"}</span>
        <MarkdownModeSwitch {...mode} />
      </div>
      {stale && (
        <div className="stale-banner">
          <span>PLAN.md changed on disk.</span>
          <button type="button" title="drop these edits and load the file" onClick={reload}>
            Reload
          </button>
          <button type="button" title="overwrite the file with what is here" onClick={keepMine}>
            Keep mine
          </button>
        </div>
      )}
      <MarkdownDocument
        {...mode}
        value={text}
        readOnly={readOnly}
        remember={documentKey(`plan@${generation ?? ""}`, key)}
        placeholder="What this change is, and how it might work. The agent reads and edits this file (PLAN.md)."
        onChange={change}
        onBlur={flush}
      />
    </section>
  );
}
