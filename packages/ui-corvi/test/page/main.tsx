/**
 * The Corvi UI's test page: the whole UI, with a stub in its terminal slot. The stub draws no
 * terminal; it shows the props the change page handed it, so a test can read what the UI asked the
 * terminal for, and a field takes the keyboard when the real pane would, so a test can type and see
 * where it lands.
 */
import { type JSX, StrictMode, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { CorviApp, preparePage } from "../../src/app-root/app.tsx";
import type { CheatSheetProps, TerminalPaneProps, TerminalSlot } from "../../src/terminalSlot.ts";

function StubPane(props: TerminalPaneProps): JSX.Element {
  const { visible, url, focusRequest, takeFocus = true } = props;
  const input = useRef<HTMLTextAreaElement>(null);
  // The real pane's rule (`TerminalPane`): shown or asked, it takes the focus; asked while hidden, it
  // waits.
  const answered = useRef(focusRequest);
  useEffect(() => {
    if (!takeFocus && answered.current === focusRequest) return;
    if (!visible) return;
    answered.current = focusRequest;
    input.current?.focus();
  }, [visible, url, focusRequest, takeFocus]);
  return (
    <div
      className="terminal stub-terminal"
      data-role={props.owner.role}
      data-change={props.owner.role === "change" ? props.owner.changeId : ""}
      data-workspace={props.owner.role === "change" ? "" : props.owner.workspace}
      data-project={props.owner.role === "change" ? "" : props.owner.project}
      data-url={props.url ?? ""}
      data-session={props.sessionId ?? ""}
      data-visible={String(props.visible)}
      data-platform={props.platform}
      data-font={props.page.fontFamily()}
      data-font-size={String(props.page.fontSize.read())}
      data-take-focus={String(takeFocus)}
    >
      stub terminal
      <textarea ref={input} className="stub-terminal-input" aria-label="stub terminal input" />
    </div>
  );
}

/** Modal while open, as the real sheet is, with Close as its first control: what the page does
 * around a modal dialog (the focus it takes, the keys it keeps) is the UI's to get right. */
function StubCheatSheet({ open, onClose }: CheatSheetProps): JSX.Element | null {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && ref.current?.open === false) ref.current.showModal();
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} className="stub-cheat-sheet" onCancel={onClose}>
      <button onClick={onClose}>Close</button> stub cheat sheet
    </dialog>
  );
}

const terminal: TerminalSlot = { Pane: StubPane, CheatSheet: StubCheatSheet };

await preparePage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CorviApp terminal={terminal} />
  </StrictMode>,
);
