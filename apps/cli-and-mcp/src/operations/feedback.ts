/** Feedback entries for a workspace: create, list, read, edit, comment on, change status, merge,
 * delete, and turn into an idea change. The workspace is the change's own, the orchestrator's or the project's; with none
 * of them there is no workspace to act in — feedback is only accepted inside Corvi. */
import { resolve } from "node:path";
import { Schema } from "effect";

import {
  FeedbackKind,
  FeedbackSource,
  FeedbackStatus,
  type FeedbackEntryDto,
  type FeedbackSessionDto,
} from "@corvi/contracts/feedback";

import type { FeedbackTarget } from "@corvi/client";

import { CliFailure, EXIT } from "../errors.ts";
import { done } from "./shared.ts";
import { operation, type OperationContext } from "./types.ts";

/** Whose feedback an operation reaches: the workspace of the change in scope, or the
 * orchestrator's or the project's own workspace. */
const feedbackTarget = (context: Pick<OperationContext, "role" | "surface">): FeedbackTarget => {
  switch (context.role.role) {
    case "change":
      return { change: context.role.changeId };
    case "orchestrator":
    case "project":
      return { workspace: context.role.workspace };
    case "none":
      throw new CliFailure(
        `no change given — pass ${context.surface.change}, or run inside a change directory`,
        EXIT.usage,
      );
  }
};

const sessionFrom = (env: Readonly<Record<string, string | undefined>>): FeedbackSessionDto | undefined => {
  const sessionId = env.CORVI_SESSION_ID;
  const raw = env.CORVI_SESSION_INCARNATION;
  const incarnation = raw === undefined ? NaN : Number(raw);
  if (!sessionId || !Number.isInteger(incarnation) || incarnation < 0) return undefined;
  return { sessionId, incarnation };
};

const summaryLine = (entry: FeedbackEntryDto): string => {
  const tags = entry.tags.length ? ` [${entry.tags.join(", ")}]` : "";
  const converted = entry.convertedTo
    ? ` -> ${entry.convertedTo}`
    : entry.mergedInto
      ? ` (merged into ${entry.mergedInto})`
      : "";
  return `${entry.id}\t${entry.status}\t${entry.kind}\t${entry.source}\t${entry.description}${tags}${converted}`;
};

const formatEntry = (entry: FeedbackEntryDto): string => {
  const meta = entry.metadata;
  const lines = [`${entry.id} (${entry.kind}, ${entry.status}, ${entry.source})`, entry.description];
  if (entry.details) lines.push("", entry.details);
  if (entry.tags.length) lines.push("", `tags: ${entry.tags.join(", ")}`);
  const context = [
    `workspace=${meta.workspace}`,
    meta.machine ? `machine=${meta.machine}` : undefined,
    meta.changeId ? `change=${meta.changeId}` : undefined,
    meta.repositories.length
      ? `repositories=${meta.repositories.map((spec) => spec.path).join(",")}`
      : undefined,
    meta.harness ? `harness=${meta.harness}` : undefined,
    meta.agent ? `agent=${meta.agent}` : undefined,
    meta.sessionName ? `session=${meta.sessionName}` : undefined,
  ].filter((part): part is string => part !== undefined);
  lines.push("", `context: ${context.join(" ")}`);
  if (entry.images.length) lines.push(`images: ${entry.images.join(", ")}`);
  if (entry.convertedTo) lines.push(`converted to: ${entry.convertedTo}`);
  if (entry.mergedInto) lines.push(`merged into: ${entry.mergedInto}`);
  const comments = entry.comments ?? [];
  if (comments.length) {
    lines.push("", "comments:");
    for (const comment of comments) {
      const marked = comment.status ? `, marked ${comment.status}` : "";
      lines.push(
        `- ${comment.id} ${comment.agent ?? comment.source}, ${comment.createdAt}${marked}: ${comment.text}`,
      );
    }
  }
  return lines.join("\n");
};

