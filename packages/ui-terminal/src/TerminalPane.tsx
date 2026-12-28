import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Terminal } from "@xterm/xterm";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { ImageAddon } from "@xterm/addon-image";
import { SearchAddon } from "@xterm/addon-search";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { csiuFor, textSizeChord, type Platform } from "@corvi/terminals/model";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import { shouldKeepSocket } from "./socketTarget.ts";
import type { TerminalLinks, TerminalPage } from "./page.ts";
import type { TerminalUpload } from "./payload.ts";
import { KittyImageShelf, KittyImageShelfContext } from "./kittyImages.ts";
import {
  QuietClipboardProvider,
  REDRAW_NUDGE_MS,
  SCROLLBACK,
  SHOW_CURSOR,
  clampSelectionEnd,
  copySelection,
  fitTerminal,
  terminalTheme,
} from "./xtermHelpers.ts";
import { useTerminalUploads } from "./useTerminalUploads.ts";
import { TerminalPostScreenOverlays, TerminalPreScreenOverlays } from "./TerminalOverlays.tsx";

/** A URL a click may open: a web page. */
const isWebUrl = (url: string): boolean => /^https?:\/\/\S+$/i.test(url);

/** Links without a page to say where: a new browser window. */
const WINDOW_LINKS: TerminalLinks = {
  click: (url) => void window.open(url, "_blank", "noopener"),
  clickHint: () => "Click to open",
  canOpenInTab: () => false,
  openExternal: (url) => void window.open(url, "_blank", "noopener"),
};

/** Whose terminal a pane shows, by role: a change's owner names its change, a project's the
 * project and its workspace. */
export type TerminalPaneOwner =
  | {
      readonly role: "change";
      readonly changeId: string;
      /** Store a dropped or pasted file where the change's ptys run, answering its path there. */
      readonly attach: (upload: TerminalUpload) => Promise<string>;
    }
  | {
      readonly role: "project";
      readonly workspace: string;
      readonly project: string;
      /** Store a dropped or pasted file in the project's folder, answering its path there. */
      readonly attach: (upload: TerminalUpload) => Promise<string>;
    };

/**
 * A terminal (a change's or a project's): a pty owned by the terminal host, rendered by xterm.js in the page
 * itself. The page that mounts it passes its fonts and preferences (`page.ts`).
 *
 * Which window you are in, and how to get to another, is the navigation column's job. This is the
 * terminal and the focus. The server owns the screen (a headless xterm fed
 * every host byte, `packages/terminals/src/node/server/screen.ts`); this xterm is its renderer — the
 * scrollback, selection, scrollbar, find and links are drawn here, and a connect replays the
 * server's snapshot before the live bytes.
 *
 * The URL is fetched by the app on arrival rather than here, so opening the page does not wait
 * behind the dashboard's CLI calls for one of the browser's six connections.
 */
