/** When a window starts wanting the user: the one rule the notifications and the event log share. */
import type { AttentionReason } from "@corvi/contracts/terminal";

/** What a window last said about wanting you: not at all, or why (`waiting` when it did not
 * say). */
export type WantsYou = "no" | AttentionReason | "waiting";

export const wantsYou = (window: { attention: boolean; attentionReason?: AttentionReason }): WantsYou =>
  window.attention ? (window.attentionReason ?? "waiting") : "no";

/** Whether going from `was` to `now` is news: the edge into wanting you, and also a finished turn
 * that turns into a question without working in between (a prompt that opens right after a
 * stop must not be silent). A window seen for the first time (`was` undefined) is not news. */
export const isAttentionEdge = (was: WantsYou | undefined, now: WantsYou): boolean =>
  was !== undefined && now !== "no" && (was === "no" || (now === "input" && was !== "input"));

/** Whether an agent's report that it waits is news to the log. Besides the edge, the first report of a
 * window counts when it says why: statuses do not outlive the server, so it can be the end of a turn
 * that ran across a restart. A first report without a reason is an agent that only started. */
export const isReportNews = (was: WantsYou | undefined, now: WantsYou): boolean =>
  was === undefined ? now === "done" || now === "input" : isAttentionEdge(was, now);