export const feedbackCreate = operation({
  name: "feedback.create",
  cliPath: ["feedback", "create"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "log an issue, improvement or idea for this workspace",
  scope: "change",
  parameters: Schema.Struct({
    description: Schema.NonEmptyString.annotate({ description: "a short statement of the issue or idea" }),
    kind: Schema.optionalKey(FeedbackKind).annotate({
      description: "issue, improvement or idea (default: issue)",
    }),
    details: Schema.optionalKey(Schema.String).annotate({
      description: "optional Markdown: examples, failing commands, error output or snippets",
    }),
    tags: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "optional free-form tags",
    }),
    images: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "optional local file paths of screenshots or images to copy in",
    }),
  }),
  cli: { positionals: ["description"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const session = sessionFrom(context.env);
    const imagePaths = params.images?.map((path) => resolve(context.cwd, path));
    const entry = await context.client.feedback.create(
      {
        description: params.description,
        source: "agent",
        // A change's agent writes from its change, which fills the entry's context in; the
        // orchestrator and a project's agent write for their workspace and from no change.
        ...(context.role.role === "change" ? { change: context.role.changeId } : {}),
        ...(params.kind === undefined ? {} : { kind: params.kind }),
        ...(params.details === undefined ? {} : { details: params.details }),
        ...(params.tags === undefined ? {} : { tags: params.tags }),
        ...(session === undefined ? {} : { session }),
        ...(imagePaths === undefined ? {} : { imagePaths }),
      },
      target,
    );
    return done(entry, `created feedback ${entry.id} (${entry.kind})`);
  },
});

export const feedbackList = operation({
  name: "feedback.list",
  cliPath: ["feedback", "list"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "list feedback entries in this workspace, newest first",
  scope: "change",
  parameters: Schema.Struct({
    status: Schema.optionalKey(FeedbackStatus).annotate({
      description: "filter by status: open, done or dismissed",
    }),
    kind: Schema.optionalKey(FeedbackKind).annotate({
      description: "filter by kind: issue, improvement or idea",
    }),
    tag: Schema.optionalKey(Schema.String).annotate({
      description: "filter to entries carrying this tag",
    }),
    source: Schema.optionalKey(FeedbackSource).annotate({
      description: "filter by who wrote it: agent or user",
    }),
    search: Schema.optionalKey(Schema.String).annotate({
      description:
        "filter to entries that say this text (case ignored) in their id, description, details, tags or comments",
    }),
  }),
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const { entries } = await context.client.feedback.list(target, {
      ...(params.status === undefined ? {} : { status: params.status }),
      ...(params.kind === undefined ? {} : { kind: params.kind }),
      ...(params.tag === undefined ? {} : { tag: params.tag }),
      ...(params.source === undefined ? {} : { source: params.source }),
      ...(params.search === undefined ? {} : { q: params.search }),
    });
    return done(entries, entries.length ? entries.map(summaryLine).join("\n") : "no feedback entries");
  },
});

export const feedbackGet = operation({
  name: "feedback.get",
  cliPath: ["feedback", "get"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "show one feedback entry in full",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const entry = await context.client.feedback.get(params.id, target);
    return done(entry, formatEntry(entry));
  },
});

export const feedbackUpdate = operation({
  name: "feedback.update",
  cliPath: ["feedback", "update"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "edit a feedback entry's description, kind, details or tags",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
    description: Schema.optionalKey(Schema.String).annotate({ description: "the updated short statement" }),
    kind: Schema.optionalKey(FeedbackKind).annotate({ description: "issue, improvement or idea" }),
    details: Schema.optionalKey(Schema.String).annotate({
      description: "the updated Markdown details (empty string clears)",
    }),
    tags: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "the updated list of tags",
    }),
  }),
  cli: { positionals: ["id"] },
  check: (params, name) =>
    params.description === undefined &&
    params.kind === undefined &&
    params.details === undefined &&
    params.tags === undefined
      ? `nothing to update — pass at least one of ${name("description")}, ${name("kind")}, ${name("details")} or ${name("tags")}`
      : undefined,
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const entry = await context.client.feedback.update(
      params.id,
      {
        ...(params.description === undefined ? {} : { description: params.description }),
        ...(params.kind === undefined ? {} : { kind: params.kind }),
        ...(params.details === undefined ? {} : { details: params.details === "" ? null : params.details }),
        ...(params.tags === undefined ? {} : { tags: params.tags }),
      },
      target,
    );
    return done(entry, `updated feedback ${entry.id}`);
  },
});

