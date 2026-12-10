/**
 * Matching a request to a route table, as the listener does: kept free of `node:http` and `ws` so
 * the route tests' in-process dispatch can match with the very same code.
 */
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** The shape `guard` (apps/server/src/capabilities/web.ts) preserves from Bun's route types at compile time;
 * here it is only asked at run time, the same way the guard asks. */
const isMethodMap = (value: object): boolean =>
  Object.keys(value).length > 0 &&
  Object.keys(value).every((key) => (METHODS as readonly string[]).includes(key));

export type Route = {
  value: unknown;
  regex: RegExp;
  /** The parameter names, in the order their capture groups appear; `*` is the wildcard. */
  keys: string[];
  /** How many literal segments: what decides which route wins when two could match. */
  score: number;
};

const escape = (segment: string): string => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Compile the route table once: a pattern is static segments, `:params` and one trailing `*`. */
const compile = (pattern: string, value: unknown): Route => {
  const keys: string[] = [];
  let score = 0;
  const source = pattern
    .split("/")
    .map((segment) => {
      if (segment === "*") {
        keys.push("*");
        return "(.*)";
      }
      if (segment.startsWith(":")) {
        keys.push(segment.slice(1));
        return "([^/]+)";
      }
      score++;
      return escape(segment);
    })
    .join("/");
  return { value, regex: new RegExp(`^${source}/?$`), keys, score };
};

/** Most specific first: more literal segments win, and a wildcard is the last resort. Ties keep
 * the table's own order, so a table that is unambiguous stays that way. */
export const compileAll = (routes: Record<string, unknown>): Route[] =>
  Object.entries(routes)
    .map(([pattern, value], index) => ({ route: compile(pattern, value), index }))
    .sort((a, b) => b.route.score - a.route.score || a.index - b.index)
    .map(({ route }) => route);

/** What a request found: its handler (none for a 404 or 405), the path parameters, and the methods
 * the path allows. `H` is the caller's handler type: the table holds it as data. */
export type Match<H> = { handler?: H; params: Record<string, string>; allowed: string[] };

export const match = <H>(routes: readonly Route[], method: string, pathname: string): Match<H> => {
  for (const route of routes) {
    const found = route.regex.exec(pathname);
    if (!found) continue;
    // Bun hands the parameters over raw, not decoded: the terminal route does its own
    // decodeURIComponent, and the file routes pass them through basename().
    const params: Record<string, string> = {};
    route.keys.forEach((key, i) => {
      params[key] = found[i + 1] ?? "";
    });
    const value = route.value;
    if (typeof value === "function") return { handler: value as H, params, allowed: [] };
    if (value && typeof value === "object" && isMethodMap(value)) {
      const byMethod = value as Record<string, H>;
      const allowed = Object.keys(byMethod);
      if (method in byMethod) return { handler: byMethod[method], params, allowed };
      return { params, allowed }; // a 405, with what was allowed
    }
  }
  return { params: {}, allowed: [] };
};

export const attachParams = (request: Request, params: Record<string, string>): Request => {
  // Exactly what Bun's own request carried: a property the handlers read as `req.params`.
  Object.assign(request, { params });
  return request;
};
