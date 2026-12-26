/** Tells the server that someone is at this page, for the phone that then stays silent
 * (`apps/server/src/capabilities/desk.ts`). */
import { DESK_REPORT_EVERY_MS, type DeskReportDto } from "@corvi/contracts/desk";

/** What shows a hand on the keyboard or the mouse. */
const USES = ["keydown", "pointerdown", "pointermove", "wheel"] as const;

/** Whether this page has the keyboard. Focusing a frame still means the page around it is the one you
 * are looking at. */
export const pageFocused = (): boolean => document.hasFocus() || document.activeElement?.tagName === "IFRAME";

/** Report the use of the page, until the returned stop is called. */
export const reportDesk = (report: (report: DeskReportDto) => void): (() => void) => {
  const page = crypto.randomUUID();
  let reported = Number.NEGATIVE_INFINITY;
  const use = (): void => {
    // A mouse that passes over a window behind another one is not at it.
    if (!pageFocused() || performance.now() - reported < DESK_REPORT_EVERY_MS) return;
    reported = performance.now();
    report({ page, using: true });
  };
  const leave = (): void => {
    if (pageFocused()) return;
    reported = Number.NEGATIVE_INFINITY;
    report({ page, using: false });
  };
  const options = { capture: true, passive: true };
  for (const kind of USES) window.addEventListener(kind, use, options);
  window.addEventListener("focus", use);
  window.addEventListener("blur", leave);
  use();
  return () => {
    for (const kind of USES) window.removeEventListener(kind, use, options);
    window.removeEventListener("focus", use);
    window.removeEventListener("blur", leave);
  };
};
