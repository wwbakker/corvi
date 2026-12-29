/** A WebSocket to the server under test, with everything it received kept. */
import { budget, waitFor } from "@corvi/test-support/wait";
import { noteCall } from "./api.ts";

export type Socket = {
  /** Every message so far: text as it came, bytes as bytes. */
  readonly received: readonly (string | Uint8Array)[];
  /** The text of all messages, bytes read as UTF-8. */
  readonly text: () => string;
  readonly send: (data: string | Uint8Array) => void;
  readonly until: (what: string, accept: (socket: Socket) => boolean) => Promise<void>;
  /** Settles when the socket is closed, by either side. */
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
  readonly close: () => void;
};

/** Open a socket on a path of the server; one that is refused fails, with the reason that is known. */
export const openSocket = async (
  url: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Socket> => {
  noteCall("GET", path);
  const ws = new WebSocket(`${url.replace(/^http/, "ws")}${path}`, { headers } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  const received: (string | Uint8Array)[] = [];
  ws.addEventListener("message", ({ data }: MessageEvent<string | ArrayBuffer>) => {
    received.push(typeof data === "string" ? data : new Uint8Array(data));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason }));
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    void closed.then(({ code, reason }) => reject(new Error(`${path} was refused: ${code} ${reason}`)));
  });
  const socket: Socket = {
    received,
    text: () => {
      const decoder = new TextDecoder();
      return received
        .map((data) => (typeof data === "string" ? data : decoder.decode(data, { stream: true })))
        .join("");
    },
    send: (data) => ws.send(typeof data === "string" ? data : new Uint8Array(data)),
    until: async (what, accept) => {
      await waitFor(what, () => Promise.resolve(accept(socket)), budget(15_000));
    },
    closed,
    close: () => ws.close(),
  };
  return socket;
};
