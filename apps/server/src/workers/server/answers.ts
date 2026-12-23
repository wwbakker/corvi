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

const FOR_A_PERSON =
  /^\/api\/((devices|workers|worker-service|container-images)(\/|$)|machines\/(?!queue\/))/i;
/** What a session on another machine may read and not change: which machines a workspace may use, who
 * reaches this server, and what its containers are given are all in the settings. */
const READ_ONLY = /^\/api\/(settings|container-variables|tailscale|workspaces)(\/|$)/i;

/** Whether a request is not a session's on another machine to make. */
export const isForAPerson = (method: string, pathname: string): boolean => {
  const plain = decoded(pathname);
  return FOR_A_PERSON.test(plain) || (READ_ONLY.test(plain) && method !== "GET" && method !== "HEAD");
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
    // Not who is paired, and not the machines but for reading them and their queue: a session on one
    // does not pair, remove or set up machines, nor say who may use them, there or in the settings.
    const method = typeof params.method === "string" ? params.method.toUpperCase() : "GET";
    if (isForAPerson(method, url.pathname))
      return {
        status: 403,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ error: "not from a worker's session" })).toString("base64"),
      };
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
