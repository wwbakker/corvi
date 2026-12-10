/**
 * Feedback routes: per-workspace entries, their images, and turning an entry into an idea change.
 *
 * Every route resolves the workspace it acts on from `?change=<id>` (the change's workspace, used
 * by agents and the CLI so they never have to know workspace ids) or `?workspace=<id>` (the
 * page's selected workspace, falling back to the first workspace).
 */
import { extname } from "node:path";
import { Effect } from "effect";
import { BadRequestError, NotFoundError, type CorviError } from "@corvi/contracts/errors";
import {
  FeedbackCommentCreateSchema,
  FeedbackConvertBodySchema,
  FeedbackCreateSchema,
  FeedbackKind,
  FeedbackMergeSchema,
  FeedbackSource,
  FeedbackStatus,
  FeedbackUpdateSchema,
  type FeedbackCommentCreateDto,
  type FeedbackEntryDto,
} from "@corvi/contracts/feedback";
import { Schema } from "effect";
import { announce } from "../capabilities/bus.ts";
import { fileResponse } from "../capabilities/files.ts";
import { runRoute } from "../capabilities/effect/run.ts";
import { bodyAs, guard, json, optionalBodyAs, workspaceParam } from "../capabilities/web.ts";
import { readChange } from "../change/server/index.ts";
import { startRequestedAgent } from "../change-workflow/server/agent.ts";
import { workspaceById, workspaceOf } from "../workspace/server/index.ts";
import { convertFeedback } from "./server/convert.ts";
import { resolveMetadata } from "./server/metadata.ts";
import {
  addComment,
  addImageFromPath,
  addUploadedImage,
  createFeedback,
  deleteFeedback,
  imagePath,
  listFeedback,
  mergeFeedback,
  readFeedback,
  removeComment,
  removeImage,
  updateFeedback,
  type FeedbackCommentDraft,
} from "./server/store.ts";

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

const changeParam = (req: Request): string | undefined => {
  const value = new URL(req.url).searchParams.get("change")?.trim();
  return value ? value : undefined;
};

/** The workspace a feedback request acts on: the named change's workspace, or `?workspace=`, or
 * the default workspace. */
const resolveWorkspace = (req: Request): Effect.Effect<string, CorviError> =>
  Effect.gen(function* () {
    const changeId = changeParam(req);
    if (changeId !== undefined) {
      const change = yield* readChange(changeId);
      if (!change) return yield* new NotFoundError({ message: `no such change: ${changeId}` });
      return workspaceOf(change).id;
    }
    return workspaceById(workspaceParam(req)).id;
  });

const decodeStatus = Schema.decodeUnknownOption(FeedbackStatus);
const decodeKind = Schema.decodeUnknownOption(FeedbackKind);
const decodeSource = Schema.decodeUnknownOption(FeedbackSource);

/** Whether the entry says `query` anywhere a person would look for it: its id, statement,
 * details, tags or comments. Case is ignored. */
const entryMatches = (entry: FeedbackEntryDto, query: string): boolean => {
  const needle = query.toLowerCase();
  return [
    entry.id,
    entry.description,
    entry.details ?? "",
    ...entry.tags,
    ...(entry.comments ?? []).map((comment) => comment.text),
  ].some((text) => text.toLowerCase().includes(needle));
};

const filterEntries = (
  req: Request,
  entries: readonly FeedbackEntryDto[],
): Effect.Effect<FeedbackEntryDto[], BadRequestError> =>
  Effect.gen(function* () {
    const params = new URL(req.url).searchParams;
    const rawStatus = params.get("status")?.trim();
    const rawKind = params.get("kind")?.trim();
    const rawTag = params.get("tag")?.trim();
    const rawSource = params.get("source")?.trim();
    const query = params.get("q")?.trim();
    let status: FeedbackStatus | undefined;
    if (rawStatus) {
      const parsed = decodeStatus(rawStatus);
      if (parsed._tag === "None") {
        return yield* new BadRequestError({ message: `unknown status: ${rawStatus}` });
      }
      status = parsed.value;
    }
    let kind: FeedbackKind | undefined;
    if (rawKind) {
      const parsed = decodeKind(rawKind);
      if (parsed._tag === "None") {
        return yield* new BadRequestError({ message: `unknown kind: ${rawKind}` });
      }
      kind = parsed.value;
    }
    let source: FeedbackSource | undefined;
    if (rawSource) {
      const parsed = decodeSource(rawSource);
      if (parsed._tag === "None") {
        return yield* new BadRequestError({ message: `unknown source: ${rawSource}` });
      }
      source = parsed.value;
    }
    return entries.filter((entry) => {
      if (status !== undefined && entry.status !== status) return false;
      if (kind !== undefined && entry.kind !== kind) return false;
      if (source !== undefined && entry.source !== source) return false;
      if (rawTag && !entry.tags.includes(rawTag)) return false;
      if (query && !entryMatches(entry, query)) return false;
      return true;
    });
  });

const decodeSegment = (raw: string): Effect.Effect<string, BadRequestError> => {
  try {
    return Effect.succeed(decodeURIComponent(raw));
  } catch {
    return Effect.fail(new BadRequestError({ message: `invalid path segment: ${raw}` }));
  }
};

/** A comment as the store takes it. The agent is named as its pane's reporter says it; a person's
 * comment names no one. */
const commentDraft = (workspace: string, body: FeedbackCommentCreateDto): FeedbackCommentDraft => {
  const agent = body.session ? resolveMetadata({ workspace, session: body.session }).agent : undefined;
  return {
    text: body.text,
    source: body.source ?? "user",
    ...(agent === undefined ? {} : { agent }),
  };
};

