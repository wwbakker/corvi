/** What several operations share: outcomes, the change in scope, the force question, and the
 * profile-file operations that actions, subagents and harnesses each have. */
import { Schema } from "effect";

import { ClientError } from "@corvi/client";
import type { FileOperations } from "@corvi/client/files";
import type {
  ProfileFileDto,
  ProfileFilesResponseDto,
  ProfileRepositoryFilesResponseDto,
} from "@corvi/contracts/profile-files";
import { ChangeId } from "@corvi/contracts/changes";

import { CliFailure, EXIT } from "../errors.ts";
import {
  operation,
  type AnyOperation,
  type NonOrchestratorToolGroup,
  type OperationContext,
  type Outcome,
  type Surface,
} from "./types.ts";

/** A successful outcome. */
export const done = (value: unknown, human: string, exitCode: number = EXIT.ok): Outcome => ({
  value,
  human,
  exitCode,
});

/** What ended a terminal session, to follow when it did: ` (signal 9)`, ` (exit code 1)`, or nothing
 * when the host did not keep it. The host records signal 0 for a session that ended by itself. */
export const endCause = (ended: { readonly exitCode?: number; readonly signal?: number }): string =>
  ended.signal !== undefined && ended.signal !== 0
    ? ` (signal ${ended.signal})`
    : ended.exitCode !== undefined
      ? ` (exit code ${ended.exitCode})`
      : "";

/** Sleep `ms`, or less when `signal` aborts first. */
export const pause = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/** The pauses between the tries of a request that cannot reach the server: quick at first, for a
 * server that is restarting, then every few seconds. */
const UNREACHABLE_PAUSES_MS = [500, 1000, 2000, 5000] as const;

/** A read that waits, asked again while it reaches no server (a restart, a moment of overload)
 * until `deadline` (on `performance.now()`'s clock): what an await answers once the server is back.
 * A refusal is an answer and ends it at once; a cancelled call (`context.signal`) ends on the
 * request's own error; a server still out of reach at the deadline ends it on `unreachable`, given
 * how long it was out of reach. Only for reads: a write asked twice may land twice. */
export const untilAnswered = async <A>(
  context: Pick<OperationContext, "signal">,
  deadline: number,
  ask: () => Promise<A>,
  unreachable: (unreachableMs: number) => Error,
): Promise<A> => {
  const since = performance.now();
  const cancelled = (): boolean => context.signal?.aborted === true;
  for (let tries = 0; ; tries++) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof ClientError) || error.status !== undefined || cancelled()) throw error;
      const left = deadline - performance.now();
      if (left <= 0) throw unreachable(performance.now() - since);
      await pause(
        Math.min(UNREACHABLE_PAUSES_MS[Math.min(tries, UNREACHABLE_PAUSES_MS.length - 1)] ?? 0, left),
        context.signal,
      );
      if (cancelled()) throw error;
    }
  }
};

/** The change an operation acts on. The surfaces resolve it before running a change-scoped
 * operation, so a missing one is the caller's usage mistake, stated the same everywhere. */
export const inChange = (context: Pick<OperationContext, "role" | "surface">): ChangeId => {
  if (context.role.role !== "change") {
    throw new CliFailure(
      context.role.role === "orchestrator"
        ? `no change given — pass ${context.surface.change}: the orchestrator's pane belongs to no change`
        : `no change given — pass ${context.surface.change}, or run inside a change directory`,
      EXIT.usage,
    );
  }
  return ChangeId.make(context.role.changeId);
};

/** A 409 that asks for `force` becomes a refusal saying what would be discarded and how to go
 * ahead, as the caller's surface spells it; any other error is left alone (undefined). */
export const forceRefusal = (error: unknown, surface: Surface): CliFailure | undefined => {
  if (!(error instanceof ClientError) || error.status !== 409) return undefined;
  const body = error.body as { needsForce?: unknown; reasons?: unknown } | undefined;
  if (!Array.isArray(body?.needsForce) || body.needsForce.length === 0) return undefined;
  const reasons = Array.isArray(body.reasons)
    ? body.reasons.flatMap((reason: unknown) => {
        const { repository, text } = (reason ?? {}) as { repository?: unknown; text?: unknown };
        if (typeof text !== "string") return [];
        return [typeof repository === "string" && repository ? `${repository}: ${text}` : text];
      })
    : [];
  const what = reasons.length
    ? reasons.join("; ")
    : `${body.needsForce.join(", ")} would discard work nobody else has`;
  return new CliFailure(`${what} — rerun with ${surface.enabled("force")} to discard it`, EXIT.refused);
};

/** A profile file's key as the listings print it: `scope:[origin:]id`. */
export const fileKey = (file: {
  readonly scope: string;
  readonly workspace?: string;
  readonly repository?: string;
  readonly id: string;
}): string => {
  const origin = file.repository ?? file.workspace;
  return `${file.scope}:${origin === undefined ? "" : `${origin}:`}${file.id}`;
};

// --- Profile files: write and delete, for actions, subagents and harnesses ----------------------

/** The part of a client namespace the profile-file operations use. */
export type ProfileFileApi = Pick<
  FileOperations<ProfileFilesResponseDto, ProfileRepositoryFilesResponseDto>,
  "writeFile" | "deleteFile" | "writeRepositoryFile" | "deleteRepositoryFile"
>;

const fileId = (extension: string): Schema.NonEmptyString =>
  Schema.NonEmptyString.annotate({ description: `the file's id (its name without ${extension})` });

