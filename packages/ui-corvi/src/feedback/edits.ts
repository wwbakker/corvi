/**
 * The detail panel's form, kept as the user's edits on top of the entry rather than as a copy of
 * it. A field without an edit shows the entry as it is now, so a write made elsewhere (an agent,
 * the orchestrator, another tab) reaches the open panel, and a save sends the edited fields only.
 * An edit remembers the value it started from, which tells when both sides changed one field.
 */
import type { FeedbackEntryDto, FeedbackKind, FeedbackUpdateDto } from "@corvi/contracts/feedback";
import type { Selection } from "../app-root/api.ts";
import { parseTags, selectionOf } from "./model.ts";

/** The form's fields, as its controls hold them. The status is not one: its buttons write it. */
export type FeedbackFields = {
  readonly description: string;
  readonly kind: FeedbackKind;
  /** Comma-separated, as typed. */
  readonly tags: string;
  readonly details: string;
  /** The workflow is kept while the mark is off, so turning it on again finds it. */
  readonly pickup: { readonly marked: boolean; readonly workflow: string };
  readonly machine: string;
  readonly changeId: string;
  readonly harness: string;
  readonly agent: string;
  readonly sessionName: string;
  readonly repositories: readonly Selection[];
};
export type FeedbackField = keyof FeedbackFields;

type Edit<Value> = { readonly base: Value; readonly value: Value };
export type FeedbackEdits = { readonly [Field in FeedbackField]?: Edit<FeedbackFields[Field]> };

/** What the form calls each field, in its order. */
const LABELS: Readonly<Record<FeedbackField, string>> = {
  description: "Description",
  kind: "Kind",
  tags: "Tags",
  details: "Details",
  pickup: "Automated pickup",
  machine: "Machine",
  changeId: "Change",
  harness: "Harness",
  agent: "Agent",
  sessionName: "Session",
  repositories: "Repositories",
};
const FIELDS = Object.keys(LABELS) as readonly FeedbackField[];

export const labelOf = (field: FeedbackField): string => LABELS[field];

const entryFields = (entry: FeedbackEntryDto): FeedbackFields => ({
  description: entry.description,
  kind: entry.kind,
  tags: entry.tags.join(", "),
  details: entry.details ?? "",
  pickup: { marked: entry.pickup !== undefined, workflow: entry.pickup?.workflow ?? "" },
  machine: entry.metadata.machine ?? "",
  changeId: entry.metadata.changeId ?? "",
  harness: entry.metadata.harness ?? "",
  agent: entry.metadata.agent ?? "",
  sessionName: entry.metadata.sessionName ?? "",
  repositories: entry.metadata.repositories.map(selectionOf),
});

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** The fields as a save stores them: two forms that differ in spacing only are the same. */
const storedFields = (fields: FeedbackFields): Readonly<Record<FeedbackField, unknown>> => ({
  description: fields.description.trim(),
  kind: fields.kind,
  tags: parseTags(fields.tags),
  details: fields.details.trim(),
  pickup: fields.pickup.marked ? fields.pickup.workflow : null,
  machine: fields.machine.trim(),
  changeId: fields.changeId.trim(),
  harness: fields.harness.trim(),
  agent: fields.agent.trim(),
  sessionName: fields.sessionName.trim(),
  repositories: fields.repositories.map(selectionOf),
});

const withoutEdits = (edits: FeedbackEdits, fields: readonly FeedbackField[]): FeedbackEdits =>
  Object.fromEntries(Object.entries(edits).filter(([field]) => !fields.includes(field as FeedbackField)));

/** The edits that can still be saved: the pickup mark is fixed once the entry is a change. */
const savable = (entry: FeedbackEntryDto, edits: FeedbackEdits): FeedbackEdits =>
  entry.convertedTo === undefined ? edits : withoutEdits(edits, ["pickup"]);

