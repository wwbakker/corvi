import { expect, test } from "bun:test";
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import {
  conflictingFields,
  discardEdits,
  editField,
  editsAfterSave,
  formFields,
  unsavedFields,
  updateFrom,
} from "../src/feedback/edits.ts";

const entry: FeedbackEntryDto = {
  id: "20261201-100000-demo",
  kind: "issue",
  status: "open",
  source: "agent",
  description: "Search is slow",
  details: "On big lists",
  tags: ["ui", "search"],
  images: [],
  metadata: {
    workspace: "default",
    machine: "laptop",
    agent: "claude",
    repositories: [{ path: "/repos/demo", location: "new", branch: { kind: "change" } }],
  },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

test("a save sends the edited fields only, each metadata field on its own", () => {
  expect(updateFrom(entry, {})).toEqual({});
  const described = editField(entry, {}, "description", " Search is very slow ");
  expect(updateFrom(entry, described)).toEqual({ description: "Search is very slow" });
  const both = editField(entry, described, "machine", "desktop");
  expect(updateFrom(entry, both)).toEqual({
    description: "Search is very slow",
    metadata: { machine: "desktop" },
  });
});

test("an emptied optional field is cleared", () => {
  const edits = editField(entry, editField(entry, {}, "details", " "), "agent", "");
  expect(updateFrom(entry, edits)).toEqual({ details: null, metadata: { agent: null } });
});

test("putting a value back, or changing its spacing only, leaves nothing to save", () => {
  const edited = editField(entry, {}, "kind", "idea");
  expect(editField(entry, edited, "kind", "issue")).toEqual({});
  const spaced = editField(entry, {}, "tags", "ui,search, ");
  // The form keeps what was typed all the same.
  expect(formFields(entry, spaced).tags).toBe("ui,search, ");
  expect(unsavedFields(entry, spaced)).toEqual([]);
});

test("a repository's setting put back leaves no edit, in whatever order its fields were set", () => {
  const demo = { path: "/repos/demo", location: "new", branch: { kind: "change" } } as const;
  const based: FeedbackEntryDto = {
    ...entry,
    metadata: { ...entry.metadata, repositories: [{ ...demo, base: "main", target: "main" }] },
  };
  const moved = editField(based, {}, "repositories", [{ ...demo, target: "main", base: "next" }]);
  expect(unsavedFields(based, moved)).toEqual(["repositories"]);
  expect(editField(based, moved, "repositories", [{ ...demo, target: "main", base: "main" }])).toEqual({});
});

test("an edit made elsewhere shows in the fields the user left alone, and a save keeps it", () => {
  const edits = editField(entry, {}, "description", "Mine");
  const now: FeedbackEntryDto = {
    ...entry,
    kind: "improvement",
    details: "Theirs",
    metadata: { ...entry.metadata, machine: "server" },
  };
  expect(formFields(now, edits)).toMatchObject({
    description: "Mine",
    kind: "improvement",
    details: "Theirs",
    machine: "server",
  });
  expect(conflictingFields(now, edits)).toEqual([]);
  expect(updateFrom(now, edits)).toEqual({ description: "Mine" });
});

test("a field changed on both sides conflicts until the edit is discarded or says the same", () => {
  const edits = editField(entry, editField(entry, {}, "description", "Mine"), "kind", "idea");
  const now: FeedbackEntryDto = { ...entry, description: "Theirs" };
  expect(conflictingFields(now, edits)).toEqual(["description"]);
  expect(updateFrom(now, edits)).toEqual({ description: "Mine", kind: "idea" });

  const discarded = discardEdits(edits, conflictingFields(now, edits));
  expect(formFields(now, discarded)).toMatchObject({ description: "Theirs", kind: "idea" });
  expect(updateFrom(now, discarded)).toEqual({ kind: "idea" });

  // Typing the other value accepts it: the field follows the entry again.
  const accepted = editField(now, edits, "description", "Theirs");
  const later: FeedbackEntryDto = { ...now, description: "Theirs, later" };
  expect(formFields(later, accepted).description).toBe("Theirs, later");
  expect(conflictingFields(later, accepted)).toEqual([]);
  // Typing the value the edit began from is still a choice against the other one, not a retreat.
  expect(conflictingFields(now, editField(now, edits, "description", entry.description))).toEqual([
    "description",
  ]);
});

test("the pickup mark is sent when it changes, and never once the entry is a change", () => {
  const marked = editField(entry, {}, "pickup", { marked: true, workflow: "workspace:feature" });
  expect(updateFrom(entry, marked)).toEqual({ pickup: { workflow: "workspace:feature" } });
  const queued: FeedbackEntryDto = { ...entry, pickup: { workflow: "workspace:feature" } };
  expect(updateFrom(queued, marked)).toEqual({});
  const unmarked = editField(queued, {}, "pickup", { marked: false, workflow: "workspace:feature" });
  expect(updateFrom(queued, unmarked)).toEqual({ pickup: null });

  const converted: FeedbackEntryDto = { ...entry, status: "done", convertedTo: "demo-change" };
  expect(formFields(converted, marked).pickup.marked).toBe(false);
  expect(updateFrom(converted, marked)).toEqual({});
});

test("what is typed while a save is under way stays an edit, based on what was saved", () => {
  const sent = editField(entry, editField(entry, {}, "description", "Mine"), "kind", "idea");
  const saved: FeedbackEntryDto = { ...entry, description: "Mine", kind: "idea" };
  expect(editsAfterSave(sent, sent, saved)).toEqual({});
  // An edit of the spacing only had nothing to send; the save tidies it away with the rest.
  const spaced = editField(entry, sent, "tags", "ui,search, ");
  expect(editsAfterSave(spaced, spaced, saved)).toEqual({});

  const typedOn = editField(entry, editField(entry, sent, "description", "Mine too"), "agent", "pi");
  const left = editsAfterSave(typedOn, sent, saved);
  expect(updateFrom(saved, left)).toEqual({ description: "Mine too", metadata: { agent: "pi" } });
  expect(conflictingFields(saved, left)).toEqual([]);
});
