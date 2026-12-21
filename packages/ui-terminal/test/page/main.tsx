/**
 * The pane's test page: one `TerminalPane` on a host session the test server opened, named by
 * `?session=`. The page stands in for the app around the pane: its fonts are the browser's
 * monospace, its text size lives in localStorage, and a dropped file goes to the test server.
 */
import { useState, type JSX, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Platform, TextSizeChange } from "@corvi/terminals/model";
import { TerminalPane } from "../../src/TerminalPane.tsx";
import type { TerminalPage } from "../../src/page.ts";
import type { TerminalUpload } from "../../src/payload.ts";

const query = new URL(location.href).searchParams;
const session = query.get("session") ?? "main";
/** `?other=<session>`: a button that switches the pane between the two, as a window tab does. */
const other = query.get("other");
/** `?unnamed=1`: the pane starts without a session, as before the window list has answered; the same
 * button then names `session`. */
const unnamed = query.get("unnamed") === "1";
/** `?beside=form`: the pane sits beside a field that has the keyboard, and must not take it. */
const besideForm = query.get("beside") === "form";
/** `?controls=1`: buttons that hide and show the pane, ask it to take the focus, and change the
 * text size from outside it. */
const controls = query.get("controls") === "1";

const SIZE_KEY = "corvi:terminal-font-size";
let size = Number(localStorage.getItem(SIZE_KEY) ?? 13);
const sizeListeners = new Set<() => void>();
const sizeAfter = (change: TextSizeChange): number =>
  change === "reset" ? 13 : change === "larger" ? Math.min(32, size + 1) : Math.max(8, size - 1);

const page: TerminalPage = {
  fontFamily: () => "monospace",
  loadSymbolsFont: async () => false,
  fontSize: {
    read: () => size,
    subscribe: (listener) => {
      sizeListeners.add(listener);
      return () => {
        sizeListeners.delete(listener);
      };
    },
    can: (change) => sizeAfter(change) !== size,
    change: (change) => {
      size = sizeAfter(change);
      localStorage.setItem(SIZE_KEY, String(size));
      for (const listener of sizeListeners) listener();
    },
  },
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

/** A control's click leaves the focus where it was, so a test sees only what the pane does with it. */
const keepFocus = (event: MouseEvent): void => event.preventDefault();

function TestPage(): JSX.Element {
  const [visible, setVisible] = useState(true);
  const [focusRequest, setFocusRequest] = useState(0);
  const [shown, setShown] = useState<string | null>(unnamed ? null : session);
  return (
    <>
      {controls && (
        <div onMouseDown={keepFocus}>
          <button onClick={() => setVisible((shown) => !shown)}>{visible ? "Hide pane" : "Show pane"}</button>
          <button onClick={() => setFocusRequest((n) => n + 1)}>Request focus</button>
          <button onClick={() => page.fontSize.change("larger")}>Larger elsewhere</button>
        </div>
      )}
      {(other !== null || unnamed) && (
        <div onMouseDown={keepFocus}>
          <button onClick={() => setShown((now) => (now === session ? other : session))}>
            Switch session
          </button>
        </div>
      )}
      {besideForm && <input className="beside" aria-label="answer" autoFocus />}
      {/* Hidden by the page around it, as the app's change page does. */}
      <div hidden={!visible}>
        <TerminalPane
          owner={{ role: "change", changeId: "pane-test", attach }}
          url="/terminal/socket"
          sessionId={shown}
          error={null}
          visible={visible}
          focusRequest={focusRequest}
          takeFocus={!besideForm}
          platform={platform}
          page={page}
        />
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<TestPage />);
