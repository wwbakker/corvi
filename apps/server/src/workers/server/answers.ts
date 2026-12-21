/**
 * What the server does for a worker that asks. One thing: a session on that worker calling
 * Corvi's API. `corvi` in a session there reaches a socket of its worker, which forwards each
 * request over the worker's connection, and the server makes it against its own loopback listener.
 * A session holds no credential of the server: the worker's connection is what was let in.
 */
import { apiAddress } from "@corvi/terminals/node/workers";
import type { RpcHandler } from "@corvi/workers/node/remote";

/** The headers of a session's request that go on: what the command line says of itself. */
const FORWARDED = /^(content-type|accept|x-corvi-[a-z0-9-]+)$/i;

const BASE = "http://corvi.invalid";

const decoded = (pathname: string): string => {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
};

/** The address a session asked for, as a path of the API; undefined for anything else. A path
 * whose escapes hide a separator or a dot segment is refused: no route is spelled that way. */
const tunnelled = (asked: string): URL | undefined => {
  if (!asked.startsWith("/")) return undefined;
  let url: URL;
  try {
    url = new URL(asked, BASE);
  } catch {
    return undefined;
  }
  if (url.origin !== BASE) return undefined;
  const plain = decoded(url.pathname);
  if (!plain.startsWith("/api/") || /%2f|%5c|%2e/i.test(url.pathname) || /(^|\/)\.\.?(\/|$)|\\/.test(plain))
    return undefined;
  return url;
};

export const workerAnswers: Readonly<Record<string, RpcHandler>> = {
  api: async (params) => {
    const target = apiAddress();
    if (target === undefined) throw new Error("the server is not listening yet");
    const asked = typeof params.path === "string" ? params.path : "";
    // Judged as the listener will read it, not as it was written: dot segments and escapes are
    // resolved first, and what is forwarded is that reading.
    const url = tunnelled(asked);
    // The API alone: a worker's sessions are given what a pane on this machine reaches.
    if (url === undefined) throw new Error(`not an API path: ${asked}`);
    const path = `${url.pathname}${url.search}`;
    // Not who is paired, and not the workers: a worker does not pair, revoke or give up machines.
    if (/^\/api\/(devices|workers)(\/|$)/i.test(decoded(url.pathname)))
      return {
        status: 403,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ error: "not from a worker's session" })).toString("base64"),
      };
    const method = typeof params.method === "string" ? params.method.toUpperCase() : "GET";
    const headers = Object.fromEntries(
      Object.entries((params.headers as Record<string, unknown> | undefined) ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && FORWARDED.test(entry[0]),
      ),
    );
    const body = typeof params.body === "string" ? Buffer.from(params.body, "base64") : undefined;
    const response = await fetch(`http://${target}${path}`, {
      method,
      headers,
      // An answer that points elsewhere is handed back as it is, never followed from here.
      redirect: "manual",
      ...(body === undefined || method === "GET" || method === "HEAD" ? {} : { body }),
    });
    return {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" },
      body: Buffer.from(await response.arrayBuffer()).toString("base64"),
    };
  },
};
