/** What a request is made of before it is a `Request`: the parts the listener reads off the wire. */
export interface ServerRequestInit {
  readonly method: string;
  readonly headers?: HeadersInit;
  /** Left out, a method that may carry a body gets an empty one, as a client sending none does. */
  readonly body?: BodyInit | null;
  readonly signal?: AbortSignal;
}

const emptyBody = (): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });

/**
 * The `Request` a route handler receives, shaped as the listener shapes it: a GET or HEAD has no
 * body, and every other method has one, an empty stream when nothing was sent. A route therefore
 * never sees `req.body === null` for a POST, and must read the body to learn that it is empty.
 * Route tests build their requests here too, so they see what production sees.
 */
export const serverRequest = (url: string, init: ServerRequestInit): Request => {
  const method = init.method.toUpperCase();
  const withBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    ...(init.headers === undefined ? {} : { headers: init.headers }),
    body: withBody ? (init.body ?? emptyBody()) : undefined,
    // The signal a proxy forwards upstream: aborted when the client goes away.
    ...(init.signal === undefined ? {} : { signal: init.signal }),
    // Required by Node for a streaming request body; absent from the DOM type.
    duplex: "half",
  } as RequestInit & { duplex: "half" });
};
