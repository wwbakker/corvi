import { type JSX, useEffect, useRef } from "react";
import type { Platform } from "@corvi/terminals/model";

/** The terminal page's own surface: a host session rendered by xterm.js, so the mouse, the
 * scrollbar, find and the context menu are the page's. */
const KEYS: [string, string][] = [
  ["drag", "select; double and triple click select a word and a line"],
  ["wheel / scrollbar", "scroll back through the history"],
  ["right-click", "copy, paste, select all, clear, find, text size, open a link"],
  ["middle-click", "paste the system clipboard"],
  ["drop files", "upload them and paste their paths; dropped text is pasted as text"],
];

/** The app's own keys, the same on every platform: leader mode lays a keycap on each control and
 * the next key goes there (packages/ui-corvi/src/app-root/keyboard/leader.tsx). */
const APP_CHORDS: [string, string][] = [
  ["ctrl+space", "show every control's key, then press the one you want"],
  ["esc", "put the keys away — once for an open menu, again for the whole mode"],
  ["[ / ]", "back / forward, while the keys are showing"],
];

/** Chords the page takes, which differ by platform the way the rest of the app's do. */
const CHORDS_MAC: [string, string][] = [
  ["⌘F", "find in the terminal (Enter next, ⇧Enter previous, Esc closes)"],
  ["⌘+ / ⌘- / ⌘0", "terminal text size up / down / reset"],
  ["⌥-drag", "select text while a mouse-aware program (an agent) is running"],
  ["⌘-click", "open a link"],
  ["⌘C", "copy the selection"],
  ["⌘V", "paste; an image on the clipboard is uploaded and its path pasted"],
  ["ctrl+shift+c / ctrl+shift+v", "copy / paste, the cross-platform chords"],
];

const CHORDS_LINUX: [string, string][] = [
  ["ctrl+f", "find in the terminal (Enter next, shift+Enter previous, Esc closes)"],
  ["ctrl+ / ctrl- / ctrl0", "terminal text size up / down / reset"],
  ["shift-drag", "select text while a mouse-aware program (an agent) is running"],
  ["ctrl-click", "open a link"],
  ["ctrl+shift+c", "copy the selection"],
  ["ctrl+shift+v", "paste; an image on the clipboard is uploaded and its path pasted"],
  ["ctrl+v", "sent to the program as ^V (an agent then reads the clipboard where it runs)"],
  ["ctrl+insert / shift+insert", "copy / paste (the terminal convention)"],
  ["super+c / super+v", "copy / paste"],
];

const chords = (platform: Platform): [string, string][] => (platform === "linux" ? CHORDS_LINUX : CHORDS_MAC);

export function CheatSheet({
  open,
  onClose,
  platform,
}: {
  open: boolean;
  onClose: () => void;
  /** The server's platform: the chords are its business. */
  platform: Platform;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={ref} onCancel={onClose} onClose={onClose}>
      <h3>Terminal cheat sheet</h3>
      <table className="keys">
        <tbody>
          {KEYS.map(([key, what]) => (
            <tr key={key}>
              <td>
                <code>{key}</code>
              </td>
              <td>{what}</td>
            </tr>
          ))}
          <tr>
            <th colSpan={2}>The app&apos;s keys</th>
          </tr>
          {APP_CHORDS.map(([key, what]) => (
            <tr key={key}>
              <td>
                <code>{key}</code>
              </td>
              <td>{what}</td>
            </tr>
          ))}
          <tr>
            <th colSpan={2}>The page's chords</th>
          </tr>
          {chords(platform).map(([key, what]) => (
            <tr key={key}>
              <td>
                <code>{key}</code>
              </td>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        The terminal is a host session: the shell outlives this page and the server, and every window —
        including a subagent's — is one of these sessions, switched from the strip above the terminal.
      </p>
      <div className="dialog-actions">
        <button type="button" className="primary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
