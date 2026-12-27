import { type JSX, useCallback, useRef, useState } from "react";
import { pageFocused } from "./desk.ts";
import { useServerEvent } from "./events.ts";
import { hostOf } from "./host.ts";
import { changeKey } from "./sources/sources.ts";
import type { NoticeDto } from "@corvi/contracts/event-log";
import type { TerminalWindow } from "../domain/terminal.ts";
import { nameOf, whoseOf, windowsKey, type Whose } from "./whose.ts";

/**
 * What a window wanting you turns into: a native notification in the app's window, the browser's
 * own where there is no host, and a toast in the page either way.
 *
 * The server does the detecting — it already reads the agent status every tick — and says what
 * happened on the `notify` event. The page does the deciding, because only the page knows what is
 * on screen; the host does the showing (the app's Electron window, packages/ui-corvi/src/domain/host.ts), because
 * only it can raise the window and play the sound the notification setting asks for.
 *
 * A remote workspace's notification arrives the other way around: the local server's fan-in
 * re-emits the remote's `notify` on the local stream under the `source` envelope, so this hears
 * both and tells them apart by the source it carries (`noticeOf`).
 */
import type { HostNotice } from "../domain/host.ts";

/** The server's `notify` payload, and the source it came from: the local workspace id for a remote
 * one, which the page sets from the `source` envelope. */
export type Notice = NoticeDto & { readonly source?: string };

/** The key of whose windows the notice is about; "" for an event of nobody's. */
const keyOf = (notice: Notice): string => {
  const whose = whoseOf(notice);
  return whose === undefined ? "" : windowsKey(whose);
};

/** What the page shows that a notice can be about. */
export type OnScreen = {
  readonly source: string;
  readonly whose: Whose | undefined;
  /** Whether that change's or project's terminal is on screen: alone, or beside a view in the panel —
   * not under a view that takes the whole page. */
  readonly terminalShown: boolean;
  readonly windows: readonly TerminalWindow[];
  /** Whether the project's Orchestrator view is, which shows the orchestrator's only window. */
  readonly orchestratorShown: boolean;
};

/** The suppression rule, pure so it can be pinned: notify unless you are actually looking at the
 * window that wants you — its change, its terminal on screen, that window, and a document that is
 * visible and focused. Backgrounded, minimized, another change or another page: notify. */
export const shouldNotify = (looking: { viewing: boolean; visible: boolean; focused: boolean }): boolean =>
  !(looking.viewing && looking.visible && looking.focused);

/** Whether the page is showing exactly the window that wants you. Both halves of a change's or a
 * project's identity are compared: a local one and a remote one sharing an id are different, so
 * neither is mistaken for the one you are looking at (which would wrongly silence its notice). */
export const isViewing = (onScreen: OnScreen, notice: Notice): boolean => {
  const about = whoseOf(notice);
  const { whose } = onScreen;
  // The page's list may still hold a window that just closed; its end is not on screen.
  if (notice.closed === true || about === undefined || whose === undefined) return false;
  if (onScreen.source !== (notice.source ?? "")) return false;
  if (about.role === "orchestrator")
    return (
      onScreen.orchestratorShown &&
      whose.role === "project" &&
      whose.workspace === about.workspace &&
      whose.project === about.project
    );
  return (
    windowsKey(whose) === windowsKey(about) &&
    onScreen.terminalShown &&
    onScreen.windows.some((window) => window.active && window.id === notice.window)
  );
};

/** The kinds whose notice names a window and why it wants you. */
const ABOUT_A_WINDOW: readonly string[] = ["agent.input", "agent.done", "script.ended"];

/** The notification's words: the session's name, and what it said — or, when it said nothing,
 * why it stopped. A window that needs your input says so first, because that is the news: the
 * text after it is the question or the prompt. */
export const noticeText = (notice: Notice): { title: string; body: string } => {
  const note = notice.note?.trim();
  // An event of any kind but a window's carries its own sentence.
  if (notice.kind !== undefined && !ABOUT_A_WINDOW.includes(notice.kind))
    return { title: notice.label, body: note || "" };
  switch (notice.reason) {
    case "input":
      return { title: notice.label, body: note ? `Needs your input: ${note}` : "needs your input" };
    case "done":
      return { title: notice.label, body: note || "done" };
    default:
      return { title: notice.label, body: note || "waiting for you" };
  }
};

/** The event that carries a notice, read into the notice and its source. A local `notify` is the
 * payload itself, with no source; a remote one rides the fan-in's `source` envelope, whose inner
 * `event` must be `notify` and whose `data` is the same payload. Undefined for anything else — an
 * unreadable notice is no notice, and a `source` envelope for another event is not this one. */
export const noticeOf = (
  event: "notify" | "source",
  data: string,
): { notice: Notice; source: string } | undefined => {
  try {
    if (event === "notify") return { notice: JSON.parse(data) as Notice, source: "" };
    const envelope = JSON.parse(data) as { source?: unknown; event?: unknown; data?: unknown };
    if (envelope.event !== "notify" || typeof envelope.source !== "string") return undefined;
    const notice = JSON.parse(typeof envelope.data === "string" ? envelope.data : "") as Notice;
    return { notice, source: envelope.source };
  } catch {
    return undefined;
  }
};

