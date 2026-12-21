/**
 * New output in a window you are not on: what lights a tab's bell (`activity` on its record).
 *
 * The host counts every session's output (`lastSeq`). A mark is the count already seen of one pane
 * of a background window: output past it is new. The active window has no marks, because its output
 * is seen as it comes; it gets them on the first read after you leave it. Marks live in server
 * memory, so after a restart counting starts again, and a bell that was lit stays lit.
 */
import type { OwnerKey } from "./owner.ts";
import type { WindowRecord } from "./registry.ts";

/** What a pane has printed so far. */
export type PaneOutput = {
  readonly incarnation: number;
  readonly lastSeq: number;
  /** An agent repaints all the time and says itself whether it works or wants you, so its output
   * lights nothing. */
  readonly agent: boolean;
};

/** The output already seen, by pane and incarnation. */
export type OutputMarks = ReadonlyMap<string, number>;

/** The records with `activity` set on each background window that printed since it was last seen, and
 * cleared on the active one; and the marks for the next read. Records that do not change are the
 * same objects. Pure. */
export const withNewOutput = (
  records: readonly WindowRecord[],
  outputs: ReadonlyMap<string, PaneOutput>,
  marks: OutputMarks,
): { readonly records: readonly WindowRecord[]; readonly marks: OutputMarks } => {
  const next = new Map<string, number>();
  const marked = records.map((record) => {
    if (record.active) return record.activity ? { ...record, activity: false } : record;
    let printed = false;
    for (const pane of record.panes) {
      const output = outputs.get(pane);
      if (output === undefined) continue;
      const key = `${pane}#${output.incarnation}`;
      const seen = output.agent ? output.lastSeq : (marks.get(key) ?? output.lastSeq);
      next.set(key, seen);
      if (output.lastSeq > seen) printed = true;
    }
    return printed && !record.activity ? { ...record, activity: true } : record;
  });
  return { records: marked, marks: next };
};

const marksOf = new Map<OwnerKey, OutputMarks>();

/** `withNewOutput` against what this server has seen of the owner's windows. Caller holds the
 * registry lock. */
export const noteOutput = (
  owner: OwnerKey,
  records: readonly WindowRecord[],
  outputs: ReadonlyMap<string, PaneOutput>,
): readonly WindowRecord[] => {
  const noted = withNewOutput(records, outputs, marksOf.get(owner) ?? new Map());
  if (noted.marks.size === 0) marksOf.delete(owner);
  else marksOf.set(owner, noted.marks);
  return noted.records;
};

/** Forget the owners that are gone. */
export const pruneOutputMarks = (exists: (owner: OwnerKey) => boolean): void => {
  for (const owner of marksOf.keys()) if (!exists(owner)) marksOf.delete(owner);
};