/** What the form shows: the user's edits over the entry as it is now. */
export const formFields = (entry: FeedbackEntryDto, edits: FeedbackEdits): FeedbackFields => ({
  ...entryFields(entry),
  ...Object.fromEntries(
    Object.entries(savable(entry, edits)).map(([field, edit]) => [field, edit.value] as const),
  ),
});

/** The edits after one field was changed in the form. A value the entry has now is no
 * edit, also when it came from elsewhere: typing it accepts it. */
export const editField = <Field extends FeedbackField>(
  entry: FeedbackEntryDto,
  edits: FeedbackEdits,
  field: Field,
  value: FeedbackFields[Field],
): FeedbackEdits => {
  const now = entryFields(entry);
  const base = (edits[field] as Edit<FeedbackFields[Field]> | undefined)?.base ?? now[field];
  const next: FeedbackFields = { ...now, [field]: value };
  // The repository editor sets a spec's fields in any order.
  if (same({ ...next, repositories: next.repositories.map(selectionOf) }, now))
    return withoutEdits(edits, [field]);
  return { ...edits, [field]: { base, value } };
};

/** The fields a save would write: those whose edit says something else than the entry does now. */
export const unsavedFields = (entry: FeedbackEntryDto, edits: FeedbackEdits): readonly FeedbackField[] => {
  const now = storedFields(entryFields(entry));
  const form = storedFields(formFields(entry, edits));
  return FIELDS.filter((field) => edits[field] !== undefined && !same(form[field], now[field]));
};

/** The fields a save would write over a change made elsewhere since the user began editing them. */
export const conflictingFields = (
  entry: FeedbackEntryDto,
  edits: FeedbackEdits,
): readonly FeedbackField[] => {
  const current = entryFields(entry);
  return unsavedFields(entry, edits).filter((field) => !same(edits[field]?.base, current[field]));
};

export const discardEdits = withoutEdits;

/** The update a save sends: the unsaved fields, and nothing about the others. */
export const updateFrom = (entry: FeedbackEntryDto, edits: FeedbackEdits): FeedbackUpdateDto => {
  const unsaved = new Set(unsavedFields(entry, edits));
  const form = formFields(entry, edits);
  const metadata = {
    ...(unsaved.has("machine") ? { machine: form.machine.trim() || null } : {}),
    ...(unsaved.has("changeId") ? { changeId: form.changeId.trim() || null } : {}),
    ...(unsaved.has("harness") ? { harness: form.harness.trim() || null } : {}),
    ...(unsaved.has("agent") ? { agent: form.agent.trim() || null } : {}),
    ...(unsaved.has("sessionName") ? { sessionName: form.sessionName.trim() || null } : {}),
    ...(unsaved.has("repositories") ? { repositories: form.repositories } : {}),
  };
  return {
    ...(unsaved.has("description") ? { description: form.description.trim() } : {}),
    ...(unsaved.has("kind") ? { kind: form.kind } : {}),
    ...(unsaved.has("tags") ? { tags: parseTags(form.tags) } : {}),
    ...(unsaved.has("details") ? { details: form.details.trim() || null } : {}),
    ...(unsaved.has("pickup")
      ? { pickup: form.pickup.marked ? { workflow: form.pickup.workflow } : null }
      : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
};

/** The edits left once `sent` was saved as `saved`: those made while the save was under way, which
 * now start from what it stored. */
export const editsAfterSave = (
  edits: FeedbackEdits,
  sent: FeedbackEdits,
  saved: FeedbackEntryDto,
): FeedbackEdits => {
  const stored = entryFields(saved);
  return Object.fromEntries(
    FIELDS.flatMap((field) => {
      const edit = edits[field];
      if (edit === undefined) return [];
      const before = sent[field];
      if (before === undefined) return [[field, edit] as const];
      return same(edit.value, before.value)
        ? []
        : [[field, { base: stored[field], value: edit.value }] as const];
    }),
  );
};
