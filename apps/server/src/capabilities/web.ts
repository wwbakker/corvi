import type { RouteTable } from "./serve.ts";
import { Effect, Layer, Schema } from "effect";
import { readChange } from "../change/server/index.ts";
import {
  BadRequestError,
  InternalError,
  isCorviError,
  NotFoundError,
  type CorviError,
} from "@corvi/contracts/errors";
import { messageOf } from "./effect/support.ts";
import { runRoute, type RouteRunOptions } from "./effect/run.ts";
import { Workspace } from "../integrations/api/capabilities.ts";
import { ChangesLive, cacheLive, GitFactsLive } from "../integrations/services.ts";
import { Changes, type Cache, type GitFacts } from "../integrations/api/capabilities.ts";
import type { Change } from "@corvi/changes/record";
import { workspaceById, workspaceOf } from "../workspace/server/index.ts";
import { runtimeCache } from "./runtime.ts";

// --- Origin guard -------------------------------------------------------------

/**
 * Whether this request came from our own page.
 *
 * The server listens on the loopback address, which keeps other machines out but not other
 * programs on this one — and the program that matters is your browser. Any website you have open
 * can POST to `http://127.0.0.1:4000/api/...`; it cannot read the answer, because we send no CORS
 * headers, but it does not need to read anything to create a change or delete a leftover.
 *
 * Browsers say where a request came from and have done for years: `Sec-Fetch-Site` on everything,
 * `Origin` on anything that is not a plain navigation. `none` is you — a typed URL, a bookmark,
 * the app opening its window.
 */
export function sameSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  // `Origin: null` (sandboxed iframes, data:/file: origins) or malformed headers are never same-site.
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

/**
 * The same routes, refusing anything another site asked for. Wrapped in one place rather than
 * checked in each handler: a check you have to remember in forty places is a check that is
 * missing from one of them.
 */
export function guard<R extends string>(routes: RouteTable<R>): RouteTable<R> {
  const forbidden = (): Response => new Response("not for another site", { status: 403 });
  const wrap =
    (handler: (req: never, srv: never) => unknown) =>
    (req: never, srv: never): unknown =>
      sameSite(req as Request) ? handler(req, srv) : forbidden();

  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
  const isMethodMap = (value: object): boolean =>
    Object.keys(value).length > 0 && Object.keys(value).every((key) => METHODS.includes(key));

  const guarded: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(routes as Record<string, unknown>)) {
    if (typeof value === "function") {
      guarded[path] = wrap(value as (req: never, srv: never) => unknown);
    } else if (value && typeof value === "object" && isMethodMap(value)) {
      // One entry per method: { GET, POST }.
      guarded[path] = Object.fromEntries(
        Object.entries(value as Record<string, (req: never, srv: never) => unknown>).map(([method, fn]) => [
          method,
          wrap(fn),
        ]),
      );
    } else {
      // Static non-handler entries pass through untouched.
      guarded[path] = value;
    }
  }
  return guarded as RouteTable<R>;
}

// --- Request helpers ----------------------------------------------------------

export const json = (data: unknown, status = 200, headers?: HeadersInit): Response =>
  Response.json(data, { status, headers });

/** Which context the page is in. Sent by the browser, because that is where the choice lives —
 * two windows open on two clients is a reasonable thing to want. */
export const workspaceParam = (req: Request): string | undefined =>
  new URL(req.url).searchParams.get("workspace") ?? undefined;

// The body readers live in ./effect/body.ts so integration modules can use them without
// importing this module back into their graph.
export { bodyAs, bodyOf, bodyOrEmpty, optionalBodyAs } from "@corvi/contracts/body";

/** A query string decoded as the route's schema. The one rule for the file routes' `?scope=…&id=…`
 * refs: a missing or malformed field is the caller's 400 with the named sentence, never a cast. */
export const queryAs = <S extends Schema.Constraint>(
  req: Request,
  schema: S,
  message: string,
): Effect.Effect<S["Type"], BadRequestError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(Object.fromEntries(new URL(req.url).searchParams)).pipe(
    Effect.mapError(() => new BadRequestError({ message })),
  );

/** A sync call that throws typed errors (resolveDirectory) lifted into the error channel at the
 * route boundary. Anything that is not one of ours is our failure, not the caller's: a 500, as
 * `runRoute` answers an escaped throw. */
export const attempt = <A>(work: () => A): Effect.Effect<A, CorviError> =>
  Effect.try({
    try: work,
    catch: (e) => (isCorviError(e) ? e : new InternalError({ message: messageOf(e) })),
  });

/** Everything this request runs — every `gh`, `az`, `git` and Jira call, however deep — runs as
 * the workspace the change belongs to. The change says which; nothing has to be passed. */
export const withChange = (
  id: string,
  effect: (change: Change) => Effect.Effect<Response, unknown, Changes | GitFacts | Cache>,
  options?: RouteRunOptions,
): Promise<Response> => runRoute(withChangeEffect(id, effect), options);

/** `withChange`'s effect, kept apart from running it: a test provides its own Shell layer and
 * runs it through the same error mapping (`runRoute`), so a route is exercised with a scripted
 * CLI instead of the real one. */
export const withChangeEffect = (
  id: string,
  effect: (change: Change) => Effect.Effect<Response, unknown, Changes | GitFacts | Cache>,
): Effect.Effect<Response, unknown> =>
  Effect.flatMap(readChange(id), (change) => {
    if (!change) return Effect.fail(new NotFoundError({ message: `no such change: ${id}` }));
    return Effect.provideService(effect(change), Workspace, workspaceOf(change));
  }).pipe(Effect.provide(Layer.mergeAll(ChangesLive, GitFactsLive, cacheLive(runtimeCache()))));

/** The same, for the requests that are not about a change: the browser says which context it is
 * in, because that is where the choice lives. */
export const withWorkspaceParam = (
  req: Request,
  effect: Effect.Effect<Response, unknown>,
): Promise<Response> =>
  runRoute(Effect.provideService(effect, Workspace, workspaceById(workspaceParam(req))));
