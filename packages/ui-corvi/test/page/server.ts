/**
 * The Corvi UI's test server: the test page (`main.tsx`, bundled with the UI's stylesheet) and a
 * small fake of the API it reads, without the Corvi server. One workspace, one change in it with
 * one terminal window, and an event stream that stays open and says nothing. Every other API path
 * answers 404 with the `{ error }` the client reads, which the UI shows as that read's failure.
 *
 * The answers are shaped as the real server's (`@corvi/contracts/api`); the client decodes them, so
 * a drift fails the page rather than passing a test against a shape the app no longer reads.
 */
import { join } from "node:path";

/** The one change the fake knows, and the window its terminal shows. */
export const CHANGE = { id: "demo", title: "Demo change" } as const;
export const WINDOW = { id: "@1", pane: "%7", label: "shell" } as const;
export const TERMINAL_URL = `/api/changes/${CHANGE.id}/terminal/socket`;

const change = {
  id: CHANGE.id,
  branch: CHANGE.id,
  checkouts: [],
  title: CHANGE.title,
  titleEdited: true,
  state: "Implementation",
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: 1,
  formatVersion: 2,
};

const window = {
  index: 0,
  id: WINDOW.id,
  label: WINDOW.label,
  detail: "~",
  attention: false,
  active: true,
  activity: false,
  panes: [WINDOW.pane],
  activePane: WINDOW.pane,
};

/** The GET answers the UI reads to draw the shell, the home page and the change. */
const answers: Readonly<Record<string, unknown>> = {
  "/api/devices/session": { authenticated: true, local: true },
  "/api/power": { phase: "disarmed", agents: [] },
  "/api/changes": [change],
  [`/api/changes/${CHANGE.id}`]: change,
  [`/api/changes/${CHANGE.id}/terminal`]: { url: TERMINAL_URL },
  "/api/workspaces": { workspaces: [{ id: "default", name: "Default workspace" }], platform: "linux" },
  "/api/pages": { pages: [] },
  "/api/terminals": { [CHANGE.id]: [window] },
  "/api/remotes/availability": { instance: "ui-corvi-test", revision: 0, availability: [] },
  "/api/app/update": {
    eligible: false,
    reason: "not running as the installed app",
    behind: 0,
    commits: [],
    progress: null,
    restartPending: false,
  },
};

const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><link rel="stylesheet" href="/page.css" /></head>
  <body><div id="root"></div><script type="module" src="/page.js"></script></body>
</html>
`;

export type FakeCorvi = {
  readonly url: string;
  /** The API requests the page made, as `METHOD /path`, in order. */
  readonly requests: readonly string[];
  readonly stop: () => Promise<void>;
};

/** Serve the bundle in `bundle` (its `page.js` and `page.css`) and the fake API. */
export const startFakeCorvi = (bundle: string): FakeCorvi => {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/page.js" || url.pathname === "/page.css") {
        return new Response(Bun.file(join(bundle, url.pathname.slice(1))));
      }
      if (!url.pathname.startsWith("/api/")) {
        // The UI's routes are the page's: every other path is the app, which reads its view off it.
        if (url.pathname.startsWith("/fonts/")) return new Response(null, { status: 404 });
        return new Response(html, { headers: { "content-type": "text/html" } });
      }
      requests.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/api/events") {
        // Open and silent: no change happens behind the page's back.
        return new Response(new ReadableStream({ start: () => undefined }), {
          headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
        });
      }
      const answer = request.method === "GET" ? answers[url.pathname] : undefined;
      if (answer === undefined) {
        return Response.json({ error: `the fake has no ${request.method} ${url.pathname}` }, { status: 404 });
      }
      return Response.json(answer);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    stop: () => server.stop(true),
  };
};
