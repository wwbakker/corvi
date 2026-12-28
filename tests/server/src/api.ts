/** Asking the server under test: the answer with its status, and a note of what was asked. */
import { appendFileSync } from "node:fs";
import { misfits, shapeAt } from "@corvi/test-support/shapes";

export type Answer = {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  /** The body as JSON; a body that is none fails the test that reads it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
};

export type Ask = {
  readonly headers?: Record<string, string>;
  /** Sent as JSON, unless it is text or bytes already. */
  readonly body?: unknown;
  readonly signal?: AbortSignal;
};

/** Written for `coverage.ts`, which compares it with the list of routes. */
export const noteCall = (method: string, path: string): void => {
  const file = process.env.CORVI_SUITE_CALLS;
  if (file) appendFileSync(file, `${method} ${new URL(path, "http://server").pathname}\n`);
};

const encoded = (body: unknown): BodyInit =>
  typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Hold an answer, and a request that was taken, to `apps/api/shapes.json`: clients are held to the same file. */
const hold = (method: string, path: string, sent: unknown, status: number, text: string): void => {
  // Of another Corvi, asked through this one, it is the same.
  const pathname = new URL(path, "http://server").pathname.replace(/^\/remote\/[^/]+/, "");
  const body = parsed(text);
  const check = (what: string, value: unknown, shape: Parameters<typeof misfits>[1] | undefined): void => {
    const wrong = shape === undefined ? ["has no shape"] : misfits(value, shape, what);
    if (wrong.length > 0) throw new Error(`${method} ${pathname}, apps/api/shapes.json: ${wrong.join(", ")}`);
  };
  if (status >= 300) return body === undefined ? undefined : check("the refusal", body, "Refusal");
  if (body !== undefined) check("the answer", body, shapeAt("answers", method, pathname));
  const request = typeof sent === "string" ? parsed(sent) : sent;
  if (request !== undefined && !(request instanceof Uint8Array))
    check("the request", request, shapeAt("requests", method, pathname));
};

export type Api = {
  readonly ask: (method: string, path: string, options?: Ask) => Promise<Answer>;
  readonly get: (path: string, options?: Ask) => Promise<Answer>;
  readonly post: (path: string, body?: unknown, options?: Ask) => Promise<Answer>;
  readonly put: (path: string, body?: unknown, options?: Ask) => Promise<Answer>;
  readonly patch: (path: string, body?: unknown, options?: Ask) => Promise<Answer>;
  readonly delete: (path: string, body?: unknown, options?: Ask) => Promise<Answer>;
};

export const apiOf = (url: () => string): Api => {
  const ask = async (method: string, path: string, options: Ask = {}): Promise<Answer> => {
    noteCall(method, path);
    const response = await fetch(`${url()}${path}`, {
      method,
      headers: {
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: encoded(options.body) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      redirect: "manual",
    });
    const text = await response.text();
    hold(method, path, options.body, response.status, text);
    return {
      status: response.status,
      headers: response.headers,
      text,
      get body() {
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(`${method} ${path} answered ${response.status} and no JSON: ${text.slice(0, 300)}`);
        }
      },
    };
  };
  const withBody =
    (method: string) =>
    (path: string, body?: unknown, options: Ask = {}): Promise<Answer> =>
      ask(method, path, body === undefined ? options : { ...options, body });
  return {
    ask,
    get: (path, options) => ask("GET", path, options),
    post: withBody("POST"),
    put: withBody("PUT"),
    patch: withBody("PATCH"),
    delete: withBody("DELETE"),
  };
};
