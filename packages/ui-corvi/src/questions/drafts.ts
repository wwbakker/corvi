/**
 * What the user selected or typed for a change's questions and has not sent yet. Module state on
 * purpose, as `app-root/remember.ts` is: it lives as long as the page does, so leaving the
 * Questions page for a dashboard and coming back finds the answers as they were left, and the
 * Questions page and the change's dashboard card show one draft per question, not one each. A
 * reload forgets them.
 */
import { useCallback, useSyncExternalStore } from "react";

import { changeKey } from "../app-root/sources/sources.ts";
import type { Draft } from "./model.ts";

/** One change's unsent work, by question id. */
export type ChangeDrafts = {
  /** What each touched question has selected. */
  readonly selections: ReadonlyMap<number, Draft>;
  /** What each question's own-answer field holds, kept while an option is selected so switching
   * back and forth does not lose what was typed. */
  readonly ownTexts: ReadonlyMap<number, string>;
};

const EMPTY: ChangeDrafts = { selections: new Map(), ownTexts: new Map() };

/** `changeKey(source, changeId)` → that change's drafts. Replaced, never mutated, so a snapshot a
 * component holds stays what it read. */
const drafts = new Map<string, ChangeDrafts>();
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** A change's drafts: empty until the user touches a question. */
export const draftsOf = (source: string, changeId: string): ChangeDrafts =>
  drafts.get(changeKey(source, changeId)) ?? EMPTY;

/** Keep what the user selected for one question; an own answer is its field's text too. */
export const setDraft = (source: string, changeId: string, questionId: number, draft: Draft): void => {
  const key = changeKey(source, changeId);
  const current = drafts.get(key) ?? EMPTY;
  drafts.set(key, {
    selections: new Map(current.selections).set(questionId, draft),
    ownTexts:
      draft.kind === "text" ? new Map(current.ownTexts).set(questionId, draft.text) : current.ownTexts,
  });
  notify();
};

/** The change's answers were sent: the server's answers are the selections now. */
export const clearDrafts = (source: string, changeId: string): void => {
  if (drafts.delete(changeKey(source, changeId))) notify();
};

/** A change that is over, or whose id is being created anew, keeps no draft: named by its
 * `changeKey`, as `forgetChange` (`app-root/remember.ts`) is. */
export const forgetDrafts = (key: string): void => {
  if (drafts.delete(key)) notify();
};

/** A change's drafts, re-rendering whoever reads them when they move. */
export const useDrafts = (
  source: string,
  changeId: string,
): ChangeDrafts & {
  readonly set: (questionId: number, draft: Draft) => void;
  readonly clear: () => void;
} => {
  const snapshot = useCallback(() => draftsOf(source, changeId), [source, changeId]);
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const set = useCallback(
    (questionId: number, draft: Draft) => setDraft(source, changeId, questionId, draft),
    [source, changeId],
  );
  const clear = useCallback(() => clearDrafts(source, changeId), [source, changeId]);
  return { ...current, set, clear };
};