export function TerminalPane({
  owner,
  url,
  sessionId,
  error,
  unavailable,
  visible,
  focusRequest,
  takeFocus = true,
  platform,
  page,
}: {
  /** Whose terminal this is: a change's or a project's. */
  owner: TerminalPaneOwner;
  url: string | null;
  /** Which pane this shows: the socket attaches to that pane's own pty, and the pane reconnects
   * when it changes. Absent means the change's active window's active pane. */
  sessionId?: string | null;
  error: string | null;
  /** The owning workspace is unavailable: no socket is opened, and the pane says why instead of
   * reconnecting. Undefined for the local server, which is always reachable. */
  unavailable?: RemoteAvailabilityReasonDto | null;
  /** Whether this is the page in front: what to focus and when to connect. */
  visible: boolean;
  /** A counter the page bumps when something that took the keyboard — the cheat sheet — has closed:
   * nothing in here would put the focus back by itself, and a terminal you have to click before
   * typing is a terminal you have clicked twice. */
  focusRequest?: number;
  /** Whether showing the pane is asking to type in it. The change's page says yes; a pane beside a
   * form says no, and is typed in once it is clicked. A `focusRequest` is asked for, and still
   * honoured, when the pane next can take the focus. Default true. */
  takeFocus?: boolean;
  /** The server's platform: the option-drag selection and the click hints follow it. */
  platform: Platform;
  /** The page's fonts and preferences. The font stack is read when the terminal is created. */
  page: TerminalPage;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const searchAddon = useRef<SearchAddon | null>(null);
  const imageAddon = useRef<ImageAddon | null>(null);
  /** The kitty uploads of the sessions this page has shown; the app's, or the pane's own. */
  const appShelf = useContext(KittyImageShelfContext);
  const ownShelf = useRef<KittyImageShelf | null>(null);
  const shelf = appShelf ?? (ownShelf.current ??= new KittyImageShelf());
  const shelfRef = useRef(shelf);
  shelfRef.current = shelf;
  /** The page's fonts and preferences, current: the terminal is created once per platform, and a
   * font-size change writes through the page that is mounted now. */
  const pageRef = useRef(page);
  pageRef.current = page;
  /** Where links go, read when a link is clicked: the terminal is created once. */
  const links = (): TerminalLinks => pageRef.current.links ?? WINDOW_LINKS;
  /** The session whose screen the xterm shows, as `url#session#incarnation` — the same id on
   * another workspace, or reused by a new incarnation, is another screen. Its kitty uploads are
   * kept under it when the xterm is reset. */
  const screenSession = useRef<string | null>(null);
  /** The second half of a redraw nudge, pending: cancelled when the socket or the pane goes. */
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const socket = useRef<WebSocket | null>(null);
  /** The change and window the open socket belongs to: a different change or tab needs a
   * different pty. */
  const openedFor = useRef<string | null>(null);
  /** A resize that arrives while the socket is still connecting: sent as soon as it opens. */
  const pendingResize = useRef<{ cols: number; rows: number } | null>(null);
  /** What was typed while the socket is still connecting: sent in order as soon as it opens, and
   * only by a socket for the `target` it was typed for: another pane's is another shell. */
  const pendingInput = useRef<{ target: string; chunks: Uint8Array<ArrayBuffer>[] }>({
    target: "",
    chunks: [],
  });
  /** The host session id the **current** socket resolved to, from its own control frame's
   * `sessionId`. A superseded socket's late frame must not claim it, so the message handler
   * ignores frames from a socket that is no longer `socket.current`. */
  const socketSession = useRef<string | null>(null);
  /** Whether the current socket opened without naming a pane, so the server resolved the active
   * one for it. Only then may a later target that names that same pane be treated as a rename
   * rather than a switch: after a real switch, a same-named target is a fresh socket's job. */
  const openedUnnamed = useRef(false);
  /** The same id as state, so the view can say "attached" only while it matches the window the
   * page names: a stale socket's claim drops in the very render the window changes. */
  const [attached, setAttached] = useState<string | null>(null);
  /** How the current socket is doing. The surface it drives is truthful: an open socket without a
   * session is "connecting", a socket that closed without being told the session ended is
   * "reconnecting", and only an `exit` frame is evidence that the session is over. */
  const [socketState, setSocketState] = useState<"idle" | "connecting" | "open" | "closed">("idle");
  /** The session told the page it exited: the pane says so, scoped to this terminal's shell, not
   * to every shell of the change. */
  const [ended, setEnded] = useState(false);
  /** Reconnection: a bounded backoff while the server is down, stopped when the session itself is
   * gone or the pane unmounts. */
  const reconnectAttempt = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  /** The session told the page it is gone: a close after this is final, not a server restart. */
  const sessionGone = useRef(false);
  /** Another window took this terminal's one live client: the pane stops streaming and offers to
   * take it back, rather than treating the close as the session ending. */
  const detachedRef = useRef(false);
  const [detached, setDetached] = useState(false);
  /** Bumped to trigger a reconnect attempt after the backoff. */
  const [reconnect, setReconnect] = useState(0);
  /** Bumped when the terminal instance is recreated, so the socket effect reconnects after its
   * cleanup closed the old connection (a platform change, if one ever comes). */
  const [generation, setGeneration] = useState(0);
  const fontSize = useSyncExternalStore(page.fontSize.subscribe, page.fontSize.read);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  /** The page's menu, where it was opened, and the link it was opened on (or the selected URL). */
  const [menu, setMenu] = useState<{ x: number; y: number; link: string | null } | null>(null);
  /** The link under the pointer: the URL and the point its tooltip is anchored at. */
  const [linkTooltip, setLinkTooltip] = useState<{ url: string; x: number; y: number } | null>(null);
  const linkTooltipRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** The link under the pointer, for the right click that follows a hover. */
  const hoveredLink = useRef<string | null>(null);
  /** Ask the program in the pane to redraw everything: a one-column resize and back, which a
   * full-screen program answers with a full repaint. pi's fullscreen mode then places its kitty
   * images again, by the ids the page kept for it. The way back is sent as long as the socket is
   * this pane's; a socket that goes first leaves the size to the next attach, which sends its own. */
  const nudgeRedraw = useCallback((ws: WebSocket): void => {
    const term = terminal.current;
    if (!term || ws.readyState !== WebSocket.OPEN || term.cols < 3) return;
    if (nudgeTimer.current !== null) clearTimeout(nudgeTimer.current);
    ws.send(JSON.stringify({ type: "resize", cols: term.cols - 1, rows: term.rows }));
    nudgeTimer.current = setTimeout(() => {
      nudgeTimer.current = null;
      const now = terminal.current;
      if (now && socket.current === ws && ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "resize", cols: now.cols, rows: now.rows }));
    }, REDRAW_NUDGE_MS);
  }, []);

  const shownTarget = `${url ?? ""}#${sessionId ?? ""}`;
  const receiving = url !== null && !unavailable && !ended && !detached;
  const {
    dragging,
    uploading,
    notices,
    pending,
    dismiss,
    answerPending,
    pasteClipboard,
    onDragOver,
    onDragLeave,
    onDrop,
  } = useTerminalUploads({
    terminal,
    socket,
    shownTarget,
    receiving,
    attach: owner.attach,
  });

  // The xterm instance, once: it owns the screen for as long as the pane is mounted. The session
  // behind it is the socket's (below), so hiding the pane keeps the shells running.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (reconnectTimer.current !== null) clearTimeout(reconnectTimer.current);
      if (nudgeTimer.current !== null) clearTimeout(nudgeTimer.current);
    };
  }, []);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const term = new Terminal({
      // xterm owns the screen now: the scrollback is real, and the scrollbar comes with it.
      scrollback: SCROLLBACK,
      fontSize: pageRef.current.fontSize.read(),
      // The page's monospace stack, resolved: xterm takes a string rather than CSS. A face chosen
      // in Settings → Appearance is in it, since that page unmounts every terminal.
      fontFamily: pageRef.current.fontFamily(),
      // A cursor you can find: xterm draws an outline when the terminal is not focused and takes
      // the cursor colour from the foreground, which disappears over a like-coloured cell. A
      // filled block in both states, in the sheet's text colour with the well under it, is visible
      // wherever it sits.
      cursorBlink: true,
      cursorStyle: "block",
      cursorInactiveStyle: "block",
      // The terminal is the deepest surface the app has, and the sheet owns it: xterm takes the
      // background from the same `--well` token (packages/ui-corvi/src/app-root/styles.css) rather than a
      // second copy of the colour here, which is the kind of pair that drifts.
      theme: terminalTheme(),
      // Option-drag forces xterm's own selection where a full-screen program has enabled mouse
      // reporting and would otherwise swallow the drag; a program inside the shell can turn
      // reporting on itself.
      macOptionClickForcesSelection: platform === "mac",
      // Not a console line with the whole parser state for every invalid sequence: a binary printed
      // to the terminal has hundreds of thousands, and logging them is far slower than parsing.
      logLevel: "off",
      // The grapheme addon sets `unicode`, a proposed API.
      allowProposedApi: true,
    });
    // An emoji takes two columns, also one of several characters, as on the server's screen.
    term.loadAddon(new UnicodeGraphemesAddon());
    // A program (or a login script) can send its copy as OSC 52; xterm ignores it without this
    // addon, which writes the system clipboard.
    term.loadAddon(new ClipboardAddon(undefined, new QuietClipboardProvider()));
    const search = new SearchAddon();
    term.loadAddon(search);
    // Programs that print images — kitty graphics (pi's fullscreen mode, with the
    // `PI_IMAGE_PROTOCOL` the terminal host seeds), SIXEL and iTerm2's inline images — draw them
    // here. The server's screen keeps no images: a reattach gives each session back its kitty
    // uploads (`kittyImages.ts`) and asks the program to place them again. No placeholder pattern:
    // a placement the program deleted must leave its cells empty, not boxed.
    const images = new ImageAddon({ showPlaceholder: false });
    term.loadAddon(images);
    imageAddon.current = images;
    // A click on a link does what the page's setting says (a drag still selects); a hover shows a
    // tooltip — the URL and what a click does — and a right click offers both ways to open it.
    // A detected URL and a hyperlink a program printed (OSC 8) go the same way: xterm's own
    // handler for the latter asks a "dangerous link" question and then opens an empty window,
    // which the app refuses, so nothing ever opened.
    const hover = (event: MouseEvent, text: string): void => {
      hoveredLink.current = text;
      setLinkTooltip({ url: text, x: event.clientX, y: event.clientY });
    };
    const leave = (): void => {
      hoveredLink.current = null;
      setLinkTooltip(null);
    };
    const activate = (event: MouseEvent, uri: string): void => {
      if (event.button === 0 && isWebUrl(uri)) links().click(uri);
    };
    term.options.linkHandler = { activate, hover, leave, allowNonHttpProtocols: false };
    term.loadAddon(new WebLinksAddon(activate, { hover, leave }));
    term.open(element);
    // The attribute is the switch, and this reader resolves it itself: a theme change while the
    // terminal is open re-reads the tokens instead of leaving the old ones on the canvas.
    const followTheme = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    followTheme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    try {
      // Chromium composites hardware-accelerated (the reason for the Electron host); where it
      // cannot, xterm's own renderer takes over rather than leaving a dead canvas.
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // no WebGL: the default renderer is correct, only busier
    }
    // The WebGL renderer caches every glyph it draws, and an icon drawn before the icon font
    // arrived is cached as a box: redraw once it has. A build without the font never redraws, and
    // the terminal is usable all the same.
    let disposed = false;
    void pageRef.current.loadSymbolsFont().then((loaded) => {
      if (loaded && !disposed) term.clearTextureAtlas();
    });
    // Input goes out through whatever socket is open, so a reconnected pane keeps typing. What is
    // typed while it still connects waits for it to open: a new window has the keyboard before its
    // socket is up, and its first keys must not be lost.
    const sendInput = (bytes: Uint8Array<ArrayBuffer>): void => {
      const ws = socket.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(bytes);
      else if (ws?.readyState === WebSocket.CONNECTING) pendingInput.current.chunks.push(bytes);
    };
    const input = term.onData((chunk) => sendInput(new TextEncoder().encode(chunk)));
    // Mouse input in the legacy DEFAULT (X10) encoding arrives as `onBinary`, a string of one byte
    // per char rather than UTF-8 text, and would otherwise be dropped: send the raw bytes.
    const binary = term.onBinary((chunk) => sendInput(Uint8Array.from(chunk, (c) => c.charCodeAt(0))));
    // A selection dragged into empty rows ends at the last non-empty cell: xterm's range can run
    // into blanks, so clamp it on every change (both the highlight and `getSelection()` come from
    // the range). Mid-drag each move clamps its own trailing blanks and dragging back still works;
    // `clamping` stops the re-entrant change our own `select` fires.
    let clamping = false;
    const selection = term.onSelectionChange(() => {
      if (clamping) return;
      const position = term.getSelectionPosition();
      if (position === undefined) return;
      const end = clampSelectionEnd(term, position.start, position.end);
      if (end === undefined || (end.x === position.end.x && end.y === position.end.y)) return;
      const length = (end.y - position.start.y) * term.cols + (end.x - position.start.x);
      if (length <= 0) return;
      clamping = true;
      try {
        term.select(position.start.x, position.start.y, length);
      } finally {
        clamping = false;
      }
    });
    // A scroll moves the link out from under the pointer: the tooltip must not stay at a stale
    // point over a line that has scrolled away.
    const scroll = term.onScroll(() => setLinkTooltip(null));
    terminal.current = term;
    searchAddon.current = search;
    // The page tests read the buffer through the host element: xterm's WebGL canvas has no DOM
    // text to read, and the buffer is what the page's tests read.
    (element as HTMLElement & { corviTerminal?: Terminal }).corviTerminal = term;
    setGeneration((n) => n + 1);
    return () => {
      disposed = true;
      followTheme.disconnect();
      input.dispose();
      binary.dispose();
      selection.dispose();
      scroll.dispose();
      setLinkTooltip(null);
      socket.current?.close();
      socket.current = null;
      openedFor.current = null;
      pendingResize.current = null;
      delete (element as HTMLElement & { corviTerminal?: Terminal }).corviTerminal;
      socketSession.current = null;
      openedUnnamed.current = false;
      if (screenSession.current !== null) shelfRef.current.keep(screenSession.current, images);
      screenSession.current = null;
      imageAddon.current = null;
      term.dispose();
      terminal.current = null;
      searchAddon.current = null;
    };
  }, [platform]);

  /** Tell the pty its grid changed after a fit. A connecting socket remembers the size and sends
   * it on open, before the shell can be typed into. */
  const sendSize = useCallback((term: Terminal): void => {
    const ws = socket.current;
    if (!ws) return;
    const size = { cols: term.cols, rows: term.rows };
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", ...size }));
    else if (ws.readyState === WebSocket.CONNECTING) pendingResize.current = size;
  }, []);

  /** Take the terminal back from the window that took it: forget the detach, close whatever socket
   * is left, and reconnect — the fresh attach supersedes the other window in turn. */
  const takeOver = useCallback((): void => {
    const ws = socket.current;
    socket.current = null;
    ws?.close();
    detachedRef.current = false;
    setDetached(false);
    reconnectAttempt.current = 0;
    setReconnect((n) => n + 1);
  }, []);

  // The font size can change without rebuilding the terminal, which would lose the screen.
  useEffect(() => {
    const term = terminal.current;
    if (term) {
      const before = { cols: term.cols, rows: term.rows };
      term.options.fontSize = fontSize;
      fitTerminal(term);
      // The font change resizes the grid but not the host, so the ResizeObserver never fires: tell
      // the pty directly or the shell keeps wrapping at the old width.
      if (term.cols !== before.cols || term.rows !== before.rows) sendSize(term);
    }
  }, [fontSize, sendSize]);

  // Taken for the whole pane, not only the screen: the find field and the menu are beside it, and a
  // chord pressed there would otherwise go on to the page and resize something else.
  const onTextSizeKey = useCallback((e: ReactKeyboardEvent): void => {
    const change = textSizeChord(e.nativeEvent);
    if (change === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    pageRef.current.fontSize.change(change);
  }, []);

  // One socket, when the terminal is first shown and the URL is known. The fit happens before
  // the connect: the first size the shell sees is the right one, so switching to the terminal
  // is not a resize every full-screen program has to redraw for.
  useLayoutEffect(() => {
    // The URL names the change, the id names the pane: a different change or a different tab
    // needs a different pty. The server keeps the screen of the one being left.
    const target = `${url ?? ""}#${sessionId ?? ""}`;
    // A detach belongs to the pane the other window took; naming a different pane is a fresh
    // start, not the window that took this one.
    if (detachedRef.current && openedFor.current !== target) {
      detachedRef.current = false;
      setDetached(false);
    }
    // No target, or the workspace is unavailable: close whatever socket is open *before* the
    // rename-keep logic below. The first-connect rename case always has a non-null URL, so this
    // cannot steal it; and a pane that says "not connected" must not still be streaming input.
    // Hiding the pane is deliberately *not* here: a hidden terminal keeps its attachment (and its
    // scrollback); only a missing/blocked/retargeted target closes.
    if (!url || unavailable) {
      const open = socket.current;
      if (open) {
        socket.current = null;
        socketSession.current = null;
        openedFor.current = null;
        pendingInput.current.chunks = [];
        setAttached(null);
        setSocketState("closed");
        open.close();
      }
      return;
    }
    if (socket.current && openedFor.current !== target) {
      // Only the unnamed first connect may be renamed: the server resolved the active pane for it,
      // and the window list then names that same pane, so a reconnect would drop keystrokes in the
      // gap. Any other change is a switch to a different pane, and only a fresh socket can be
      // trusted to have resolved it — a stale socket's `sessionId` (rapid A → B → A) is not
      // evidence that this socket serves A.
      const kept = shouldKeepSocket({
        unnamed: openedUnnamed.current,
        resolved: socketSession.current,
        sessionId,
      });
      if (kept) {
        openedFor.current = target;
      } else {
        // The pane got its name while its unnamed socket was still connecting: what was typed was
        // for this pane, so it goes along. Between two named panes it would reach the wrong shell.
        const named = openedUnnamed.current && openedFor.current === `${url}#`;
        if (named && socket.current.readyState === WebSocket.CONNECTING) pendingInput.current.target = target;
        socket.current.close();
        socket.current = null;
      }
    }
    // Hidden: keep the existing attachment (and its screen); do not open a new one. The next shown
    // render opens it.
    if (!visible) return;
    // The other window holds the one live client: stay off the socket until the page takes it back.
    if (detachedRef.current) return;
    const term = terminal.current;
    if (!term || !host.current) return;
    if (socket.current) return;
    fitTerminal(term);
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const windowQuery =
      sessionId === undefined || sessionId === null ? "" : `&session=${encodeURIComponent(sessionId)}`;
    setSocketState("connecting");
    setEnded(false);
    const ws = new WebSocket(
      `${scheme}//${location.host}${url}?cols=${term.cols}&rows=${term.rows}${windowQuery}`,
    );
    ws.binaryType = "arraybuffer";
    ws.onmessage = (event: MessageEvent) => {
      if (socket.current !== ws) return; // a superseded socket: its screen is not this pane's
      if (typeof event.data === "string") {
        let value: { type?: unknown; data?: unknown; sessionId?: unknown; incarnation?: unknown };
        try {
          value = JSON.parse(event.data) as typeof value;
        } catch {
          return;
        }
        if (typeof value.sessionId === "string") {
          socketSession.current = value.sessionId;
          setAttached(value.sessionId);
        }
        if (value.type === "reset" || (value.type === "snapshot" && typeof value.data === "string")) {
          // A fresh terminal — empty, or the server's screen replayed into it — then the live bytes.
          // The reset forgets the kitty uploads the program drew, so the session's are kept first
          // and the new session's given back; a program that had placed images is asked to redraw.
          const images = imageAddon.current;
          if (images !== null && screenSession.current !== null)
            shelfRef.current.keep(screenSession.current, images);
          term.reset();
          // `term.reset()` leaves the image addon alone (only an in-band RIS resets it), so its
          // store would still hold the previous session's uploads: empty it, so each session is
          // given back only its own.
          images?.reset();
          const screen =
            typeof value.sessionId === "string"
              ? `${url}#${value.sessionId}#${typeof value.incarnation === "number" ? value.incarnation : ""}`
              : null;
          screenSession.current = screen;
          term.write(value.type === "snapshot" ? (value.data as string) : SHOW_CURSOR, () => {
            // The uploads go back once the replayed screen is parsed, so nothing in it can reset
            // them away, and the program is asked to place them again only on the socket that is
            // still this pane's.
            if (
              socket.current !== ws ||
              screenSession.current !== screen ||
              images === null ||
              screen === null
            )
              return;
            if (shelfRef.current.restore(screen, images) > 0) nudgeRedraw(ws);
          });
        } else if (value.type === "detached") {
          // Another window took the one live client: the close that follows is deliberate, not the
          // session ending, so show the take-over affordance and do not reconnect.
          detachedRef.current = true;
          setDetached(true);
          setAttached(null);
        } else if (value.type === "exit") {
          // The session is gone: the close that follows is final, not a restart to retry. This is
          // the only evidence that ends a pane; a closed socket alone is a reconnect.
          sessionGone.current = true;
          setEnded(true);
        }
        return;
      }
      // Raw output, binary: the live bytes the snapshot resumed from.
      const bytes =
        event.data instanceof ArrayBuffer
          ? new Uint8Array(event.data)
          : new Uint8Array(event.data as ArrayBufferLike);
      term.write(bytes);
    };
    // A resize that happened while this socket was connecting was queued; the shell starts at
    // the size it now has.
    ws.onopen = () => {
      if (socket.current !== ws) return; // a superseded socket
      // A live connection resets the backoff and clears any earlier "gone" or "detached" answer.
      reconnectAttempt.current = 0;
      sessionGone.current = false;
      detachedRef.current = false;
      setDetached(false);
      setSocketState("open");
      if (pendingResize.current) ws.send(JSON.stringify({ type: "resize", ...pendingResize.current }));
      pendingResize.current = null;
      for (const bytes of pendingInput.current.chunks) ws.send(bytes);
      pendingInput.current.chunks = [];
    };
    // A socket that closes (its session died, the server restarted) is forgotten. The next
    // connection starts with the server's snapshot; a server restart is retried with a bounded
    // backoff, a session that says it is gone is not.
    ws.onclose = () => {
      if (socket.current !== ws) return; // a superseded socket (another change's URL)
      socket.current = null;
      socketSession.current = null;
      setAttached(null);
      setSocketState("closed");
      pendingResize.current = null;
      // Typed for a connection that failed: not run whenever the next one succeeds.
      pendingInput.current.chunks = [];
      // A detached close is deliberate: the other window has it, and this pane waits for the
      // take-over rather than racing it for the connection.
      if (detachedRef.current || sessionGone.current || !mounted.current) return;
      reconnectAttempt.current = Math.min(reconnectAttempt.current + 1, 6);
      const delay = Math.min(500 * 2 ** (reconnectAttempt.current - 1), 5000);
      reconnectTimer.current = setTimeout(() => {
        if (mounted.current) setReconnect((n) => n + 1);
      }, delay);
    };
    socket.current = ws;
    // What was typed for another pane, whose socket never opened, is not this one's.
    if (pendingInput.current.target !== target) pendingInput.current = { target, chunks: [] };
    openedFor.current = target;
    socketSession.current = null;
    openedUnnamed.current = sessionId === undefined || sessionId === null;
    // Deliberately no cleanup: hiding the pane (the dashboard, another change's page) must keep
    // the host client attached, which is what leaves the shells running.
  }, [url, sessionId, visible, unavailable, generation, reconnect]);

  // A shown or resized pane re-fits, and tells the pty. Before paint, so the grid and the shell
  // agree by the time the frame is visible.
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const term = terminal.current;
      if (!term) return;
      const before = { cols: term.cols, rows: term.rows };
      fitTerminal(term);
      if (term.cols === before.cols && term.rows === before.rows) return;
      sendSize(term);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [sendSize]);

  // Middle-click pastes the system clipboard, the way a Linux terminal does.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const onDown = (e: MouseEvent): void => {
      if (e.button !== 1) return;
      e.preventDefault(); // no autoscroll, and no native paste
      e.stopPropagation();
      const term = terminal.current;
      if (!term) return;
      term.focus();
      void pasteClipboard();
    };
    // Chromium on Linux pastes the primary selection on the middle button's release, not its press:
    // cancelling only the press would paste the last selection as well as the clipboard.
    // Neither half reaches xterm, so a mouse-reporting program never sees the middle button.
    const onUp = (e: MouseEvent): void => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
    };
    element.addEventListener("mousedown", onDown, true);
    element.addEventListener("mouseup", onUp, true);
    return () => {
      element.removeEventListener("mousedown", onDown, true);
      element.removeEventListener("mouseup", onUp, true);
    };
  }, [pasteClipboard]);

  // The keys xterm cannot encode are sent by the page itself, and the clipboard and
  // find chords are the page's too. Capture phase, ahead of xterm's own textarea handler,
  // which would send a plain carriage return for the one and a control byte for the other.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const onKey = (e: KeyboardEvent): void => {
      const term = terminal.current;
      if (!term) return;
      // Copy and paste are the page's: Ctrl+Shift+C/V everywhere, the platform's command key
      // (Cmd on macOS, Super on Linux), and the Linux terminal convention Ctrl+Insert /
      // Shift+Insert — which is what a compositor's "universal clipboard" sends a window it treats
      // as a terminal. Swallowed even when there is nothing to copy or paste, so a shifted chord
      // never turns into the control byte it would be without it, and the shell keeps plain Ctrl+C
      // as the interrupt.
      const commandChord =
        !e.altKey && ((e.ctrlKey && e.shiftKey && !e.metaKey) || (e.metaKey && !e.ctrlKey && !e.shiftKey));
      const copy =
        (commandChord && e.code === "KeyC") ||
        (e.code === "Insert" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey);
      const paste =
        (commandChord && e.code === "KeyV") ||
        (e.code === "Insert" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey);
      if (copy || paste) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (copy) void copySelection(term);
        else void pasteClipboard();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.code === "KeyF") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setFindOpen(true);
        return;
      }
      const sequence = csiuFor(e);
      if (!sequence) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      term.input(sequence);
    };
    element.addEventListener("keydown", onKey, true);
    return () => element.removeEventListener("keydown", onKey, true);
  }, [pasteClipboard]);

  // Opening it should be enough to start typing — and so should closing anything that took the
  // keyboard away, which is what `focusRequest` counts. A pane that does not take the focus by
  // being shown (`takeFocus`) is left alone until it is asked; a request made while it cannot
  // take the focus (hidden, or find open) waits, and is answered once it can.
  const focusAnswered = useRef(focusRequest);
  useEffect(() => {
    const asked = focusAnswered.current !== focusRequest;
    if (!takeFocus && !asked) return;
    if (!visible || findOpen) return;
    focusAnswered.current = focusRequest;
    terminal.current?.focus();
  }, [visible, url, focusRequest, findOpen, takeFocus]);

  // A tooltip belongs to the link under the pointer in one pane: a window switch, a reconnect or
  // a hidden-then-shown pane must not leave it over the new screen.
  useEffect(() => {
    setLinkTooltip(null);
  }, [url, sessionId, visible]);

  // Keep the menu inside the viewport: opened near the bottom or the right edge, it opens up or
  // to the left instead. Before paint, so it never shows cut off.
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element || !menu) return;
    const margin = 8;
    const rect = element.getBoundingClientRect();
    const left = Math.max(margin, Math.min(menu.x, window.innerWidth - margin - rect.width));
    const top = menu.y + rect.height > window.innerHeight - margin ? menu.y - rect.height : menu.y;
    element.style.left = `${left}px`;
    element.style.top = `${Math.max(margin, top)}px`;
  }, [menu]);

  // Keep the tooltip inside the viewport. It anchors where the link was entered — xterm fires
  // `hover` once per link, not per mousemove — so the point is fixed while the link is hovered.
  // Before paint, so it never flashes off-screen.
  useLayoutEffect(() => {
    const element = linkTooltipRef.current;
    if (!element || !linkTooltip) return;
    // Measure the box at its real (post-move) size, not at wherever React last painted it: a
    // shrink-to-fit box measured at the old point can flip the wrong way near an edge.
    element.style.left = "0";
    element.style.top = "0";
    const margin = 8;
    const gap = 14;
    const rect = element.getBoundingClientRect();
    let left = linkTooltip.x + gap;
    let top = linkTooltip.y + gap;
    if (left + rect.width > window.innerWidth - margin) left = linkTooltip.x - gap - rect.width;
    if (left < margin) left = margin;
    if (top + rect.height > window.innerHeight - margin) top = linkTooltip.y - gap - rect.height;
    if (top < margin) top = margin;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
  }, [linkTooltip]);

  // The page's own menu: a right click belongs to the page, not the browser (a terminal has
  // nothing to Inspect), and it holds what a terminal's menu holds.
  const onContextMenu = useCallback((e: ReactMouseEvent): void => {
    e.preventDefault();
    // The menu is the surface now: a tooltip under it would read as menu chrome.
    setLinkTooltip(null);
    // Opened on a link, the menu offers that link; elsewhere, a selected URL.
    const selected = terminal.current?.getSelection().trim() ?? "";
    const link = hoveredLink.current ?? (isWebUrl(selected) ? selected : null);
    setMenu({ x: e.clientX, y: e.clientY, link });
  }, []);

  // Anywhere else dismisses the menu. The menu stops propagation on its own pointerdown, so a
  // click on an item runs before this sees it.
  useEffect(() => {
    if (!menu) return;
    const close = (): void => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const runFromMenu = useCallback((action: () => void): void => {
    setMenu(null);
    action();
    terminal.current?.focus();
  }, []);

  const closeFind = useCallback((): void => {
    setFindOpen(false);
    setFindText("");
    searchAddon.current?.clearDecorations();
    terminal.current?.focus();
  }, []);

  const menuLink = menu?.link ?? null;

  return (
    <div
      className="terminal"
      onKeyDownCapture={onTextSizeKey}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <TerminalPreScreenOverlays
        dragging={dragging}
        uploading={uploading}
        notices={notices}
        pending={pending}
        ended={ended}
        detached={detached}
        error={error}
        unavailable={unavailable}
        url={url}
        attached={attached}
        socketState={socketState}
        findOpen={findOpen}
        findText={findText}
        onDismissNotice={dismiss}
        onAnswerPending={answerPending}
        onTakeOver={takeOver}
        onFindChange={(value) => {
          setFindText(value);
          searchAddon.current?.findNext(value, { incremental: true });
        }}
        onFindStep={(reverse) => {
          if (reverse) searchAddon.current?.findPrevious(findText);
          else searchAddon.current?.findNext(findText);
        }}
        onFindClose={closeFind}
      />
      <div
        ref={host}
        className="terminal-screen"
        hidden={!url}
        data-session={sessionId ?? ""}
        data-attached={
          attached !== null && (sessionId === undefined || sessionId === null || attached === sessionId)
            ? "1"
            : undefined
        }
        onContextMenu={onContextMenu}
      />
      <TerminalPostScreenOverlays
        linkHint={linkTooltip === null ? undefined : links().clickHint()}
        linkTooltip={linkTooltip}
        linkTooltipRef={linkTooltipRef}
        menuRef={menuRef}
        menu={menu}
        menuLink={menuLink}
        canOpenInTab={links().openInTab !== undefined && links().canOpenInTab()}
        onCopy={() => runFromMenu(() => void copySelection(terminal.current!))}
        onPaste={() => runFromMenu(() => void pasteClipboard())}
        onSelectAll={() => runFromMenu(() => terminal.current?.selectAll())}
        onClear={() => runFromMenu(() => terminal.current?.clear())}
        onFind={() =>
          runFromMenu(() => {
            setFindOpen(true);
            setFindText("");
          })
        }
        canTextSize={page.fontSize.can}
        onTextSize={(change) => {
          page.fontSize.change(change);
          // An item that reaches its limit is disabled, which would drop the keyboard to the page.
          terminal.current?.focus();
        }}
        onOpenInTab={() => runFromMenu(() => menuLink !== null && links().openInTab?.(menuLink))}
        onOpenExternal={() => runFromMenu(() => menuLink !== null && links().openExternal(menuLink))}
      />
    </div>
  );
}
