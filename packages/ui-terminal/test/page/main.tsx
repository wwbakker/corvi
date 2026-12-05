/**
 * The pane's test page: one `TerminalPane` on a host session the test server opened, named by
 * `?session=`. The page stands in for the app around the pane: its fonts are the browser's
 * monospace, its preferences live in localStorage, and a dropped file goes to the test server.
 */
import { createRoot } from "react-dom/client";
import type { Platform } from "@corvi/terminals/model";
import { TerminalPane } from "../../src/TerminalPane.tsx";
import type { TerminalPage } from "../../src/page.ts";
import type { TerminalUpload } from "../../src/payload.ts";

const session = new URL(location.href).searchParams.get("session") ?? "main";

const page: TerminalPage = {
  fontFamily: () => "monospace",
  loadSymbolsFont: async () => false,
  getPref: (key) => localStorage.getItem(key),
  setPref: (key, value) => localStorage.setItem(key, value),
};

const platform: Platform = /mac/i.test(navigator.platform)
  ? "mac"
  : /linux/i.test(navigator.platform)
    ? "linux"
    : "other";

const attach = async (upload: TerminalUpload): Promise<string> => {
  const response = await fetch(
    `/terminal/attachments?session=${encodeURIComponent(session)}&name=${encodeURIComponent(upload.name)}`,
    { method: "POST", body: upload.blob },
  );
  const body = (await response.json()) as { path?: string; error?: string };
  if (!response.ok || body.path === undefined)
    throw new Error(body.error ?? `upload failed (${response.status})`);
  return body.path;
};

createRoot(document.getElementById("root")!).render(
  <TerminalPane
    owner={{ role: "change", changeId: "pane-test", attach }}
    url="/terminal/socket"
    sessionId={session}
    error={null}
    visible
    platform={platform}
    page={page}
  />,
);