const FileLocation = {
  id: fileId(".md"),
  scope: Schema.Literals(["global", "workspace", "repository"]).annotate({
    description: "where the file lives: global, workspace (with workspace) or repository (with repository)",
  }),
  workspace: Schema.optionalKey(Schema.String).annotate({
    description: "the workspace's id, with scope workspace",
  }),
  repository: Schema.optionalKey(Schema.String).annotate({
    description: "the change repository's name, with scope repository",
  }),
};
type FileLocation = {
  readonly id: string;
  readonly scope: "global" | "workspace" | "repository";
  readonly workspace?: string;
  readonly repository?: string;
};

/** Which origin each scope takes: a repository file names its checkout, a workspace file its
 * workspace, a global file neither. */
const checkLocation = (params: FileLocation, name: (key: string) => string): string | undefined => {
  const scope = name("scope");
  if (params.scope === "repository") {
    if (params.repository === undefined || params.repository === "") {
      return `${scope} repository needs ${name("repository")} <name>`;
    }
    if (params.workspace !== undefined) return `${name("workspace")} only goes with ${scope} workspace`;
    return undefined;
  }
  if (params.repository !== undefined) return `${name("repository")} only goes with ${scope} repository`;
  if (params.scope === "workspace" && (params.workspace === undefined || params.workspace === "")) {
    return `${scope} workspace needs ${name("workspace")} <id>`;
  }
  if (params.scope === "global" && params.workspace !== undefined) {
    return `${name("workspace")} only goes with ${scope} workspace`;
  }
  return undefined;
};

/** The location as the outcome reports it: the fields the caller named, nothing else. */
const located = (params: FileLocation): FileLocation =>
  params.scope === "repository"
    ? { scope: "repository", repository: params.repository!, id: params.id }
    : {
        scope: params.scope,
        ...(params.workspace === undefined ? {} : { workspace: params.workspace }),
        id: params.id,
      };

/** The write and delete operations for one family of profile files. `noun` is how messages name
 * the file ("profile", "harness profile"). */
export const profileFileOperations = (options: {
  readonly family: "action" | "subagent" | "harness" | "workflow-templates" | "workflow-steps";
  readonly noun: string;
  readonly tool: NonOrchestratorToolGroup;
  readonly api: (context: OperationContext) => ProfileFileApi;
  /** The operations' name prefix and CLI words, when they are not `<family>.profile` and
   * `<family> profile`: the workflow files live under `setup workflow-templates`. */
  readonly prefix?: string;
  readonly path?: readonly string[];
  /** What the written text is, when it is not Markdown with frontmatter. */
  readonly contentDescription?: string;
  /** The files' extension, when it is not `.md`. */
  readonly extension?: string;
}): readonly [AnyOperation, AnyOperation] => {
  const location =
    options.extension === undefined ? FileLocation : { ...FileLocation, id: fileId(options.extension) };
  const path = options.path ?? ([options.family, "profile"] as const);
  const prefix = options.prefix ?? `${options.family}.profile`;
  const write = operation({
    name: `${prefix}.write`,
    cliPath: [...path, "write"],
    audience: { agent: options.tool },
    summary: `add or replace a ${options.noun} file`,
    scope: "change",
    parameters: Schema.Struct({
      ...location,
      content: Schema.String.annotate({
        description: options.contentDescription ?? "the whole file: frontmatter and body",
      }),
    }),
    cli: { positionals: ["id"], text: "content" },
    check: (params, name) =>
      checkLocation(params, name) ??
      (params.content.trim() === "" ? `${options.noun} write needs the file's text` : undefined),
    run: async (context, params) => {
      const api = options.api(context);
      const at = located(params);
      // The file as the server lists it after the write, reported the same for every scope. Its
      // warnings (a workflow template has them) are said now, not when a change copies it.
      const wrote = (written: ProfileFileDto | undefined): Outcome => {
        const warnings = written?.warnings ?? [];
        return done(
          {
            ...at,
            ...(written?.label === undefined ? {} : { label: written.label }),
            ...(warnings.length === 0 ? {} : { warnings }),
          },
          warnings.length === 0
            ? `wrote ${fileKey(at)}`
            : `wrote ${fileKey(at)}\nwarnings:\n  ${warnings.join("\n  ")}`,
        );
      };
      if (params.scope === "repository") {
        const answer = await api.writeRepositoryFile(inChange(context), {
          repository: params.repository!,
          id: params.id,
          text: params.content,
        });
        return wrote(
          answer.repositories
            .find((block) => block.repository === params.repository)
            ?.files.find((file) => file.id === params.id),
        );
      }
      const answer = await api.writeFile({
        scope: params.scope,
        ...(params.workspace === undefined ? {} : { workspace: params.workspace }),
        id: params.id,
        text: params.content,
      });
      return wrote(
        answer.files.find(
          (file) =>
            file.id === params.id && file.scope === params.scope && file.workspace === params.workspace,
        ),
      );
    },
  });
  const remove = operation({
    name: `${prefix}.delete`,
    cliPath: [...path, "delete"],
    audience: { agent: options.tool },
    summary: `remove a ${options.noun} file`,
    scope: "change",
    parameters: Schema.Struct(location),
    cli: { positionals: ["id"] },
    check: checkLocation,
    run: async (context, params) => {
      const api = options.api(context);
      const at = located(params);
      if (params.scope === "repository") {
        await api.deleteRepositoryFile(inChange(context), { repository: params.repository!, id: params.id });
      } else {
        await api.deleteFile({
          scope: params.scope,
          ...(params.workspace === undefined ? {} : { workspace: params.workspace }),
          id: params.id,
        });
      }
      return done(at, `deleted ${fileKey(at)}`);
    },
  });
  return [write, remove];
};
