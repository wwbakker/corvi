/** One browser tab of a change: a toolbar — back, forward, reload, the address, open in the system's
 * browser — over the page.
 *
 * In the app the page is an Electron `<webview>`: any site loads, in a profile of its own, and the
 * pane follows its navigation and title (apps/desktop/src/electron/webview.ts guards it;
 * tests/integration/e2e/desktopBrowserTabs.page.test.ts drives it in the app's window). In a
 * browser it is a sandboxed iframe: many sites refuse to be framed and nothing the pane can read
 * says so, so the toolbar always offers the system's browser, and a frame's own navigation is
 * invisible to the pane (only what is typed in the address is followed).
 *
 * The pane stays mounted while another tab or the terminal shows, only out of sight, so switching
 * back finds the page as it was rather than loading it again. In the app, once its page has loaded,
 * an agent can read it through the window (`useBrowserReads`). */
import { type JSX, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { completeBrowserUrl, type BrowserTabDto } from "@corvi/contracts/browser";

import { navigationOf, ownPageTitle } from "../model.ts";
import type { BrowserTabReader } from "./useBrowserReads.ts";
import { hostOf } from "../../app-root/host.ts";
import { BackIcon, ExternalIcon, ForwardIcon, RefreshIcon } from "../../app-root/ui/icons.tsx";

/** The profile every browser tab's `<webview>` uses; the main process attaches no other. */
const BROWSER_PARTITION = "persist:corvi-browser";

/** What a frame may do: run its scripts as its own origin, submit forms, open windows and dialogs,
 * download. Not navigate the Corvi page itself away. */
const FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/** How long a tab out of sight is drawn, unseen, before its screenshot: long enough for its page to
 * paint a frame. */
const PAINT_DELAY_MS = 150;

/** How long the pane lets a page settle before it reports where it is: a redirect chain or a
 * title that updates while loading is one report, not five. */
const REPORT_DELAY_MS = 400;

/** The part of Electron's `<webview>` element the pane uses. */
type WebviewElement = HTMLElement & {
  src: string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  loadURL: (url: string) => Promise<void>;
  getURL: () => string;
  getTitle: () => string;
  getWebContentsId: () => number;
};

/** Whether a frame's page is at Corvi's own origin. Another origin's location cannot be read from
 * this page (it throws); a document of its own, such as `about:blank`, has an opaque origin and is
 * not Corvi's either. */
const framedOwnOrigin = (frame: HTMLIFrameElement): boolean => {
  try {
    const origin = frame.contentWindow?.location.origin;
    return origin !== undefined && origin !== "null" && origin === window.location.origin;
  } catch {
    return false;
  }
};

export type BrowserNavigation = { readonly url?: string; readonly pageTitle?: string };

export function BrowserPane({
  tab,
  visible,
  disabled,
  onNavigated,
  onReadable,
}: {
  tab: BrowserTabDto;
  /** Whether this tab is the one on screen. */
  visible: boolean;
  /** The change's workspace is unavailable: the page stays, the toolbar waits. */
  disabled?: boolean;
  /** Where the page went and what it is called, to keep with the tab. */
  onNavigated: (navigation: BrowserNavigation) => void;
  /** The page can be read for an agent now, or (null) no longer: in the app only. */
  onReadable?: (reader: BrowserTabReader | null) => void;
}): JSX.Element {
  const host = hostOf();
  const webview = host?.webview === true;
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<WebviewElement | null>(null);
  // The address the page is at, as far as the pane knows: the webview says; a frame does not.
  const [current, setCurrent] = useState(tab.url);
  const [draft, setDraft] = useState(tab.url);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [history, setHistory] = useState({ back: false, forward: false });
  // A frame's address, and a number bumped to load it again.
  const [frameSrc, setFrameSrc] = useState(tab.url);
  const [frameLoad, setFrameLoad] = useState(0);
  // The frame navigated itself to Corvi's own origin: the pane cannot see where a frame goes, but a
  // frame whose document it can read is at the page's own origin.
  const [landedOwn, setLandedOwn] = useState(false);
  // Screenshots in progress: a tab out of sight is drawn, unseen, while there are any.
  const [reading, setReading] = useState(0);

  // Reports wait a moment, and the latest one wins: see REPORT_DELAY_MS.
  const pending = useRef<BrowserNavigation>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reported = useRef(onNavigated);
  reported.current = onNavigated;
  const readable = useRef(onReadable);
  readable.current = onReadable;
  const report = (navigation: BrowserNavigation): void => {
    pending.current = { ...pending.current, ...navigation };
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const next = pending.current;
      pending.current = {};
      reported.current(next);
    }, REPORT_DELAY_MS);
  };
  useEffect(
    () => () => {
      if (timer.current === null) return;
      clearTimeout(timer.current);
      reported.current(pending.current);
    },
    [],
  );

  // The address field shows where the page is, except while it is being typed in.
  useEffect(() => {
    if (!editing) setDraft(current);
  }, [current, editing]);

  // The webview is made once, at the tab's address, and never given another `src` by a render:
  // the page navigates itself, and a reassigned `src` would load it again.
  useEffect(() => {
    if (!webview) return;
    const parent = holder.current;
    if (parent === null) return;
    const element = document.createElement("webview") as WebviewElement;
    element.setAttribute("partition", BROWSER_PARTITION);
    element.setAttribute("src", tab.url);
    // Without it Electron drops a guest's `window.open` before the main process hears of it; with
    // it the main process is asked, denies the window, and hands the address to the system's
    // browser (apps/desktop/src/electron/webview.ts).
    element.setAttribute("allowpopups", "");
    element.className = "browser-frame";
    const follow = (): void => {
      try {
        setHistory({ back: element.canGoBack(), forward: element.canGoForward() });
      } catch {
        // Not attached yet: there is no history to say anything about.
      }
    };
    const navigated = (event: Event): void => {
      const { url, isMainFrame } = event as Event & { url: string; isMainFrame?: boolean };
      if (isMainFrame === false) return;
      setCurrent(url);
      setProblem(null);
      follow();
      report(navigationOf(url, element.getTitle()));
    };
    const titled = (event: Event): void => {
      report({ pageTitle: ownPageTitle((event as Event & { title: string }).title, element.getURL()) });
    };
    const failed = (event: Event): void => {
      const { errorCode, errorDescription, validatedURL, isMainFrame } = event as Event & {
        errorCode: number;
        errorDescription: string;
        validatedURL: string;
        isMainFrame: boolean;
      };
      // -3 is a load the next one replaced: not a failure anybody needs to read.
      if (!isMainFrame || errorCode === -3) return;
      setProblem(`${validatedURL} did not load: ${errorDescription || `error ${errorCode}`}`);
    };
    element.addEventListener("did-navigate", navigated);
    element.addEventListener("did-navigate-in-page", navigated);
    element.addEventListener("page-title-updated", titled);
    element.addEventListener("did-fail-load", failed);
    element.addEventListener("dom-ready", follow);
    // The first load that finishes makes the page readable; it stays so until the pane goes.
    const read = host?.readBrowserTab;
    const loaded = (): void => {
      element.removeEventListener("did-stop-loading", loaded);
      if (read === undefined) return;
      readable.current?.(async (kind) => {
        if (kind === "text") return read(element.getWebContentsId(), kind);
        setReading((n) => n + 1);
        try {
          await new Promise((resolveLater) => setTimeout(resolveLater, PAINT_DELAY_MS));
          return await read(element.getWebContentsId(), kind);
        } finally {
          setReading((n) => n - 1);
        }
      });
    };
    element.addEventListener("did-stop-loading", loaded);
    parent.appendChild(element);
    view.current = element;
    return () => {
      element.removeEventListener("did-stop-loading", loaded);
      readable.current?.(null);
      view.current = null;
      element.remove();
    };
    // Made once per tab: see above.
  }, [webview, tab.id]);

  /** Go to what was typed in the address, completed the way a new tab's is. */
  const go = (): void => {
    const address = completeBrowserUrl(draft);
    if (!address.ok) {
      setProblem(address.reason);
      return;
    }
    setProblem(null);
    setEditing(false);
    setCurrent(address.url);
    if (view.current !== null) {
      // A load the page itself interrupts rejects; `did-fail-load` says what is worth saying.
      view.current.loadURL(address.url).catch(() => {});
    } else {
      setFrameSrc(address.url);
      setLandedOwn(false);
      setFrameLoad((n) => n + 1);
      report({ url: address.url });
    }
  };

  const onAddressKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      go();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setEditing(false);
      setDraft(current);
      event.currentTarget.blur();
    }
  };

  const reload = (): void => {
    if (view.current !== null) view.current.reload();
    else {
      setLandedOwn(false);
      setFrameLoad((n) => n + 1);
    }
  };

  const openOutside = (): void => {
    const url = view.current?.getURL() || current;
    if (host?.openExternal !== undefined) host.openExternal(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  // A frame at Corvi's own origin would run as Corvi, sandbox or not: it is not shown, whether it
  // was typed there or went there itself (checked as each page of the frame loads).
  const ownOrigin =
    landedOwn ||
    (() => {
      try {
        return new URL(frameSrc).origin === window.location.origin;
      } catch {
        return false;
      }
    })();

  return (
    <div
      className={`browser-pane${visible ? "" : " offstage"}${reading > 0 ? " reading" : ""}`}
      aria-hidden={!visible}
    >
      <div className="browser-toolbar">
        {webview && (
          <>
            <button
              type="button"
              aria-label="back"
              title="back"
              disabled={disabled || !history.back}
              onClick={() => view.current?.goBack()}
            >
              <BackIcon title="back" />
            </button>
            <button
              type="button"
              aria-label="forward"
              title="forward"
              disabled={disabled || !history.forward}
              onClick={() => view.current?.goForward()}
            >
              <ForwardIcon title="forward" />
            </button>
          </>
        )}
        <button type="button" aria-label="reload" title="reload" disabled={disabled} onClick={reload}>
          <RefreshIcon title="reload" />
        </button>
        <input
          className="browser-address"
          aria-label="address"
          spellCheck={false}
          value={draft}
          disabled={disabled}
          onFocus={(event) => {
            setEditing(true);
            event.currentTarget.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onAddressKey}
        />
        <button type="button" aria-label="open in browser" title="open in your browser" onClick={openOutside}>
          <ExternalIcon title="open in browser" />
        </button>
      </div>
      {problem !== null && <div className="browser-problem">{problem}</div>}
      {!webview && (
        <p className="hint browser-hint">
          Shown in a frame: a site that refuses one shows an error here — open it in your browser instead.
        </p>
      )}
      <div className="browser-page" ref={holder}>
        {!webview &&
          (ownOrigin ? (
            <p className="hint browser-own">
              Corvi&apos;s own pages do not open in a tab — open it in your browser.
            </p>
          ) : (
            <iframe
              key={frameLoad}
              className="browser-frame"
              title={tab.title ?? tab.pageTitle ?? tab.url}
              src={frameSrc}
              sandbox={FRAME_SANDBOX}
              onLoad={(event) => {
                if (framedOwnOrigin(event.currentTarget)) setLandedOwn(true);
              }}
              referrerPolicy="no-referrer"
            />
          ))}
      </div>
    </div>
  );
}
