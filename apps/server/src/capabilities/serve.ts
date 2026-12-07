/**
 * The server, on `node:http`.
 *
 * Serves route tables with `:param` and `*` patterns, streaming Request/Response handlers,
 * and WebSocket upgrades with per-connection data using `node:http` and `ws`.
 *
 * The route tables are typed here too (`RouteTable`): each path's `:params` are inferred into
 * `req.params`, with no dependency on Bun's types. The upgrade's per-connection data is `unknown`
 * at this layer; the server's socket handlers tell a terminal socket from a gateway bridge.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocketServer, type RawData, type WebSocket as WsSocket } from "ws";

/** A live connection, with the per-connection data the route's upgrade attached to it — the
 * shape `Bun.serve`'s `ServerWebSocket<T>` had, so the terminal socket's `ws.data` answers. */
export type ServerWebSocket<Data> = WsSocket & { data: Data };

/** What a handler's second argument offers: the one upgrade call the terminal and gateway make.
 * `onAbort` is called when the raw socket closes before the handshake completes (a client that
 * sent `Upgrade` without valid WebSocket headers), so a bridge can tear down what it opened. */
export type Server = {
  upgrade: (request: Request, options?: { data?: unknown; onAbort?: () => void }) => boolean;
};

/** Path parameters extracted from a route pattern like `/api/changes/:id/files/:name`. */
type ExtractRouteParams<Path extends string> = Path extends `${string}:${infer Param}/${infer Rest}`
  ? { readonly [K in Param]: string } & ExtractRouteParams<`/${Rest}`>
  : Path extends `${string}:${infer Param}`
    ? { readonly [K in Param]: string }
    : Record<string, string>;

export type RouteRequest<Path extends string> = Request & {
  readonly params: ExtractRouteParams<Path>;
};

export type RouteResponse = Response | undefined | Promise<Response | undefined>;

export type RouteHandler<Path extends string> = (req: RouteRequest<Path>, server: Server) => RouteResponse;

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export type RouteMethodMap<Path extends string> = Partial<Record<RouteMethod, RouteHandler<Path>>>;

/** Typed route table for `serve()` and `guard()`, keeping `req.params` inferred per path without
 * depending on Bun's `Serve` types. */
export type RouteTable<Routes extends string> = {
  [Path in Routes]: RouteHandler<Path> | RouteMethodMap<Path> | Response;
};

type Handler = (request: Request, server: Server) => Response | undefined | Promise<Response | undefined>;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** The shape `guard` (apps/server/src/capabilities/web.ts) preserves from Bun's route types at compile time;
 * here it is only asked at run time, the same way the guard asks. */
const isMethodMap = (value: object): boolean =>
  Object.keys(value).length > 0 &&
  Object.keys(value).every((key) => (METHODS as readonly string[]).includes(key));

type Route = {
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
const compileAll = (routes: Record<string, unknown>): Route[] =>
  Object.entries(routes)
    .map(([pattern, value], index) => ({ route: compile(pattern, value), index }))
    .sort((a, b) => b.route.score - a.route.score || a.index - b.index)
    .map(({ route }) => route);

type Match = { handler?: Handler; params: Record<string, string>; allowed: string[] };

const match = (routes: Route[], method: string, pathname: string): Match => {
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
    if (typeof value === "function") return { handler: value as Handler, params, allowed: [] };
    if (value && typeof value === "object" && isMethodMap(value)) {
      const byMethod = value as Record<string, Handler>;
      const allowed = Object.keys(byMethod);
      if (method in byMethod) return { handler: byMethod[method], params, allowed };
      return { params, allowed }; // a 405, with what was allowed
    }
  }
  return { params: {}, allowed: [] };
};

const headersOf = (req: IncomingMessage): Headers => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const one of value) headers.append(key, one);
    else if (value !== undefined) headers.append(key, value);
  }
  return headers;
};

const toRequest = (req: IncomingMessage, url: string, signal?: AbortSignal): Request => {
  const method = req.method ?? "GET";
  const withBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers: headersOf(req),
    body: withBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    // The signal a proxy forwards upstream: aborted when the client goes away.
    ...(signal === undefined ? {} : { signal }),
    // Required by Node for a streaming request body; absent from the DOM type.
    duplex: "half",
  } as RequestInit & { duplex: "half" });
};

