/**
 * The Corvi UI's test server: the test page (`main.tsx`, bundled with the UI's stylesheet) and a
 * small fake of the API it reads, without the Corvi server. One workspace, one change in it with
 * one terminal window, and an event stream that stays open and says nothing. Every other API path
 * answers 404 with the `{ error }` the client reads, and is recorded in `unanswered`, which fails
 * the test (`harness.ts`).
 *
 * The answers are shaped as the real server's (`@corvi/contracts/api`); the client decodes them, so
 * a drift fails the page rather than passing a test against a shape the app no longer reads.
 */
import { join } from "node:path";
import { answers } from "./answers.ts";

export { CHANGE, TERMINAL_URL, WINDOW, WINDOWS } from "./answers.ts";

const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><link rel="stylesheet" href="/page.css" /></head>
  <body><div id="root"></div><script type="module" src="/page.js"></script></body>
</html>
`;

/** One API request the page made: its method, path, query and headers, and its JSON body when it
 * sent one. */
export type FakeRequest = {
  readonly method: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly headers: Headers;
  readonly body: unknown;
};

/** A test's own answer to a request: a value (sent as JSON), a `Response` (sent as is), or
 * `undefined` to leave it to the fake's answers. A promise of one holds the request until it
 * settles, which is how a test catches a read in flight. */
export type FakeHandler = (request: FakeRequest) => unknown;

/** What a test sets for itself on top of the fake's defaults: answers to GETs by path, and a
 * handler for everything else. A GET the test answered by path is answered with that; the handler
 * sees every other API request before the defaults do. */
export type FakeOverrides = {
  readonly answers?: Readonly<Record<string, unknown>>;
  readonly handle?: FakeHandler;
};

export type FakeCorvi = {
  readonly url: string;
  /** The API requests the page made, in order. */
  readonly requests: readonly FakeRequest[];
  /** The requests the fake had no answer for (`METHOD /path`), which fail the test: a read the
   * page makes that neither the defaults nor the test answered. */
  readonly unanswered: readonly string[];
  /** Answer as `overrides` say until the next `reset`, on top of the defaults. */
  readonly override: (overrides: FakeOverrides) => void;
  /** Send a server event to every page listening on `/api/events`. A remote workspace's event
   * arrives as the local server relays it: `source`, with a `SourceEventDto` as its data. */
  readonly push: (event: string, data?: string) => void;
  /** End every open event stream, as a lost connection does: the page reconnects by itself. */
  readonly dropStreams: () => void;
  /** Back to the defaults, with no requests recorded. */
  readonly reset: () => void;
  readonly stop: () => Promise<void>;
};

const readBody = async (request: Request): Promise<unknown> => {
  const text = await request.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/** Serve the bundle in `bundle` (its `page.js` and `page.css`) and the fake API. */
export const startFakeCorvi = (bundle: string): FakeCorvi => {
  const requests: FakeRequest[] = [];
  const unanswered: string[] = [];
  let overrides: FakeOverrides = {};
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // Bun closes a connection that is quiet for ten seconds, the event stream too. The page reads
    // everything again when its stream reconnects, which would hide a read it should have repeated;
    // the real server's heartbeat keeps its stream open.
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/page.js" || url.pathname === "/page.css") {
        return new Response(Bun.file(join(bundle, url.pathname.slice(1))));
      }
      // A remote workspace is read through the local server's gateway, `/remote/<id>/api/...`.
      const isApi = url.pathname.startsWith("/api/") || /^\/remote\/[^/]+\/api\//.test(url.pathname);
      if (!isApi) {
        // The UI's routes are the page's: every other path is the app, which reads its view off it.
        if (url.pathname.startsWith("/fonts/")) return new Response(null, { status: 404 });
        return new Response(html, { headers: { "content-type": "text/html" } });
      }
      const seen: FakeRequest = {
        method: request.method,
        path: url.pathname,
        search: url.searchParams,
        headers: request.headers,
        body: request.method === "GET" ? undefined : await readBody(request),
      };
      // Said at any use of the page: no test's own request, and nothing it waits for.
      if (seen.path === "/api/desk") return Response.json({ ok: true });
      requests.push(seen);
      // A test's own answer to a GET wins, `null` included (it is a value the API can answer
      // with), over its handler too: a shared handler (`fakeChanges`) answers a whole family of
      // paths from its defaults, and the path a test names is the one it means to change.
      const named =
        request.method === "GET" && overrides.answers !== undefined && url.pathname in overrides.answers;
      const own = named ? overrides.answers?.[url.pathname] : undefined;
      if (own !== undefined) return Response.json(own);
      const handled = await overrides.handle?.(seen);
      if (handled instanceof Response) return handled;
      if (handled !== undefined) return Response.json(handled);
      if (url.pathname === "/api/events") {
        // Open, and silent until a test pushes an event: no change happens behind the page's back.
        let opened: ReadableStreamDefaultController<Uint8Array> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            opened = controller;
            streams.add(controller);
            // The first byte is what tells the page the stream is up.
            controller.enqueue(encoder.encode(": open\n\n"));
          },
          cancel: () => {
            if (opened !== undefined) streams.delete(opened);
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
        });
      }
      // A path the test named with `undefined` has no answer: that is how a test takes a default away.
      const answer = request.method !== "GET" || named ? undefined : answers[url.pathname];
      if (answer === undefined) {
        unanswered.push(`${request.method} ${url.pathname}`);
        return Response.json({ error: `the fake has no ${request.method} ${url.pathname}` }, { status: 404 });
      }
      return Response.json(answer);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    unanswered,
    push: (event, data = "") => {
      const frame = encoder.encode(`event: ${event}\ndata: ${data}\n\n`);
      for (const stream of streams) {
        try {
          stream.enqueue(frame);
        } catch {
          streams.delete(stream);
        }
      }
    },
    dropStreams: () => {
      for (const stream of streams) {
        streams.delete(stream);
        try {
          stream.close();
        } catch {
          // Already closed by the page.
        }
      }
    },
    override: (next) => {
      overrides = next;
    },
    reset: () => {
      overrides = {};
      requests.length = 0;
      unanswered.length = 0;
    },
    stop: () => server.stop(true),
  };
};