export const feedbackComment = operation({
  name: "feedback.comment",
  cliPath: ["feedback", "comment"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "add a comment to a feedback entry: what you found, why it waits, a reply",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
    text: Schema.NonEmptyString.annotate({ description: "the comment" }),
  }),
  cli: { positionals: ["id", "text"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const session = sessionFrom(context.env);
    const entry = await context.client.feedback.comment(
      params.id,
      { text: params.text, source: "agent", ...(session === undefined ? {} : { session }) },
      target,
    );
    return done(entry, `commented on feedback ${entry.id}`);
  },
});

export const feedbackMerge = operation({
  name: "feedback.merge",
  cliPath: ["feedback", "merge"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary:
    "merge entries into one: the target takes in their details, tags, repositories, images and comments, and they become done",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the entry to merge into, which stays" }),
    sources: Schema.Array(Schema.NonEmptyString).annotate({
      description: "the ids of the entries to merge into it, in the order it takes them in",
    }),
  }),
  cli: { positionals: ["id", "sources"] },
  check: (params, name) =>
    params.sources.length === 0 ? `feedback merge needs at least one entry in ${name("sources")}` : undefined,
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const result = await context.client.feedback.merge(params.id, params.sources, target);
    return done(result, `merged ${result.merged.join(", ")} into ${result.entry.id}`);
  },
});

export const feedbackSetStatus = operation({
  name: "feedback.set-status",
  cliPath: ["feedback", "set-status"],
  audience: { agent: "feedback", orchestrator: true, project: true },
  summary: "change a feedback entry's status (open, done or dismissed), with an optional note saying why",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
    status: FeedbackStatus.annotate({ description: "the new status: open, done or dismissed" }),
    note: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description: "why: kept as a comment on the entry that names the new status",
    }),
  }),
  cli: { positionals: ["id", "status"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const session = sessionFrom(context.env);
    const entry = await context.client.feedback.update(
      params.id,
      {
        status: params.status,
        ...(params.note === undefined
          ? {}
          : {
              note: {
                text: params.note,
                source: "agent" as const,
                ...(session === undefined ? {} : { session }),
              },
            }),
      },
      target,
    );
    return done(entry, `${entry.id}: ${entry.status}`);
  },
});

export const feedbackDelete = operation({
  name: "feedback.delete",
  cliPath: ["feedback", "delete"],
  audience: { agent: "feedback", orchestrator: false, project: true },
  summary: "permanently delete a feedback entry and its images",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const result = await context.client.feedback.delete(params.id, target);
    return done(result, `deleted feedback ${result.deleted}`);
  },
});

export const feedbackConvert = operation({
  name: "feedback.convert",
  cliPath: ["feedback", "convert"],
  audience: { agent: "feedback", orchestrator: false, project: true },
  summary: "turn a feedback entry into an idea change and mark it done",
  scope: "change",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the feedback entry's id" }),
    startAgent: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true to start an agent in the new change on its workflow",
    }),
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const target = feedbackTarget(context);
    const result = await context.client.feedback.convert(
      params.id,
      params.startAgent === true ? { startAgent: true } : {},
      target,
    );
    return done(
      result,
      [
        `converted ${params.id} to change ${result.changeId}`,
        ...(result.workflowProblem === undefined ? [] : [`it has no workflow: ${result.workflowProblem}`]),
        ...(result.agentStarted === true
          ? ["an agent starts on the workflow once the change is set up"]
          : []),
        ...(result.agentProblem === undefined ? [] : [`agent not started: ${result.agentProblem}`]),
      ].join("\n"),
    );
  },
});

export const FEEDBACK_OPERATIONS = [
  feedbackCreate,
  feedbackList,
  feedbackGet,
  feedbackUpdate,
  feedbackComment,
  feedbackSetStatus,
  feedbackMerge,
  feedbackDelete,
  feedbackConvert,
] as const;
