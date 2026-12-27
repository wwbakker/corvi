/** The one transport every domain namespace rides on.
 *
 * Promise-facing: React consumes the namespaces directly. Request and response types come from
 * the canonical contracts schema, so the server and the client cannot disagree silently, and a
 * failure is a classified `ClientError` rather than a bare `Error`.
 */
import { Schema } from "effect";

import type { DirectoryListingSpec } from "@corvi/contracts/api";
import type { ChangeId } from "@corvi/contracts/changes";
import type { ProjectRef } from "@corvi/contracts/projects";

export class ClientError extends Schema.TaggedError<ClientError>()("ClientError", {
  status: Schema.optional(Schema.Number),
  message: Schema.String,
  /** The server's error body when there was one, as it sent it: a 409 refusal and its reasons
   * live here, so a caller can act on more than the status. */
  body: Schema.optional(Schema.Unknown),
  // The cause is an opaque in-process throwable that is never serialized; `Schema.Unknown`
  // preserves it exactly (on decode `Schema.Defect()` is lossy).
  cause: Schema.optional(Schema.Unknown),
}) {}

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

/** A narrow fetch shape: tests script it, and the platform fetch satisfies it. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  readonly baseUrl: string;
  readonly fetch?: FetchLike;
}

/** What a request carries: a `body` sent as JSON, or `bytes` sent as they are (a file upload) —
 * never both. */
export type SendContent =
  { readonly body?: unknown; readonly bytes?: never } | { readonly bytes: Blob; readonly body?: never };

/** What a namespace factory composes over: one method call out, the payload back undecoded.
 * Headers ride along when an operation names one — an idempotency key on a retried write. */
export type Send = (
  method: string,
  path: string,
  options?: SendContent & { readonly signal?: AbortSignal; readonly headers?: Record<string, string> },
) => Promise<unknown>;

/** Decodes a payload with the operation's own schema: what arrives is never trusted as is. */
export const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, payload: unknown): S["Type"] =>
  Schema.decodeUnknownSync(schema)(payload);

export const mutableArray = <S extends Schema.Constraint>(
  schema: S,
): Schema.ConstraintCodec<S["Type"][], S["Encoded"][], S["DecodingServices"], S["EncodingServices"]> =>
  Schema.mutable(Schema.Array(schema));

/** A change's own path: the prefix every change-scoped operation extends. */
export const changePath = (changeId: ChangeId): string => `/changes/${encodeURIComponent(changeId)}`;

/** Whose terminals: a change's, by its id, or a project's. */
export type TerminalsOf = ChangeId | ProjectRef;

/** An operation's path under whoever's terminals it is about. */
export const terminalsPath = (
  of: TerminalsOf,
  under: string,
  query: URLSearchParams = new URLSearchParams(),
): string => {
  if (typeof of !== "string") query.set("workspace", of.workspace);
  const base = typeof of === "string" ? changePath(of) : `/projects/${encodeURIComponent(of.project)}`;
  return `${base}/${under}${query.size > 0 ? `?${query.toString()}` : ""}`;
};

/** One namespace operation: send and decode with the operation's schema, in the one order every
 * caller uses. `options` is the transport's `Send` options, so a body, headers and a signal all
 * ride along unchanged. */
export const request = async <S extends Schema.ConstraintDecoder<unknown>>(
  send: Send,
  method: string,
  path: string,
  schema: S,
  options?: SendContent & {
    readonly signal?: AbortSignal;
    readonly headers?: Record<string, string>;
  },
): Promise<S["Type"]> => decode(schema, await send(method, path, options));

/** The query a directory listing names: an explicit path wins over the context's start directory,
 * an empty path is not set, and hidden directories have to be asked for by name. Shared by the
 * browser and the settings picker so they cannot ask the same question differently. */
export const directoryListingQuery = (spec: DirectoryListingSpec): string => {
  const params = new URLSearchParams();
  if (spec.path) params.set("path", spec.path);
  else if (spec.workspace) params.set("workspace", spec.workspace);
  if (spec.hidden) params.set("hidden", "1");
  return params.toString();
};

/** A request against the server, decoded with a caller-supplied schema: for modules whose DTOs
 * are not part of the core contract (an included integration's browser half owns its own
 * schemas), with the same transport classification as the core client. */
export interface WireClient {
  readonly request: <S extends Schema.ConstraintDecoder<unknown>>(
    method: string,
    path: string,
    schema: S,
    options?: RequestOptions & { readonly body?: unknown },
  ) => Promise<S["Type"]>;
}

/** The one transport: a transport failure or a non-ok answer is a `ClientError`; the payload is
 * handed back undecoded, so each operation validates it with its own schema. */
export const transport = (options: ClientOptions): { send: Send } => {
  const request = options.fetch ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/$/, "");

  const send: Send = async (method, path, sendOptions = {}) => {
    const headers = {
      ...(sendOptions.body === undefined ? {} : { "content-type": "application/json" }),
      ...(sendOptions.bytes === undefined ? {} : { "content-type": "application/octet-stream" }),
      ...(sendOptions.headers ?? {}),
    };
    const body: BodyInit | undefined =
      sendOptions.bytes ?? (sendOptions.body === undefined ? undefined : JSON.stringify(sendOptions.body));
    let response: Response;
    try {
      response = await request(`${baseUrl}/api${path}`, {
        method,
        ...(sendOptions.signal ? { signal: sendOptions.signal } : {}),
        ...(Object.keys(headers).length === 0 ? {} : { headers }),
        ...(body === undefined ? {} : { body }),
      });
    } catch (cause) {
      throw new ClientError({ message: "the server could not be reached", cause });
    }
    // A response that is not JSON is not this server's: the page's own fallback or a proxy
    // answered. Saying that beats a JSON parse error the caller cannot act on.
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("json"))
      throw new ClientError({
        status: response.status,
        message: `the server has no ${path} — it is probably running older code, restart it`,
      });
    if (!response.ok) {
      // The body is read, not discarded: a structured refusal is how the dialogs learn what to
      // ask about. A body that is not JSON leaves it undefined, as an empty one would.
      const body = await response.json().catch(() => undefined);
      const message = (body as { error?: unknown } | undefined)?.error;
      throw new ClientError({
        status: response.status,
        message:
          typeof message === "string" ? message : response.statusText || `request failed: ${response.status}`,
        body,
      });
    }
    return response.json();
  };

  return { send };
};

export const makeWireClient = (options: ClientOptions): WireClient => {
  const { send } = transport(options);
  return {
    request: async (method, path, schema, requestOptions = {}) =>
      decode(schema, await send(method, path, requestOptions)),
  };
};
