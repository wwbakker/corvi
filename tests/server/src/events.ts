/** The server's event stream, as a client that stays connected reads it. */
import { budget, waitFor } from "@corvi/test-support/wait";
import { noteCall } from "./api.ts";

export type ServerEvent = { readonly event: string; readonly data: string };

export type EventStream = {
  readonly status: number;
  readonly headers: Headers;
  /** Everything received so far. */
  readonly received: readonly ServerEvent[];
  /** Wait for an event, also one that came already since `after`. */
  readonly next: (accept: (event: ServerEvent) => boolean, after?: number) => Promise<ServerEvent>;
  readonly ended: Promise<void>;
  readonly close: () => void;
};

/** One block of the stream as an event; a comment, such as a sign of life, is none. */
const parsed = (block: string): ServerEvent | undefined => {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  return data.length === 0 ? undefined : { event, data: data.join("\n") };
};

export const openEvents = async (url: string, path = "/api/events"): Promise<EventStream> => {
  noteCall("GET", path);
  const stop = new AbortController();
  const response = await fetch(`${url}${path}`, { signal: stop.signal });
  const received: ServerEvent[] = [];
  const ended = (async (): Promise<void> => {
    if (response.body === null) return;
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      rest += decoder.decode(chunk, { stream: true });
      const blocks = rest.split("\n\n");
      rest = blocks.pop() ?? "";
      for (const block of blocks) {
        const event = parsed(block);
        if (event !== undefined) received.push(event);
      }
    }
  })().catch(() => undefined);
  return {
    status: response.status,
    headers: response.headers,
    received,
    next: async (accept, after = 0) => {
      await waitFor(
        "an event on the stream",
        () => Promise.resolve(received.slice(after).some(accept)),
        budget(10_000),
      ).catch(() => {
        throw new Error(`no such event; received ${JSON.stringify(received.slice(after))}`);
      });
      return received.slice(after).find(accept) as ServerEvent;
    },
    ended,
    close: () => stop.abort(),
  };
};