const attachParams = (request: Request, params: Record<string, string>): Request => {
  // Exactly what Bun's own request carried: a property the handlers read as `req.params`.
  Object.assign(request, { params });
  return request;
};

const writeResponse = async (res: ServerResponse, response: Response): Promise<void> => {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key === "set-cookie") {
      const existing = headers[key];
      headers[key] = Array.isArray(existing) ? [...existing, value] : [value];
    } else headers[key] = value;
  });
  res.writeHead(response.status, response.statusText || undefined, headers);
  if (!response.body) {
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body as never), res);
  } catch {
    // The client went away (a closed tab, a killed terminal frame): the response is over, and
    // there is nobody to tell.
  }
};

/** An upgrade-path answer that is not an upgrade (404 "no terminal for this change", a refused
 * stale pane, a 401) has no ServerResponse to write to: the request never became one. Write it to
 * the socket as it is. The client may abort the handshake once it sees the non-upgrade answer, so
 * the socket's reset is handled here rather than crashing the server as an unhandled 'error'. */
const writeRaw = async (socket: Socket, response: Response): Promise<void> => {
  socket.on("error", () => socket.destroy());
  try {
    const body = Buffer.from(await response.arrayBuffer());
    socket.write(`HTTP/1.1 ${response.status} ${response.statusText || "OK"}\r\n`);
    response.headers.forEach((value, key) => socket.write(`${key}: ${value}\r\n`));
    socket.write(`content-length: ${body.length}\r\nconnection: close\r\n\r\n`);
    socket.end(body);
  } catch {
    socket.destroy();
  }
};

export type WebSocketHandlers<Data> = {
  open?: (socket: ServerWebSocket<Data>) => void;
  /** Bun's own shape: text as a string, binary as a Uint8Array. */
  message?: (socket: ServerWebSocket<Data>, message: string | Uint8Array) => void;
  close?: (socket: ServerWebSocket<Data>) => void;
};

export type ServeOptions<Data> = {
  port: number;
  hostname?: string;
  routes: Record<string, unknown>;
  websocket?: WebSocketHandlers<Data>;
  /** Called before routing, for plain requests and WebSocket upgrades alike. A returned Response
   * refuses the request and is written as it is (401, 429, ...); undefined lets it through. The
   * external listener supplies the device-token check here, so the route tables are shared with
   * the tokenless local listener rather than duplicated. */
  authorize?: (request: Request) => Response | undefined | Promise<Response | undefined>;
  /** Told of every plain request once its answer's status is known: the refused, the unrouted and
   * the failed too. The server's entrypoint logs the mutating ones from here; a caller without it
   * (a test's listener) logs nothing. Not called for a client that hung up. */
  onAnswered?: (answered: {
    readonly method: string;
    readonly pathname: string;
    readonly status: number;
  }) => void;
};

export type Serving = {
  url: URL;
  port: number;
  /** Whether the listener is still accepting connections (false once `stop` ran, or after an
   * unexpected close). */
  isListening: () => boolean;
  stop: () => void;
};

/** The URL a request arrived on: what the Response's `url` is built from. */
const requestUrl = (req: IncomingMessage): string =>
  `http://${req.headers.host ?? "127.0.0.1"}${req.url ?? "/"}`;

/** A frame as a bridge expects it: text as it is, binary as bytes over a plain ArrayBuffer. */
export const frameOf = (data: RawData, isBinary: boolean): string | Uint8Array => {
  if (!isBinary) return data.toString();
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(Buffer.concat(data));
};

