/** Asking the server under test: the answer with its status, and a note of what was asked. */
import { appendFileSync } from "node:fs";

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
