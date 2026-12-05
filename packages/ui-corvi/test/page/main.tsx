/**
 * The Corvi UI's test page: the whole UI, with a stub in its terminal slot. The stub draws no
 * terminal; it shows the props the change page handed it, so a test can read what the UI asked the
 * terminal for, and it records the cheat sheet the same way.
 */
import { type JSX, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CorviApp, preparePage } from "../../src/app-root/app.tsx";
import type { CheatSheetProps, TerminalPaneProps, TerminalSlot } from "../../src/terminalSlot.ts";

function StubPane(props: TerminalPaneProps): JSX.Element {
  return (
    <div
      className="terminal stub-terminal"
      data-role={props.owner.role}
      data-change={props.owner.role === "change" ? props.owner.changeId : ""}
      data-workspace={props.owner.role === "orchestrator" ? props.owner.workspace : ""}
      data-url={props.url ?? ""}
      data-session={props.sessionId ?? ""}
      data-visible={String(props.visible)}
      data-platform={props.platform}
      data-font={props.page.fontFamily()}
      data-focus-request={String(props.focusRequest ?? 0)}
    >
      stub terminal
    </div>
  );
}

function StubCheatSheet({ open, onClose }: CheatSheetProps): JSX.Element | null {
  if (!open) return null;
  return (
    <div className="stub-cheat-sheet" role="dialog">
      stub cheat sheet <button onClick={onClose}>close</button>
    </div>
  );
}

const terminal: TerminalSlot = { Pane: StubPane, CheatSheet: StubCheatSheet };

await preparePage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CorviApp terminal={terminal} />
  </StrictMode>,
);
