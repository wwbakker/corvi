/** The gateway's transport: carry a request to a remote workspace's server under
 * `/remote/<source>/…`, injecting that workspace's device token.
 *
 * The page keeps its single local origin and knows nothing about the remote's credential: the
 * token lives in the config and is added here. The remote's responses are streamed back
 * unchanged (minus the headers a proxy owns), so SSE and large bodies are not buffered.
 */
import { type RawData, WebSocket } from "ws";

import { connectFailure } from "../../capabilities/network.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { frameOf, type Server, type ServerWebSocket } from "../../capabilities/serve.ts";
import { REDIRECT_STATUSES, parseHttpUrl } from "../../capabilities/url.ts";
import type { RemoteObservation } from "../../remote-events/model.ts";
import type { GatewayTimeouts } from "./timeouts.ts";

/** A remote workspace's target: where it lives and the token this client presents there. */
export type RemoteTarget = { readonly baseUrl: string; readonly token?: string };

/** What resolving a source found: a target, no such remote workspace, or a remote whose url is
 * not a scheme this gateway will fetch. */
export type ResolvedRemote =
  | { readonly kind: "ok"; readonly target: RemoteTarget }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" };

/** Resolve a source id to its remote target. Unknown, local, or a source with no `remote` is
 * `missing`; a url that is not http(s) is `invalid`. The scheme is checked here, before any
 * fetch, because a hand-edited file can carry anything. */
export const resolveRemote = (source: string): ResolvedRemote => {
  const workspace = runtimeConfig().workspaces.find((candidate) => candidate.id === source);
  const remote = workspace?.remote;
  if (remote === undefined) return { kind: "missing" };
  if (parseHttpUrl(remote.url) === undefined) return { kind: "invalid" };
  return {
    kind: "ok",
    target: {
      baseUrl: remote.url.replace(/\/+$/, ""),
      ...(remote.token === undefined ? {} : { token: remote.token }),
    },
  };
};

/** The upstream URL for the prefix-stripped path and the original query. */
export const upstreamUrl = (target: RemoteTarget, rest: string, search: string): URL => {
  const url = new URL(`${target.baseUrl}/${rest}`);
  url.search = search;
  return url;
};

/** Statuses `fetch` would follow; the gateway refuses them instead. */
/** The headers a proxy owns and never forwards. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

/** The extra headers the client named in its own `Connection` header, which are hop-by-hop too. */
const namedByConnection = (headers: Headers): Set<string> => {
  const named = new Set<string>();
  const connection = headers.get("connection");
  if (connection !== null) {
    for (const part of connection.split(",")) {
      if (part.trim() !== "") named.add(part.trim().toLowerCase());
    }
  }
  return named;
};

/** What the upstream sees: the client's headers minus the hop-by-hop ones, `Host`, and the
 * browser's own credentials, with the remote's bearer token in their place. The body is
 * re-streamed, so `content-length` is left to the fetch to recompute. */
export const forwardedRequestHeaders = (req: Request, token: string | undefined): Headers => {
  const headers = new Headers();
  const named = namedByConnection(req.headers);
  for (const [key, value] of req.headers) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || named.has(lower)) continue;
    if (lower === "host" || lower === "authorization" || lower === "cookie") continue;
    if (lower === "content-length") continue;
    // The browser's origin claims describe the local page, not the remote one. Forwarding them
    // would make the remote's own `sameSite` guard 403 every browser write; the gateway is
    // already guarded on its own hop and carries the token, so the remote's guard is redundant.
    if (lower === "origin" || lower === "referer" || lower.startsWith("sec-fetch-")) continue;
    headers.append(key, value);
  }
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
  return headers;
};

/** What the page sees: the upstream's headers minus the hop-by-hop ones, `Set-Cookie` (the local
 * page's cookie is its own device token), and the framing headers. `content-encoding` goes too:
 * `fetch` decodes the body it hands back, so the encoding header would only describe bytes that
 * are no longer there. */
export const forwardedResponseHeaders = (upstream: Headers): Headers => {
  const headers = new Headers();
  for (const [key, value] of upstream) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    if (lower === "set-cookie" || lower === "content-length" || lower === "content-encoding") continue;
    headers.append(key, value);
  }
  return headers;
};

/** What one proxied request produced, so the route can tell the availability owner about a
 * transport-level failure without trusting ordinary operation errors as workspace health. */
export type ProxyResult = {
  readonly response: Response;
  /** The gateway itself could not reach the remote (or the remote tried to redirect it). */
  readonly transportFailure: boolean;
  /** The remote answered 401/403: the device token was refused. */
  readonly authentication: boolean;
};

/** Forward one HTTP request and stream the answer back. Cancellation travels both ways: the
 * request's signal (the client hanging up) aborts the upstream fetch, including its body.
 *
 * A read (GET/HEAD) gets a bounded time to the remote's response headers; once they arrive the
 * body streams unbounded. A mutation/command has no bound at all: its duration is not ours to cut. */
