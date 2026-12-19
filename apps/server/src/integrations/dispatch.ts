import { Effect } from "effect";
import { runRoute } from "../capabilities/effect/run.ts";
import { match } from "../capabilities/routing.ts";
import { workspaceById } from "../workspace/server/index.ts";
import { capabilitiesLayer } from "./services.ts";
import { loaded, type LoadedIntegration } from "./loaded.ts";
import type { RouteHandler } from "./types.ts";

/** A path parameter as the handlers see it: decoded, since the client always percent-encodes, or as
 * it came when its escape is malformed. */
const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** The integration routes as one dispatcher for the server's route table: `/api/ext/<name>/<path>`,
 * matched within the integration by the listener's own matcher and run as the workspace the request
 * names, failures mapped to status codes by the same `runRoute` the core's routes go through. A path
 * that lacks the method answers 405, as the listener does; an unknown route answers undefined, which
 * the server turns into its 404. */
export const dispatchIntegrationRoute = (
  req: Request,
  integrations: readonly Pick<LoadedIntegration, "name" | "routes">[] = loaded,
): Promise<Response> | undefined => {
  const url = new URL(req.url);
  const address = /^\/api\/ext\/([^/]+)(\/.+)$/.exec(url.pathname);
  if (!address) return undefined;
  const ext = integrations.find((one) => one.name === address[1]);
  if (!ext) return undefined;
  const { handler, params, allowed } = match<RouteHandler>(ext.routes, req.method, address[2]!);
  if (!handler) {
    return allowed.length
      ? Promise.resolve(new Response(null, { status: 405, headers: { allow: allowed.join(", ") } }))
      : undefined;
  }
  return runRoute(
    handler(
      req,
      Object.fromEntries(Object.entries(params).map(([name, value]) => [name, decoded(value)])),
    ).pipe(
      Effect.provide(
        capabilitiesLayer(workspaceById(url.searchParams.get("workspace") ?? undefined), ext.name),
      ),
    ),
  );
};
