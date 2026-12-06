/** The questions file's own shape (`<change>/questions.json`): the change's questions as the wire
 * carries them, and its agent's inbox as only the file holds it. */
import { Schema } from "effect";

import { InboxItemKind, QuestionSchema } from "@corvi/contracts/questions";

/** An inbox item as the file holds it: the question by its number, when it was read, and when
 * its asker's pane was told there is something to read. */
export const StoredInboxItemSchema = Schema.Struct({
  id: Schema.Number,
  kind: InboxItemKind,
  questionId: Schema.Number,
  createdAt: Schema.String,
  readAt: Schema.optionalKey(Schema.String),
  notifiedAt: Schema.optionalKey(Schema.String),
});
export type StoredInboxItem = typeof StoredInboxItemSchema.Type;

export const QuestionsFileSchema = Schema.Struct({
  questions: Schema.Array(QuestionSchema),
  inbox: Schema.Array(StoredInboxItemSchema),
});
export type QuestionsFile = typeof QuestionsFileSchema.Type;