export const serve = async <Data>(options: ServeOptions<Data>): Promise<Serving> => {
  const routes = compileAll(options.routes);
  const wss = new WebSocketServer({ noServer: true });

  /** On a plain request there is nothing to upgrade: Bun's `srv.upgrade` answered false there
   * too, and the terminal route turns that into its 400. */
  const noUpgrade: Server = { upgrade: () => false };

  const server = createServer((req, res) => {
    // The request's own lifetime drives the upstream fetch: when the client hangs up, the
    // signal aborts and a proxy stops pulling from the remote.
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const method = req.method ?? "GET";
    const pathname = new URL(requestUrl(req)).pathname;
    const answered = (status: number): void => options.onAnswered?.({ method, pathname, status });
    void (async () => {
      const request = toRequest(req, requestUrl(req), controller.signal);
      const refused = await options.authorize?.(request);
      if (refused) {
        answered(refused.status);
        await writeResponse(res, refused);
        return;
      }
      const found = match(routes, request.method, pathname);
      if (!found.handler) {
        const status = found.allowed.length ? 405 : 404;
        answered(status);
        res.writeHead(status, {
          ...(found.allowed.length ? { allow: found.allowed.join(", ") } : {}),
        });
        res.end();
        return;
      }
      const response = await found.handler(attachParams(request, found.params), noUpgrade);
      if (!response) {
        answered(404);
        res.writeHead(404);
        res.end();
        return;
      }
      answered(response.status);
      await writeResponse(res, response);
    })().catch((error: unknown) => {
      // A client that hung up aborts its request; that is the normal end of it, not a failure
      // worth logging (or a 500 to write to a socket that is gone).
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
      console.error("request failed:", error);
      // Headers already sent: the answer's status was told above, and what failed is its body.
      if (!res.headersSent) {
        answered(500);
        res.writeHead(500);
      }
      res.end();
    });
  });

  // The long polls (`subagent await`/`next`) park up to four minutes before answering
  // (`SUBAGENT_LONG_POLL_SECONDS`), close to node's default five-minute `requestTimeout`, and
  // `CORVI_SUBAGENT_POLL_MS` may lengthen them: without this, a full park races the socket being
  // torn down under the response. The park is bounded by design; the request timeout is not a
  // limit this server wants.
  server.requestTimeout = 0;

  // The upgrade is routed before the handshake, exactly as Bun routed it: the terminal route
  // resolves the change and starts its pty (an await, so the socket stays open) and then
  // upgrades.
  server.on("upgrade", (req, socket, head) => {
    // Node types the upgrade socket as a Duplex; it is a net.Socket, which is what the
    // handshake and the raw non-upgrade answer both need.
    const raw = socket as Socket;
    // A client that gives up on the handshake resets the connection; that must never be an
    // unhandled socket error, whether the route upgrades, refuses, or throws.
    raw.on("error", () => raw.destroy());
    void (async () => {
      // A client that gives up during the upstream handshake aborts this too; after a successful
      // upgrade the socket's close aborts a request that is already over, which is harmless.
      const handshake = new AbortController();
      raw.once("close", () => handshake.abort());
      const request = toRequest(req, requestUrl(req), handshake.signal);
      const refused = await options.authorize?.(request);
      if (refused) {
        await writeRaw(raw, refused);
        return;
      }
      const found = match(routes, request.method, new URL(request.url).pathname);
      if (!found.handler) {
        raw.destroy();
        return;
      }
      let upgraded = false;
      const perConnection: Server = {
        upgrade: (_request, upgradeOptions) => {
          if (upgraded) return false;
          upgraded = true;
          // `handleUpgrade` calls back only on a valid handshake; a bad one closes or destroys the
          // raw socket without it. The raw close is the only signal a bridge gets to clean up.
          let completed = false;
          const onClose = (): void => {
            if (!completed) upgradeOptions?.onAbort?.();
          };
          raw.once("close", onClose);
          wss.handleUpgrade(req, raw, head, (ws) => {
            completed = true;
            raw.removeListener("close", onClose);
            const connection = ws as ServerWebSocket<Data>;
            connection.data = upgradeOptions?.data as Data;
            ws.on("message", (data: RawData, isBinary: boolean) =>
              options.websocket?.message?.(connection, frameOf(data, isBinary)),
            );
            ws.on("close", () => options.websocket?.close?.(connection));
            options.websocket?.open?.(connection);
          });
          return true;
        },
      };
      const response = await found.handler(attachParams(request, found.params), perConnection);
      if (!upgraded) {
        if (response) await writeRaw(raw, response);
        else raw.destroy();
      }
    })().catch((error: unknown) => {
      console.error("upgrade failed:", error);
      raw.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname ?? "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  const hostname = options.hostname ?? "127.0.0.1";
  return {
    url: new URL(`http://${hostname}:${port}/`),
    port,
    isListening: () => server.listening,
    stop: () => {
      wss.close();
      server.close();
      server.closeAllConnections();
    },
  };
};