/** Reads that are deliberately parked: a subagent long poll sends its headers only when it
 * answers (up to four minutes, `SUBAGENT_LONG_POLL_SECONDS`), so the read header bound must not apply. The canonical paths are
 * `GET /api/changes/:id/subagents/await` (the fan-in) and
 * `GET /api/changes/:id/subagents/:subagent/next` (one relayed turn, the id URL-encoded by the
 * client). The feedback orchestrator's `GET /api/orchestrator/await` parks the same way, and so
 * does a harness extension's `GET /api/changes/:id/inbox/next`. A
 * mutation or command has no bound at all either; these are the named exceptions among reads. */
const isParkedRead = (rest: string): boolean =>
  /^api\/changes\/[^/]+\/(?:subagents\/(?:await|[^/]+\/next)|inbox\/next)$/.test(rest) ||
  rest === "api/orchestrator/await";

/** What the page reads when a proxied call never reached the remote: the gateway is the page's
 * only door to it, so this sentence is the whole diagnosis. The socket names the remedy, and a
 * failure it does not name stays generic rather than guessing. */
const failureText = (error: unknown): string => {
  switch (connectFailure(error)) {
    case "refused":
      return "the remote refused the connection; nothing is serving at its address";
    case "notFound":
      return "the remote's address did not resolve";
    case "other":
      return "the remote server could not be reached";
  }
};

export const proxyRequest = async (
  req: Request,
  target: RemoteTarget,
  rest: string,
  timeouts: GatewayTimeouts,
): Promise<ProxyResult> => {
  // A client that is already gone is not a gateway failure and must not be sent upstream at all
  // (nor observed as a transport failure). `bridgeUpgrade` has the same guard.
  req.signal.throwIfAborted();
  const url = upstreamUrl(target, rest, new URL(req.url).search);
  const method = req.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : req.body;
  // The controller carries the client's own cancellation (for the body's whole life) and, for a
  // bounded read, the header deadline (cleared as soon as the headers arrive).
  const controller = new AbortController();
  req.signal.addEventListener("abort", () => controller.abort(), { once: true });
  const bounded = (method === "GET" || method === "HEAD") && !isParkedRead(rest);
  let timedOut = false;
  const timer = bounded
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeouts.readHeadersMs)
    : undefined;
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method,
      headers: forwardedRequestHeaders(req, target.token),
      signal: controller.signal,
      // Never let a configured remote redirect the gateway to another origin with the token
      // attached: that is an SSRF pivot.
      redirect: "manual",
      ...(body === undefined ? {} : { body, duplex: "half" as const }),
    });
  } catch (error) {
    // A client that hung up is not a gateway failure: let the abort travel out.
    if (req.signal.aborted) throw error;
    return {
      // The body is what the page shows for this call, so it says what the socket said: a read
      // that ran out of time, an address with nothing serving at it, or an unexplained failure.
      response: new Response(timedOut ? "the remote read did not answer in time" : failureText(error), {
        status: timedOut ? 504 : 502,
      }),
      transportFailure: true,
      authentication: false,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (REDIRECT_STATUSES.has(upstream.status)) {
    void upstream.body?.cancel().catch(() => undefined);
    return {
      response: new Response("the remote redirected the gateway; redirects are not followed", {
        status: 502,
      }),
      transportFailure: true,
      authentication: false,
    };
  }
  return {
    response: new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: forwardedResponseHeaders(upstream.headers),
    }),
    transportFailure: false,
    authentication: upstream.status === 401 || upstream.status === 403,
  };
};

/** A bridge is closed rather than buffering past this much to its slower side. */
const MAX_BACKPRESSURE_BYTES = 1 << 20;

/** What a bridged socket carries: the upstream client, the frames that arrived before the local
 * side was ready, and the local side once it is. */
export type GatewayBridge = {
  readonly upstream: WebSocket;
  readonly pending: Array<string | Uint8Array>;
  pendingBytes: number;
  local?: {
    send: (frame: string | Uint8Array) => void;
    close: () => void;
    readonly bufferedAmount?: number;
  };
  closed: boolean;
};

const frameSize = (frame: string | Uint8Array): number =>
  typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;

/** Forward one upstream frame to the local side, closing the bridge when either buffer would
 * grow past the bound rather than letting a slow peer exhaust the server. */
const toLocal = (bridge: GatewayBridge, frame: string | Uint8Array): void => {
  const size = frameSize(frame);
  const local = bridge.local;
  if (
    bridge.pendingBytes + size > MAX_BACKPRESSURE_BYTES ||
    (local?.bufferedAmount ?? 0) > MAX_BACKPRESSURE_BYTES
  ) {
    bridge.closed = true;
    local?.close();
    bridge.upstream.close();
    return;
  }
  if (local === undefined) {
    bridge.pending.push(frame);
    bridge.pendingBytes += size;
    return;
  }
  local.send(frame);
};

