/**
 * The terminal slot as the UI's components read it: `CorviApp` provides the slot the app passed in,
 * and the change page takes its pane and key reference from here (`../terminalSlot.ts`).
 */
import { createContext, useContext } from "react";
import type { TerminalSlot } from "../terminalSlot.ts";

const TerminalSlotContext = createContext<TerminalSlot | null>(null);

/** Provided once, by `CorviApp`, from the slot the app passed in. */
export const TerminalSlotProvider = TerminalSlotContext.Provider;

/** The slot the app filled. A page without one is a composition mistake, not a state to render. */
export const useTerminalSlot = (): TerminalSlot => {
  const slot = useContext(TerminalSlotContext);
  if (slot === null) throw new Error("no terminal slot: render the page through CorviApp");
  return slot;
};
