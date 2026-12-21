/**
 * Requests between a server and a worker on another machine, over one framed connection: the
 * second of a worker's two, beside the one its sessions use, so a large copy never delays a
 * keystroke.
 *
 * Either side may ask. A request is a JSON text frame and so is its answer; bytes that go with a
 * request (an archive to unpack) or with its answer (an archive that was packed) are binary
 * frames that name the request, ended by an `end` frame. The connection is whatever carries
 * frames: this file knows no WebSocket.
 */

/** What carries frames: a WebSocket on either side, or a pair of these in a test. */
export type FrameTransport = {
  readonly send: (frame: string | Uint8Array) => void;
  /** Resolves once what was sent has left this process's buffers, where the carrier can say. */
  readonly drained?: () => Promise<void>;
  readonly onFrame: (listener: (frame: string | Uint8Array) => void) => void;
  readonly onClose: (listener: () => void) => void;
  readonly close: () => void;
};

/** The bytes that come with a request, as its handler reads them, and where it writes the bytes
 * that go with its answer. */
export type RpcStreams = {
  readonly incoming: AsyncIterable<Uint8Array>;
  readonly write: (chunk: Uint8Array) => Promise<void>;
};

export type RpcHandler = (params: Record<string, unknown>, streams: RpcStreams) => Promise<unknown>;

/** The other side said no, or went away. */
export class RpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcError";
  }
}

const TO_HANDLER = 0;
const TO_CALLER = 1;

/** A queue of chunks read as an async iterable, ended or failed from outside. */
const chunkQueue = (): {
  readonly push: (chunk: Uint8Array) => void;
  readonly end: (error?: Error) => void;
  readonly chunks: AsyncIterable<Uint8Array>;
} => {
  const held: Uint8Array[] = [];
  let done = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  const signal = (): void => {
    wake?.();
    wake = undefined;
  };
  return {
    push: (chunk) => {
      held.push(chunk);
      signal();
    },
    end: (error) => {
      done = true;
      failure = error;
      signal();
    },
    chunks: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = held.shift();
          if (next !== undefined) yield next;
          else if (failure !== undefined) throw failure;
          else if (done) return;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    },
  };
};

const binaryFrame = (direction: number, id: number, chunk: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(5 + chunk.length);
  frame[0] = direction;
  new DataView(frame.buffer).setUint32(1, id);
  frame.set(chunk, 5);
  return frame;
};

export type RpcPeer = {
  /** Ask the other side. `send` is the bytes that go with the request; `receive` gets the bytes
   * that come with the answer, before the answer itself. */
  readonly call: (
    type: string,
    params?: Record<string, unknown>,
    streams?: {
      readonly send?: AsyncIterable<Uint8Array>;
      readonly receive?: (chunk: Uint8Array) => void | Promise<void>;
    },
  ) => Promise<unknown>;
  readonly isClosed: () => boolean;
  readonly close: () => void;
};

/** One side of the connection: it answers `handlers` and asks through `call`. */
export const rpcPeer = (
  transport: FrameTransport,
  handlers: Readonly<Record<string, RpcHandler>>,
): RpcPeer => {
  let nextId = 0;
  let closed = false;
  const pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
      readonly receive?: (chunk: Uint8Array) => void | Promise<void>;
      /** What `receive` is still doing: the answer waits for it. */
      receiving: Promise<void>;
    }
  >();
  const serving = new Map<number, ReturnType<typeof chunkQueue>>();

  const sendJson = (message: Record<string, unknown>): void => transport.send(JSON.stringify(message));

  const serve = (id: number, type: string, params: Record<string, unknown>): void => {
    const incoming = chunkQueue();
    serving.set(id, incoming);
    const handler = handlers[type];
    const answer =
      handler === undefined
        ? Promise.reject(new Error(`no such request: ${type}`))
        : handler(params, {
            incoming: incoming.chunks,
            write: async (chunk) => {
              transport.send(binaryFrame(TO_CALLER, id, chunk));
              await transport.drained?.();
            },
          });
    answer
      .then((value) => sendJson({ k: "res", id, ok: true, value }))
      .catch((error: unknown) =>
        sendJson({ k: "res", id, ok: false, error: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => serving.delete(id));
  };

  transport.onFrame((frame) => {
    if (typeof frame !== "string") {
      if (frame.length < 5) return;
      const id = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
      const chunk = frame.subarray(5);
      if (frame[0] === TO_HANDLER) serving.get(id)?.push(chunk);
      else {
        const waiter = pending.get(id);
        if (waiter?.receive !== undefined) {
          const receive = waiter.receive;
          waiter.receiving = waiter.receiving.then(() => receive(chunk));
          // Its failure is the call's, read when the answer arrives: until then it is not unhandled.
          waiter.receiving.catch(() => undefined);
        }
      }
      return;
    }
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(frame) as Record<string, unknown>;
    } catch {
      return;
    }
    const id = typeof message.id === "number" ? message.id : -1;
    if (message.k === "req" && typeof message.type === "string")
      serve(id, message.type, (message.params as Record<string, unknown> | undefined) ?? {});
    else if (message.k === "end")
      serving.get(id)?.end(typeof message.error === "string" ? new RpcError(message.error) : undefined);
    else if (message.k === "res") {
      const waiter = pending.get(id);
      if (waiter === undefined) return;
      pending.delete(id);
      // Every byte that came with the answer is delivered before the answer is.
      void waiter.receiving
        .then(() =>
          message.ok === true
            ? waiter.resolve(message.value)
            : waiter.reject(new RpcError(typeof message.error === "string" ? message.error : "refused")),
        )
        .catch((error: unknown) => waiter.reject(error instanceof Error ? error : new Error(String(error))));
    }
  });

  transport.onClose(() => {
    closed = true;
    const gone = new RpcError("the worker connection closed");
    for (const waiter of pending.values()) waiter.reject(gone);
    pending.clear();
    for (const incoming of serving.values()) incoming.end(gone);
    serving.clear();
  });

  return {
    isClosed: () => closed,
    close: () => transport.close(),
    call: (type, params = {}, streams = {}) => {
      if (closed) return Promise.reject(new RpcError("the worker connection is closed"));
      const id = ++nextId;
      const answered = new Promise<unknown>((resolve, reject) => {
        pending.set(id, {
          resolve,
          reject,
          ...(streams.receive === undefined ? {} : { receive: streams.receive }),
          receiving: Promise.resolve(),
        });
      });
      sendJson({ k: "req", id, type, params });
      const send = streams.send;
      if (send !== undefined) {
        void (async () => {
          for await (const chunk of send) {
            if (closed) return;
            transport.send(binaryFrame(TO_HANDLER, id, chunk));
            await transport.drained?.();
          }
          if (!closed) sendJson({ k: "end", id });
        })().catch((error: unknown) => {
          // The handler is told its bytes will not come, so it does not wait for them.
          if (!closed)
            sendJson({ k: "end", id, error: error instanceof Error ? error.message : String(error) });
          const waiter = pending.get(id);
          pending.delete(id);
          waiter?.reject(error instanceof Error ? error : new Error(String(error)));
        });
      } else sendJson({ k: "end", id });
      return answered;
    },
  };
};
