/** Whether someone is at Corvi: its pages say when they are used, so that a phone can stay silent. */
import { Schema } from "effect";

/** `POST /api/desk`, while a page is used and when it stops being the window in use. */
export const DeskReportSchema = Schema.Struct({
  /** The page's own id: a page that is left says nothing about another one that is used. */
  page: Schema.String,
  /** False when another window took over. */
  using: Schema.Boolean,
});
export type DeskReportDto = typeof DeskReportSchema.Type;

/** A page in use reports at most this often, well within what counts as away. */
export const DESK_REPORT_EVERY_MS = 20_000;
