/**
 * The terminal WebSocket bridge: the frames a page and the server exchange over one socket.
 *
 *   - page to server: binary is what you typed; text is JSON control (`resize`);
 *   - server to page: binary is terminal output; text is JSON control (`snapshot` with the
 *     serialized screen, `reset` when the screen is empty, `exit` when the session is gone and no
 *     reconnect should follow, `detached` when another window took the one live client and this
 *     page must stop streaming until it takes the terminal back).
 */
import { envMs } from "./session-log.ts";

/** A host session the socket drives, with the identity its screen is keyed by. */
export type TerminalSession = {
  readonly sessionId: string;
  readonly incarnation: number;
  /** Start serving this page: the screen's snapshot, then live bytes. A second call is refused:
   * one hub serves one live client. */
  readonly attach: (
    send: (chunk: Uint8Array) => void,
    snapshot: (frame: { readonly data: string; readonly offset: number }) => void,
    onStop: (reason: "exit" | "detached") => void,
  ) => void;
  readonly write: (data: string | Uint8Array) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly kill: () => void;
};

/** What the socket upgrade carries: the session the route already started, at the size the page
 * asked for. Spawning before the upgrade is what lets a failure come back as an HTTP answer the
 * pane can show, instead of a socket that opens and then says nothing. */
export type TerminalSocket = { readonly session: TerminalSession };

/** The part of a server socket the terminal bridge uses, so the transport stays the app's. */
export type TerminalWebSocket = {
  readonly data: TerminalSocket;
  readonly send: (chunk: string | Uint8Array) => void;
  readonly close: () => void;
  /** Bytes queued on the socket but not yet flushed; the page is behind when this grows. Absent on
   * a test's fake socket. */
  readonly bufferedAmount?: number;
};

/** When this much output is queued undelivered, the page is behind. It is re-synced — closed so it
 * reconnects to a fresh snapshot — rather than buffered without bound, which is what keeps a slow
 * consumer from growing the server's memory and pinning it. */
const WS_BACKPRESSURE_BYTES = 1 << 20;
/** How long a fresh page may stay over the bound while its first snapshot drains. A large screen on
 * a slow link leaves the socket queued above the bound at attach, so closing immediately would
 * cycle reconnect-snapshot-reconnect; the grace **rate-limits** that cycle to one per grace rather
 * than removing it. Once the queue has been under the bound, or the grace passes, the steady-state
 * bound applies. A test can shorten it with `CORVI_BACKPRESSURE_GRACE_MS`. */
const WS_BACKPRESSURE_GRACE_MS = 5000;
const backpressureGraceMs = (): number => envMs("CORVI_BACKPRESSURE_GRACE_MS", WS_BACKPRESSURE_GRACE_MS);

/** The control frames the page sends, parsed once. */
type PageControl = { readonly type: "resize"; readonly cols: number; readonly rows: number };

const pageControl = (message: string): PageControl | undefined => {
  try {
    const value = JSON.parse(message) as { type?: unknown; cols?: unknown; rows?: unknown };
    if (value.type === "resize" && typeof value.cols === "number" && typeof value.rows === "number") {
      return {
        type: "resize",
        cols: Math.max(1, Math.floor(value.cols)),
        rows: Math.max(1, Math.floor(value.rows)),
      };
    }
  } catch {
    // not a control frame: ignored
  }
  return undefined;
};

/** The WebSocket handlers `server.ts` installs. */
export const terminalSockets = {
  /** Serve the page: the screen's snapshot first (or `reset` when it is empty), then live bytes.
   * The page sends nothing to start; the server owns the offset. */
  open(ws: TerminalWebSocket): void {
    const { session } = ws.data;
    const openedAt = Date.now();
    let drained = false;
    session.attach(
      (chunk) => {
        const queued = ws.bufferedAmount ?? 0;
        if (!drained && (queued <= WS_BACKPRESSURE_BYTES || Date.now() - openedAt >= backpressureGraceMs())) {
          drained = true;
        }
        // A page that cannot keep up is re-synced from the screen rather than buffered without
        // bound: close it (no `exit`) and its reconnect gets a fresh snapshot.
        if (drained && queued > WS_BACKPRESSURE_BYTES) {
          ws.close();
          return;
        }
        ws.send(chunk);
      },
      ({ data }) => {
        if (data === "") {
          ws.send(
            JSON.stringify({ type: "reset", incarnation: session.incarnation, sessionId: session.sessionId }),
          );
          return;
        }
        ws.send(
          JSON.stringify({
            type: "snapshot",
            data,
            incarnation: session.incarnation,
            sessionId: session.sessionId,
          }),
        );
      },
      (reason) => {
        // Why the page is being let go: `exit` is final (do not reconnect), `detached` means
        // another window took the one live client and this pane may take it back. Both are text
        // control frames, so the gateway bridges them unchanged. An abnormal close (the server
        // died) carries no frame and the page retries.
        try {
          ws.send(JSON.stringify({ type: reason }));
        } catch {
          // the socket is already closing
        }
        ws.close();
      },
    );
  },
  /** A binary frame is pty input bytes and must stay byte-exact; text frames are the page's control
   * channel (only resize today). */
  message(ws: TerminalWebSocket, message: string | Uint8Array): void {
    if (typeof message === "string") {
      const control = pageControl(message);
      if (control === undefined) return;
      ws.data.session.resize(control.cols, control.rows);
      return;
    }
    // Input is bytes, not text: a DEFAULT-encoded (X10) mouse report can carry bytes >= 0x80 that
    // are not valid UTF-8, so the frame is handed through unchanged. Decoding it here would replace
    // those bytes with U+FFFD before the host ever sees them.
    ws.data.session.write(message);
  },
  close(ws: TerminalWebSocket): void {
    ws.data.session.kill();
  },
};