/** The per-connection data a gateway upgrade attaches to the local socket. */
export type GatewaySocket = { readonly gateway: GatewayBridge };

/** Whether a connection is a gateway bridge rather than a terminal session. */
export const isGatewaySocket = (data: unknown): data is GatewaySocket =>
  typeof data === "object" && data !== null && "gateway" in data;

/** The WebSocket handlers `server.ts` dispatches to for a gateway socket: frames flow both ways,
 * and either side's close closes the other. */
export const gatewaySockets = {
  open(ws: ServerWebSocket<GatewaySocket>): void {
    const bridge = ws.data.gateway;
    if (bridge.closed) {
      ws.close();
      return;
    }
    bridge.local = ws;
    for (const frame of bridge.pending.splice(0)) ws.send(frame);
    bridge.pendingBytes = 0;
  },
  message(ws: ServerWebSocket<GatewaySocket>, message: string | Uint8Array): void {
    const { upstream } = ws.data.gateway;
    if (upstream.readyState !== WebSocket.OPEN) return;
    if (upstream.bufferedAmount > MAX_BACKPRESSURE_BYTES) {
      ws.data.gateway.closed = true;
      ws.close();
      upstream.close();
      return;
    }
    upstream.send(typeof message === "string" ? message : Buffer.from(message));
  },
  close(ws: ServerWebSocket<GatewaySocket>): void {
    ws.data.gateway.upstream.close();
  },
};

/** What one bridged upgrade produced. `response` is the refusal to answer with (absent when the
 * local side upgraded, or when the client had already gone away). */
export type UpgradeResult = {
  readonly response?: Response;
  readonly observation?: RemoteObservation;
};

/** Bridge a WebSocket upgrade to the remote's socket. The upstream is opened before the local
 * side upgrades, so a refusal (a non-101) still comes back as an HTTP answer where it can.
 *
 * The handshake is bounded and follows the client: a remote that accepts the TCP connection and
 * never completes the handshake, or a client that gives up first, must not hold either side. The
 * bridged stream after a successful handshake has no bound. */
export const bridgeUpgrade = async (
  req: Request,
  srv: Server,
  target: RemoteTarget,
  rest: string,
  timeouts: GatewayTimeouts,
): Promise<UpgradeResult> => {
  const url = upstreamUrl(target, rest, new URL(req.url).search);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (req.signal.aborted) return {};
  const upstream = new WebSocket(url, {
    headers: target.token === undefined ? {} : { authorization: `Bearer ${target.token}` },
  });
  const bridge: GatewayBridge = { upstream, pending: [], pendingBytes: 0, closed: false };
  // Attach the message/close/error listeners *before* awaiting `open`: a remote that sends its
  // first frame immediately on connect (such as a terminal's initial `reset` frame) can deliver
  // that frame in the same TCP read as the 101 response, emitting `message` before the `await`
  // microtask below resumes. Buffering into `bridge.pending` here guarantees it is never dropped,
  // and the error listener also prevents an unhandled EventEmitter error during the handshake.
  upstream.on("message", (data: RawData, isBinary: boolean) => {
    toLocal(bridge, frameOf(data, isBinary));
  });
  upstream.on("close", () => {
    bridge.closed = true;
    bridge.local?.close();
  });
  upstream.on("error", () => {
    bridge.closed = true;
    bridge.local?.close();
  });
  const opened = await new Promise<"open" | number | "timeout" | "cancelled">((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (value: "open" | number | "timeout" | "cancelled"): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      req.signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => {
      upstream.terminate();
      settle("cancelled");
    };
    timer = setTimeout(() => {
      upstream.terminate();
      settle("timeout");
    }, timeouts.upgradeHandshakeMs);
    req.signal.addEventListener("abort", onAbort, { once: true });
    upstream.once("open", () => settle("open"));
    upstream.once("unexpected-response", (_request, response) => {
      response.resume();
      settle(response.statusCode ?? 502);
    });
    upstream.once("error", () => settle(502));
  });
  if (opened !== "open") {
    upstream.terminate();
    // The client left: there is nobody to answer or observe for.
    if (opened === "cancelled") return {};
    const status = typeof opened === "number" ? opened : 502;
    return {
      response: new Response(`the remote refused the socket (${status})`, { status: 502 }),
      observation: status === 401 || status === 403 ? "authentication" : "unreachable",
    };
  }

  if (
    srv.upgrade(req, {
      data: { gateway: bridge },
      // The local handshake never completed: the upstream we opened must not be left behind.
      onAbort: () => upstream.close(),
    })
  ) {
    return {};
  }
  upstream.close();
  return { response: new Response("the websocket upgrade failed", { status: 400 }) };
};
