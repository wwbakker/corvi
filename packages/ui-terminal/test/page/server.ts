/**
 * The pane's test server, run under Node (the host's pty output never reaches Bun): the test
 * page, a host session per `POST /sessions?name=`, the terminal socket the pane attaches to, and
 * a store for dropped files. It drives the real host and session bridge from `@corvi/terminals`
 * with no Corvi server around them: every session belongs to one stand-in change, and no
 * window registry is asked anything.
 *
 *   node server.ts --bundle <dir with page.js and page.css> --dir <the sessions' parent directory>
 *
 * `POST /sockets/hold` keeps the sockets asked for from then on connecting, until
 * `POST /sockets/release`.
 *
 * It says `pane test server on <url>` once it listens. The host it starts is the state directory's
 * (`XDG_STATE_HOME`); the test shuts it down.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import { workerClient } from "@corvi/terminals/node/workers";
import { openSession } from "@corvi/terminals/node/session";
import { terminalSockets, type TerminalSocket } from "@corvi/terminals/node/terminal-socket";

const CHANGE = "pane-test";

const { values } = parseArgs({ options: { bundle: { type: "string" }, dir: { type: "string" } } });
if (values.bundle === undefined || values.dir === undefined) {
  console.error("usage: server.ts --bundle <dir> --dir <dir>");
  process.exit(2);
}
const bundle = values.bundle;
const root = values.dir;

/** A session's working directory: the shell starts there and its dropped files are kept there. */
const sessionDir = (name: string): string => join(root, basename(name));

const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><link rel="stylesheet" href="/page.css" /></head>
  <body><div id="root"></div><script type="module" src="/page.js"></script></body>
</html>
`;

const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const bodyOf = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/** Resolves when new sockets may open: at once, except while a test holds them. */
let mayOpen = Promise.withResolvers<void>();
mayOpen.resolve();

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(html);
      return;
    }
    if (request.method === "GET" && (url.pathname === "/page.js" || url.pathname === "/page.css")) {
      const type = url.pathname.endsWith(".js") ? "text/javascript" : "text/css";
      response.writeHead(200, { "content-type": type });
      response.end(await readFile(join(bundle, url.pathname.slice(1))));
      return;
    }
    if (request.method === "POST" && url.pathname === "/sessions") {
      const name = url.searchParams.get("name") ?? "";
      const cwd = sessionDir(name);
      await mkdir(cwd, { recursive: true });
      await (
        await workerClient(LOCAL_WORKER)
      ).open(name, {
        cwd,
        command: [process.env.SHELL ?? "/bin/sh"],
        metadata: { change: CHANGE },
      });
      json(response, 200, { dir: cwd });
      return;
    }
    if (request.method === "POST" && url.pathname === "/sockets/hold") {
      mayOpen = Promise.withResolvers<void>();
      json(response, 200, {});
      return;
    }
    if (request.method === "POST" && url.pathname === "/sockets/release") {
      mayOpen.resolve();
      json(response, 200, {});
      return;
    }
    if (request.method === "POST" && url.pathname === "/terminal/attachments") {
      const dir = join(sessionDir(url.searchParams.get("session") ?? ""), ".attachments");
      const path = join(dir, basename(url.searchParams.get("name") ?? "upload"));
      await mkdir(dir, { recursive: true });
      await writeFile(path, await bodyOf(request));
      json(response, 200, { path });
      return;
    }
    json(response, 404, { error: `no route for ${request.method} ${url.pathname}` });
  })().catch((error: unknown) => {
    // The cause goes to stderr, which the test quotes when it fails; the page only learns it failed.
    console.error(error);
    json(response, 500, { error: "internal error" });
  });
});

/** The socket's frames go through the bridge's own handlers, as the app server's do. */
const sockets = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  // Node stops listening for the raw socket's errors at an upgrade, and the session is opened
  // before the handshake: a page that goes away meanwhile (a reload, a close) must not take the
  // server down with an unhandled reset.
  socket.on("error", () => socket.destroy());
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname !== "/terminal/socket") {
    socket.destroy();
    return;
  }
  const size = {
    cols: Number(url.searchParams.get("cols")) || 80,
    rows: Number(url.searchParams.get("rows")) || 24,
  };
  const opened = mayOpen.promise.then(() =>
    openSession(LOCAL_WORKER, url.searchParams.get("session") ?? "", size, () => false),
  );
  opened.then(
    (session) => {
      if (socket.destroyed) {
        session.kill();
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws: WebSocket) => {
        const data: TerminalSocket = { session };
        const bridged = {
          data,
          send: (chunk: string | Uint8Array) => ws.send(chunk),
          close: () => ws.close(),
          get bufferedAmount() {
            return ws.bufferedAmount;
          },
        };
        ws.on("message", (message: Buffer, isBinary: boolean) =>
          terminalSockets.message(bridged, isBinary ? new Uint8Array(message) : message.toString()),
        );
        ws.on("close", () => terminalSockets.close(bridged));
        ws.on("error", () => ws.terminate());
        terminalSockets.open(bridged);
      });
    },
    (error: unknown) => {
      console.error(error);
      socket.end("HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\n\r\n");
    },
  );
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  console.log(`pane test server on http://127.0.0.1:${address.port}`);
});