/** The window a click opens: none, when it closed and only its change or project is left. */
const windowToOpen = (notice: Notice): string => (notice.closed === true ? "" : (notice.window ?? ""));

/** Where the notice comes from: the change or the project, named by its server when it is not this
 * one's; the server alone for an event of neither. */
const whereOf = (notice: Notice): string => {
  const whose = whoseOf(notice);
  return [notice.source, whose === undefined ? undefined : nameOf(whose)]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
};

/** The notification key: stable per (source, change, window), so two servers that mint the same
 * change id and window id do not replace each other's banner. The separator is the one
 * `changeKey` uses — a newline, which no id can contain — because hyphens are legal in workspace
 * and change ids and would let ("a", "b-c") and ("a-b", "c") collide. */
const noticeKey = (notice: Notice): string =>
  [
    changeKey(notice.source ?? "", keyOf(notice)),
    // Events of no window replace only their own kind's banner.
    notice.window ?? notice.kind ?? "",
  ].join("\n");

/** The payload the host shows, and the click-back it carries. Pure, so the source a remote notice
 * carries — and the key that keeps two sources' banners apart — is pinned. */
export const hostNotice = (notice: Notice, text: { title: string; body: string }): HostNotice => ({
  kind: "notify",
  id: noticeKey(notice),
  title: text.title,
  // Two servers can mint the same id, so the banner says which one, as the toast does.
  subtitle: whereOf(notice),
  body: text.body,
  sound: notice.sound,
  ...(notice.reason === undefined ? {} : { reason: notice.reason }),
  // The host gives it back as it is when the notification is clicked (`whoseOfKey`).
  change: keyOf(notice),
  window: windowToOpen(notice),
  source: notice.source ?? "",
});

/** Show it where it can be shown. The host bridge is the app window (Electron, the same
 * `window.corviHost` shape on both platforms); the browser's Notification is for a page in a real
 * browser; and no path is an error, because the toast is always there. */
function deliver(notice: Notice, text: { title: string; body: string }, onOpen: () => void): void {
  const host = hostOf();
  if (host) {
    host.notify(hostNotice(notice, text));
    return;
  }
  if (typeof Notification === "undefined") return;
  const show = (): void => {
    const shown = new Notification(text.title, {
      body: text.body,
      tag: noticeKey(notice),
    });
    shown.onclick = () => {
      window.focus();
      onOpen();
    };
  };
  if (Notification.permission === "granted") show();
  else if (Notification.permission !== "denied") {
    void Notification.requestPermission().then((permission) => {
      if (permission === "granted") show();
    });
  }
}

/** The page's half of the notification system: hear, decide, show, and put the remains on
 * screen. */
export function Notifier({
  onScreen,
  onOpen,
}: {
  readonly onScreen: OnScreen;
  /** Where a click should take you: the source, whose windows (undefined for an event of nobody's), and
   * the window (empty when it closed). */
  readonly onOpen: (source: string, whose: Whose | undefined, window: string) => void;
}): JSX.Element | null {
  const [toast, setToast] = useState<Notice | null>(null);
  // The listener subscribes once; what it needs to decide changes every render, so it reads the
  // latest from here rather than being rebuilt (and resubscribed) each time.
  const latest = useRef({ onScreen, onOpen });
  latest.current = { onScreen, onOpen };

  // One handler for both spellings — a local `notify`, and a remote `notify` carried in the
  // fan-in's `source` envelope. The source is the only difference; the decision and the showing
  // are the same.
  const hear = useCallback((event: "notify" | "source", data: string): void => {
    const parsed = noticeOf(event, data);
    if (!parsed) return;
    const notice: Notice = { ...parsed.notice, source: parsed.source };
    const now = latest.current;
    if (
      !shouldNotify({
        viewing: isViewing(now.onScreen, notice),
        visible: document.visibilityState === "visible",
        focused: pageFocused(),
      })
    ) {
      return;
    }
    // A toast only: the desktop stays quiet.
    if (notice.level !== "toast")
      deliver(notice, noticeText(notice), () =>
        now.onOpen(parsed.source, whoseOf(notice), windowToOpen(notice)),
      );
    setToast(notice);
  }, []);

  useServerEvent(
    "notify",
    useCallback((data: string) => hear("notify", data), [hear]),
  );
  useServerEvent(
    "source",
    useCallback((data: string) => hear("source", data), [hear]),
  );

  if (!toast) return null;
  const text = noticeText(toast);
  const where = whereOf(toast);
  return (
    <div
      className="toast"
      role="button"
      tabIndex={0}
      // Keeps the focus where it was: the toast floats over a terminal, and taking the keyboard
      // away to dismiss it would leave a terminal you have to click before typing again. The
      // same reason as the actions menu's button (packages/ui-corvi/src/app-root/ui/Menu.tsx).
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onOpen(toast.source ?? "", whoseOf(toast), windowToOpen(toast));
        setToast(null);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        onOpen(toast.source ?? "", whoseOf(toast), windowToOpen(toast));
        setToast(null);
      }}
    >
      <button
        className="toast-close"
        title="dismiss"
        onClick={(e) => {
          e.stopPropagation();
          setToast(null);
        }}
      >
        ✕
      </button>
      <span className="toast-title">{text.title}</span>
      {text.body && <span className="toast-body">{text.body}</span>}
      {where && <span className="toast-where">{where}</span>}
    </div>
  );
}
