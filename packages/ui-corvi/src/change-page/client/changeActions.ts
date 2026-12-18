import type { MenuItem } from "../../app-root/ui/Menu.tsx";
import type { Completion } from "../../app-root/api.ts";

/** Why a blocked change's actions are disabled, on their hover. */
const UNAVAILABLE_REASON = "Unavailable: this workspace cannot be reached";

/**
 * The change's actions menu: what it is called, and — last and apart — the two ways a change
 * ends. Everything above the endings is reversible, and every change that is not finished gets
 * the same menu, whichever phase it is in.
 *
 * Pure: the words, the order and the rules live here, and the page says what clicking one does.
 */
export function changeActions(spec: {
  completing: boolean;
  /** A phase write is in flight: its answer decides whether completing is even possible, so the
   * completion waits for it rather than racing it. */
  moving?: boolean;
  cancelling: boolean;
  /** The last readiness poll, for the hover: the click re-checks fresh, so this is orientation,
   * not the decision. */
  completion: Completion | undefined;
  /** The change's workspace is unavailable: every action is disabled with the reason, and the
   * transport gate refuses the request even if one slips through. Drafts are never discarded for
   * this — only the calls are held back. */
  blocked?: boolean;
  onRename: () => void;
  onCopyDescription: () => void;
  onComplete: () => void;
  onCancel: () => void;
}): MenuItem[] {
  const { completing, moving, cancelling, completion, blocked } = spec;
  // Renaming sits in the menu rather than on the name itself: the row the name is in is the
  // window's title bar in the app, and a button there would be a hole in the region you drag
  // the window by (docs/manual/interface.md).
  const rename: MenuItem = {
    label: "Rename change",
    title: "A name of your own; the ticket's summary is only a suggestion",
    onSelect: spec.onRename,
  };
  const actions: MenuItem[] = [
    rename,
    { label: "Copy PR description", onSelect: spec.onCopyDescription },
    {
      label: completing ? "Completing…" : "Complete change",
      disabled: completing || moving === true,
      title: completion?.ready
        ? "Ready to complete"
        : completion?.reasons.join("\n") || "Check whether the change is ready",
      onSelect: spec.onComplete,
    },
    {
      label: cancelling ? "Cancelling…" : "Cancel change",
      disabled: cancelling || completing,
      title: "Abandon this change: the worktrees go, nothing is merged",
      onSelect: spec.onCancel,
    },
  ];
  // Unavailable: the actions stay named and explain themselves, but none runs. The gate would
  // refuse it anyway; disabling with the reason is what keeps the click from looking like it did
  // nothing. The reason joins the action's own hover text rather than replacing it.
  return blocked === true
    ? actions.map((action) => ({
        ...action,
        disabled: true,
        title: action.title === undefined ? UNAVAILABLE_REASON : `${action.title}\n${UNAVAILABLE_REASON}`,
      }))
    : actions;
}