export const feedbackRoutes = guard({
  "/api/feedback": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const all = yield* listFeedback(workspace);
          const entries = yield* filterEntries(req, all);
          return json({ entries });
        }),
      ),
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const body = yield* bodyAs(req, FeedbackCreateSchema);
          const changeId = body.change?.trim() || changeParam(req);
          const change = changeId ? yield* readChange(changeId) : null;
          if (changeId && !change) {
            return yield* new NotFoundError({ message: `no such change: ${changeId}` });
          }
          const explicitWorkspace = workspaceParam(req);
          const workspace = explicitWorkspace
            ? workspaceById(explicitWorkspace).id
            : change
              ? workspaceOf(change).id
              : workspaceById(undefined).id;
          const metadata = resolveMetadata({
            workspace,
            ...(change ? { change } : {}),
            ...(body.session ? { session: body.session } : {}),
          });
          let entry = yield* createFeedback({
            description: body.description,
            source: body.source ?? "user",
            ...(body.kind ? { kind: body.kind } : {}),
            ...(body.details !== undefined ? { details: body.details } : {}),
            ...(body.tags ? { tags: body.tags } : {}),
            metadata: body.repositories ? { ...metadata, repositories: body.repositories } : metadata,
          });
          if (body.imagePaths?.length) {
            const attached = yield* Effect.gen(function* () {
              let current = entry;
              for (const path of body.imagePaths!) {
                current = yield* addImageFromPath(workspace, current.id, path);
              }
              return current;
            }).pipe(Effect.tapError(() => deleteFeedback(workspace, entry.id).pipe(Effect.ignore)));
            entry = attached;
          }
          yield* Effect.sync(() => announce("feedback"));
          return json(entry, 201);
        }),
      ),
  },

  "/api/feedback/:id": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          return json(yield* readFeedback(workspace, req.params.id));
        }),
      ),
    PATCH: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const body = yield* bodyAs(req, FeedbackUpdateSchema);
          const { note, ...edit } = body;
          const entry = yield* updateFeedback(workspace, req.params.id, {
            ...edit,
            ...(note === undefined ? {} : { note: commentDraft(workspace, note) }),
          });
          yield* Effect.sync(() => announce("feedback"));
          return json(entry);
        }),
      ),
    DELETE: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          yield* deleteFeedback(workspace, req.params.id);
          yield* Effect.sync(() => announce("feedback"));
          return json({ deleted: req.params.id });
        }),
      ),
  },

  "/api/feedback/:id/convert": {
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          // No body is a plain convert, as it was before an agent could be asked for.
          const body = yield* optionalBodyAs(req, FeedbackConvertBodySchema);
          const converted = yield* convertFeedback(workspace, req.params.id);
          if (body.startAgent !== true) return json(converted, 201);
          // The user asked for the agent: theirs, not the orchestrator's, so it takes no slot.
          const change = yield* readChange(converted.changeId).pipe(Effect.orElseSucceed(() => null));
          const agentProblem =
            change === null ? `the change ${converted.changeId} is gone` : yield* startRequestedAgent(change);
          return json(
            {
              ...converted,
              agentStarted: agentProblem === undefined,
              ...(agentProblem === undefined ? {} : { agentProblem }),
            },
            201,
          );
        }),
      ),
  },

  "/api/feedback/:id/merge": {
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const body = yield* bodyAs(req, FeedbackMergeSchema);
          const result = yield* mergeFeedback(workspace, req.params.id, body.sources);
          yield* Effect.sync(() => announce("feedback"));
          return json(result);
        }),
      ),
  },

  "/api/feedback/:id/comments": {
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const body = yield* bodyAs(req, FeedbackCommentCreateSchema);
          const entry = yield* addComment(workspace, req.params.id, commentDraft(workspace, body));
          yield* Effect.sync(() => announce("feedback"));
          return json(entry, 201);
        }),
      ),
  },

  "/api/feedback/:id/comments/:comment": {
    DELETE: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const comment = yield* decodeSegment(req.params.comment);
          const entry = yield* removeComment(workspace, req.params.id, comment);
          yield* Effect.sync(() => announce("feedback"));
          return json(entry);
        }),
      ),
  },

  "/api/feedback/:id/images": {
    POST: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const name = new URL(req.url).searchParams.get("name") ?? "";
          const entry = yield* addUploadedImage(workspace, req.params.id, name, req.body);
          yield* Effect.sync(() => announce("feedback"));
          return json(entry, 201);
        }),
      ),
  },

  "/api/feedback/:id/images/:name": {
    GET: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const name = yield* decodeSegment(req.params.name);
          const path = yield* imagePath(workspace, req.params.id, name);
          const contentType = IMAGE_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
          const response = yield* Effect.tryPromise({
            try: () =>
              fileResponse(path, {
                "content-type": contentType,
                "x-content-type-options": "nosniff",
                "content-security-policy": "default-src 'none'",
              }),
            catch: () => new NotFoundError({ message: `feedback ${req.params.id} image ${name} is missing` }),
          });
          if (!response) {
            return yield* new NotFoundError({
              message: `feedback ${req.params.id} image ${name} is missing`,
            });
          }
          return response;
        }),
      ),
    DELETE: (req) =>
      runRoute(
        Effect.gen(function* () {
          const workspace = yield* resolveWorkspace(req);
          const name = yield* decodeSegment(req.params.name);
          const entry = yield* removeImage(workspace, req.params.id, name);
          yield* Effect.sync(() => announce("feedback"));
          return json(entry);
        }),
      ),
  },
});
