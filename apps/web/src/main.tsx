/**
 * The page's entry: the Corvi UI with the real terminal in its slot.
 *
 * This is where the two UIs meet. `@corvi/ui-corvi` is the app and declares the terminal it needs
 * (`TerminalSlot`); `@corvi/ui-terminal` is that terminal. Neither imports the other, so each is
 * tested on its own page and only this bundle composes both.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CorviApp, preparePage } from "@corvi/ui-corvi/app";
import type { TerminalSlot } from "@corvi/ui-corvi/terminal-slot";
import { TerminalPane } from "@corvi/ui-terminal/pane";
import { CheatSheet } from "@corvi/ui-terminal/cheat-sheet";
import { KittyImageShelf, KittyImageShelfContext } from "@corvi/ui-terminal/kitty-images";

const terminal: TerminalSlot = { Pane: TerminalPane, CheatSheet };

// The kitty images every terminal pane has been sent, kept across the pane's remounts.
const kittyShelf = new KittyImageShelf();

await preparePage();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <KittyImageShelfContext.Provider value={kittyShelf}>
      <CorviApp terminal={terminal} />
    </KittyImageShelfContext.Provider>
  </StrictMode>,
);
