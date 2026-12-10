/**
 * Overlays rendered above the xterm screen: drop veil, upload status/notices, large-upload
 * dialog, connection/ended/detached banners, find bar, link tooltip, and context menu.
 */
import type { JSX, RefObject } from "react";
import type { RemoteAvailabilityReasonDto } from "@corvi/contracts/availability";
import type { TextSizeChange } from "@corvi/terminals/model";
import { LargeUploadDialog } from "./LargeUploadDialog.tsx";
import type { PendingUpload, UploadNotice } from "./useTerminalUploads.ts";

export function TerminalPreScreenOverlays({
  dragging,
  uploading,
  notices,
  pending,
  ended,
  detached,
  error,
  unavailable,
  url,
  attached,
  socketState,
  findOpen,
  findText,
  onDismissNotice,
  onAnswerPending,
  onTakeOver,
  onFindChange,
  onFindStep,
  onFindClose,
}: {
  readonly dragging: boolean;
  readonly uploading: number;
  readonly notices: readonly UploadNotice[];
  readonly pending: PendingUpload | null;
  readonly ended: boolean;
  readonly detached: boolean;
  readonly error: string | null;
  readonly unavailable?: RemoteAvailabilityReasonDto | null;
  readonly url: string | null;
  readonly attached: string | null;
  readonly socketState: "idle" | "connecting" | "open" | "closed";
  readonly findOpen: boolean;
  readonly findText: string;
  readonly onDismissNotice: (id: number) => void;
  readonly onAnswerPending: (proceed: boolean) => void;
  readonly onTakeOver: () => void;
  readonly onFindChange: (value: string) => void;
  readonly onFindStep: (reverse: boolean) => void;
  readonly onFindClose: () => void;
}): JSX.Element {
  return (
    <>
      {dragging && (
        <div className="terminal-drop" aria-hidden="true">
          Drop to paste into the terminal
        </div>
      )}
      {(uploading > 0 || notices.length > 0) && (
        <div className="terminal-transfers">
          {notices.map((notice) => (
            <div key={notice.id} className="terminal-transfer failed" role="alert">
              <span>
                {notice.kind === "failed"
                  ? notice.message
                  : "The terminal changed before the upload finished, so nothing was pasted."}
              </span>
              {notice.kind === "unpasted" && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(notice.text).catch(() => undefined);
                    onDismissNotice(notice.id);
                  }}
                >
                  Copy {notice.count === 1 ? "path" : "paths"}
                </button>
              )}
              <button type="button" onClick={() => onDismissNotice(notice.id)}>
                Dismiss
              </button>
            </div>
          ))}
          {uploading > 0 && (
            <p className="terminal-transfer" role="status">
              uploading {uploading === 1 ? "1 file" : `${uploading} files`}…
            </p>
          )}
        </div>
      )}
      {pending !== null && <LargeUploadDialog upload={pending.upload} onAnswer={onAnswerPending} />}
      {ended && (
        <div className="terminal-gone">
          The shell in this terminal has ended. Other terminals in this change are unaffected.
        </div>
      )}
      {detached && (
        <div className="terminal-detached">
          <p>This terminal is open in another window. Taking it over will detach that window.</p>
          <button onClick={onTakeOver}>Take over</button>
        </div>
      )}
      {error && <div className="error-banner">{error}</div>}
      {unavailable && (
        <div className="terminal-gone" role="status">
          This workspace is unavailable: {unavailable.message} The terminal is not connected; cached windows
          stay listed until it recovers.
        </div>
      )}
      {!url && !error && !unavailable && <p className="hint terminal-status">starting terminal…</p>}
      {url && !error && !ended && !detached && attached === null && socketState !== "closed" && (
        <p className="hint terminal-status">connecting…</p>
      )}
      {url && !error && !ended && !detached && socketState === "closed" && (
        <p className="hint terminal-status">reconnecting…</p>
      )}
      {findOpen && (
        <div className="terminal-find">
          <input
            autoFocus
            value={findText}
            placeholder="Find"
            aria-label="Find in terminal"
            onChange={(e) => onFindChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onFindStep(e.shiftKey);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onFindClose();
              }
            }}
          />
        </div>
      )}
    </>
  );
}

export function TerminalPostScreenOverlays({
  linkHint,
  linkTooltip,
  linkTooltipRef,
  menuRef,
  menu,
  menuLink,
  canOpenInTab,
  onCopy,
  onPaste,
  onSelectAll,
  onClear,
  onFind,
  canEnlarge,
  canShrink,
  canResetSize,
  onTextSize,
  onOpenInTab,
  onOpenExternal,
}: {
  /** What a click on the hovered link does; undefined when it does nothing. */
  readonly linkHint: string | undefined;
  readonly linkTooltip: { readonly url: string; readonly x: number; readonly y: number } | null;
  readonly linkTooltipRef: RefObject<HTMLDivElement | null>;
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly menu: { readonly x: number; readonly y: number } | null;
  /** The link the menu was opened on, or the selected URL; null for neither. */
  readonly menuLink: string | null;
  /** Whether the page can open a link in a browser tab now. */
  readonly canOpenInTab: boolean;
  readonly onCopy: () => void;
  readonly onPaste: () => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onFind: () => void;
  readonly canEnlarge: boolean;
  readonly canShrink: boolean;
  readonly canResetSize: boolean;
  /** Leaves the menu open, so several steps are several clicks. */
  readonly onTextSize: (change: TextSizeChange) => void;
  readonly onOpenInTab: () => void;
  readonly onOpenExternal: () => void;
}): JSX.Element {
  return (
    <>
      {linkTooltip && (
        <div
          ref={linkTooltipRef}
          className="terminal-link-tooltip"
          role="tooltip"
          style={{ left: linkTooltip.x, top: linkTooltip.y }}
        >
          <span className="terminal-link-tooltip-url">{linkTooltip.url}</span>
          <span className="terminal-link-tooltip-hint">{linkHint ?? "Right-click to open"}</span>
        </div>
      )}
      {menu && (
        <div
          ref={menuRef}
          className="terminal-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button role="menuitem" onClick={onCopy}>
            Copy
          </button>
          <button role="menuitem" onClick={onPaste}>
            Paste
          </button>
          <button role="menuitem" onClick={onSelectAll}>
            Select all
          </button>
          <button role="menuitem" onClick={onClear}>
            Clear
          </button>
          <button role="menuitem" onClick={onFind}>
            Find
          </button>
          <button role="menuitem" disabled={!canEnlarge} onClick={() => onTextSize("larger")}>
            Larger text
          </button>
          <button role="menuitem" disabled={!canShrink} onClick={() => onTextSize("smaller")}>
            Smaller text
          </button>
          <button role="menuitem" disabled={!canResetSize} onClick={() => onTextSize("reset")}>
            Reset text size
          </button>
          {canOpenInTab && (
            <button role="menuitem" disabled={menuLink === null} onClick={onOpenInTab}>
              Open in Corvi tab
            </button>
          )}
          <button role="menuitem" disabled={menuLink === null} onClick={onOpenExternal}>
            Open in external browser
          </button>
        </div>
      )}
    </>
  );
}
