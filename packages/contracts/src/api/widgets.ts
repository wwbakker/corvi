/** Dashboard widget and operation-progress wire schemas. */
import { Schema } from "effect";
import { WidgetStateSchema, type WidgetStateDto } from "./changes.ts";

// --- One card's widget, and the completion's state -------------------------------------------------

/** One action a widget row offers; `arg` travels back to the integration. */
export const WidgetActionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  arg: Schema.optional(Schema.String),
  confirm: Schema.optional(Schema.String),
});
export type WidgetActionDto = typeof WidgetActionSchema.Type;

/** One row inside a widget: a repository, a pull request, a build, with nested rows. Declared as
 * an interface because the schema is recursive (children are rows too). */
export interface WidgetItemDto {
  label: string;
  detail?: string;
  detailTone?: WidgetStateDto;
  url?: string;
  state?: WidgetStateDto;
  actions?: WidgetActionDto[];
  menu?: WidgetActionDto[];
  progress?: { startedAt: string; expectedMs?: number };
  at?: string;
  children?: WidgetItemDto[];
}

export const WidgetItemSchema: Schema.Codec<WidgetItemDto> = Schema.suspend((): Schema.Codec<WidgetItemDto> =>
  Schema.Struct({
    label: Schema.String,
    detail: Schema.optional(Schema.String),
    detailTone: Schema.optional(WidgetStateSchema),
    url: Schema.optional(Schema.String),
    state: Schema.optional(WidgetStateSchema),
    actions: Schema.optional(Schema.mutable(Schema.Array(WidgetActionSchema))),
    menu: Schema.optional(Schema.mutable(Schema.Array(WidgetActionSchema))),
    progress: Schema.optional(
      Schema.Struct({ startedAt: Schema.String, expectedMs: Schema.optional(Schema.Number) }),
    ),
    at: Schema.optional(Schema.String),
    children: Schema.optional(Schema.mutable(Schema.Array(WidgetItemSchema))),
  }),
);

/** What one integration reports about one change, as the dashboard renders it. */
export const WidgetSchema = Schema.Struct({
  integration: Schema.String,
  title: Schema.String,
  state: WidgetStateSchema,
  summary: Schema.String,
  items: Schema.mutable(Schema.Array(WidgetItemSchema)),
});
export type WidgetDto = typeof WidgetSchema.Type;

export const RepoItemsSchema = Schema.Struct({
  items: Schema.mutable(Schema.Array(WidgetItemSchema)),
});
export type RepoItemsDto = typeof RepoItemsSchema.Type;

/** One step of an operation that can stop half way, as the journal writes it while it runs. */
export const OperationStepSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  state: Schema.Literals(["waiting", "running", "done", "failed"]),
  detail: Schema.optional(Schema.String),
});
export type OperationStepDto = typeof OperationStepSchema.Type;

/** What an operation that can stop half way did: the steps it planned and where it stopped. The
 * one journal shape — a completion and an app update both write one. */
export const OperationProgressSchema = Schema.Struct({
  startedAt: Schema.String,
  finishedAt: Schema.optional(Schema.String),
  steps: Schema.mutable(Schema.Array(OperationStepSchema)),
  error: Schema.optional(Schema.String),
});
export type OperationProgressDto = typeof OperationProgressSchema.Type;

/** A completion's journal: the shared operation shape, plus the mode it ran in and what it
 * overrode. */
export const CompletionProgressSchema = Schema.fieldsAssign({
  forced: Schema.optional(Schema.Boolean),
  overridden: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
})(OperationProgressSchema);
export type CompletionProgressDto = typeof CompletionProgressSchema.Type;
