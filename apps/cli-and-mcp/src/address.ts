/**
 * How a request reaches the server at an address.
 *
 * An address is an HTTP URL, or `unix:<path>`: a unix socket that speaks the same HTTP. A pane in a
 * container gets the second (`CORVI_URL`), because a container cannot reach its worker's loopback;
 * the worker forwards the socket to the server. The platform's `fetch` has no unix sockets under
 * Node, so those requests go through `node:http`.
 */
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";

import type { FetchLike } from "@corvi/client";

const UNIX = "unix:";

/** The socket's path, when the address names one. */
const socketOf = (address: string): string | undefined =>
  address.startsWith(UNIX) ? address.slice(UNIX.length) : undefined;

const overSocket = (socketPath: string, path: string, init: RequestInit | undefined): Promise<Response> =>
  new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init?.headers ?? undefined).entries());
    const signal = init?.signal ?? undefined;
    const request = httpRequest(
      {
        socketPath,
        path,
        method: init?.method ?? "GET",
        // The server checks the host it is asked as; behind the socket it is this machine's own.
        headers: { host: "127.0.0.1", ...headers },
        ...(signal === undefined ? {} : { signal }),
      },
      (response) => {
        const status = response.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value === undefined) continue;
          for (const one of Array.isArray(value) ? value : [value]) responseHeaders.append(name, one);
        }
        // A status with no body may not be given one.
        const empty = status === 204 || status === 304 || init?.method === "HEAD";
        if (empty) response.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>), {
            status,
            statusText: response.statusMessage ?? "",
            headers: responseHeaders,
          }),
        );
      },
    );
    request.on("error", reject);
    const body = init?.body;
    if (body === undefined || body === null) request.end();
    else if (typeof body === "string" || body instanceof Uint8Array) request.end(body);
    else if (body instanceof Blob)
      body.arrayBuffer().then((bytes) => request.end(new Uint8Array(bytes)), reject);
    else reject(new TypeError("a request over a unix socket takes text or bytes as its body"));
  });

/** The fetch for a server's address: a request for `path` goes to it. */
export const fetchAt =
  (address: () => string): FetchLike =>
  (path, init) => {
    const at = address();
    const socket = socketOf(at);
    return socket === undefined ? fetch(`${at}${path}`, init) : overSocket(socket, path, init);
  };
