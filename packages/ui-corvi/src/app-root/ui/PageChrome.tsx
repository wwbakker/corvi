/** A top-level page's chrome: its title row and, when the page has them, its tabs under it.
 *
 * The block is the page's first child, and the shell's rules for the window's top edge key on it
 * (`app-root/styles/layout.css`): it sticks, bleeds to the window's sides, takes the content's top
 * padding, clears the drawer toggle on a narrow window, and its title row is the window's drag
 * region in the app. A row of the page's own put above it would get none of that, so nothing
 * goes above it — an error banner or a hint comes after. The change's page builds the same block
 * around its own two rows (`.page-chrome.change-chrome`, `ChangeView`), so the rules are shared. */
import type { JSX, ReactNode } from "react";

export function PageChrome({
  title,
  children,
  tabs,
  className,
}: {
  /** The page's name, the row's heading. */
  readonly title: ReactNode;
  /** The rest of the title row, in its order: a spacer, a summary, the page's buttons. */
  readonly children?: ReactNode;
  /** The page's tab row (`nav.tabs`), under the title row and part of the same sticky block. */
  readonly tabs?: ReactNode;
  /** A kind of chrome with rules of its own, beside the block's (`editor-chrome`). */
  readonly className?: string;
}): JSX.Element {
  return (
    <div className={className === undefined ? "page-chrome" : `page-chrome ${className}`}>
      <header>
        <h2>{title}</h2>
        {children}
      </header>
      {tabs}
    </div>
  );
}
