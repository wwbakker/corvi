/**
 * A Corvi server process that shares nothing with the one you use: the environment that points
 * every path it writes at one directory, and the wait for the line that says where it listens.
 *
 * Used by the server tests (`apps/server/test/helpers.ts`, which re-exports it) and by
 * `bun run sandbox:server` (`scripts/sandbox-server.ts`), so a test server and a sandbox are
 * isolated by the same list — a variable added here isolates both.
 */
import { join } from "node:path";
import { isolatedEnv, withoutPaneVariables } from "./isolation.ts";

/** Environment for a spawned test server: the OS picks the port (`CORVI_PORT=0`), and every
 * path is the file's own tmp dir, so parallel workers share nothing — not the changes, the
 * config, the built page, or the cache file. The variables of a Corvi pane the suite was started
 * from are not passed on (`PANE_VARIABLES`): the server is nobody's pane, and a test sets the ones
 * it needs in `extra`. `ZDOTDIR` points zsh at startup files that do not
 * exist, so the terminals a test drives have the system's plain prompt, not the prompt and
 * plugins of whoever runs the suite — those move the cursor the terminal tests measure. */
export const serverEnv = (
  tmp: string,
  extra: Record<string, string> = {},
): Record<string, string | undefined> => ({
  ...withoutPaneVariables(process.env),
  ...isolatedEnv(tmp),
  CORVI_CACHE: join(tmp, "cache.json"),
  CORVI_PORT: "0",
  ZDOTDIR: join(tmp, "zdotdir"),
  ...extra,
});

/** The line a server prints once it listens: `corvi on <url>/` (apps/server/src/server.ts). */
const READY_LINE = /corvi on (http:\/\/127\.0\.0\.1:\d+)\//;

/** Follow a spawned server's stdout and resolve with where it listens, without a trailing slash,
 * once it says so. Readiness is the server's own line rather than a poll of a guessed port.
 *
 * The stream is read for the server's whole life, also after the line: a pipe nobody reads fills
 * up, and a long-running server writing to it then blocks. `forward` is handed everything read (a
 * sandbox passes its server's output through). Rejects when the server exits or its output ends
 * before the line, or when `timeoutMs` passes without it, quoting what it had said. */
export const followServerUrl = (
  server: { readonly stdout: ReadableStream<Uint8Array>; readonly exited: Promise<number> },
  options: { readonly forward?: (text: string) => void; readonly timeoutMs?: number } = {},
): Promise<string> =>
  new Promise<string>((resolveUrl, reject) => {
    let seen = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (act: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      act();
    };
    const exitedEarly = (): void =>
      settle(() => reject(new Error(`the server exited before it was up:\n${seen}`)));
    if (options.timeoutMs !== undefined) {
      const timeoutMs = options.timeoutMs;
      timer = setTimeout(
        () => settle(() => reject(new Error(`the server did not come up within ${timeoutMs}ms:\n${seen}`))),
        timeoutMs,
      );
    }
    void server.exited.then(exitedEarly, exitedEarly);
    void (async (): Promise<void> => {
      const decoder = new TextDecoder();
      for await (const chunk of server.stdout) {
        const text = decoder.decode(chunk, { stream: true });
        options.forward?.(text);
        if (settled) continue;
        seen += text;
        const url = READY_LINE.exec(seen)?.[1];
        if (url !== undefined) settle(() => resolveUrl(url));
      }
      exitedEarly();
    })().catch(exitedEarly);
  });
