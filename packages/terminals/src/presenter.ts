/** What a window that ran one Corvi command says about itself, from the window facts the
 * command wrapper writes (`@corvi/terminals/model`).
 *
 * Pure — raw window facts in, presentation out — like the agents package's presenter. A run
 * with nothing announced is not this presenter's window; it falls through to the core's defaults. */
import type { TerminalPresenter } from "@corvi/contracts/terminal";
import { COMMAND_ACTION_OPTION, COMMAND_EXIT_OPTION, COMMAND_NOTIFY_OPTION } from "./model.ts";

export const commandWindowPresenter: TerminalPresenter = {
  present: (window) => {
    const label = window.options[COMMAND_ACTION_OPTION]?.trim();
    if (!label) return undefined;
    const rawExit = window.options[COMMAND_EXIT_OPTION]?.trim();
    // An exit code is a small number; anything else (absent, half-written) is "still running".
    const exit =
      rawExit !== undefined && rawExit !== "" && /^\d+$/.test(rawExit) ? Number(rawExit) : undefined;
    // "1": any end wants you; "failure": only an end with a nonzero exit code.
    const notify = window.options[COMMAND_NOTIFY_OPTION];
    const wants = notify === "1" || (notify === "failure" && exit !== undefined && exit !== 0);
    return {
      label,
      running: exit === undefined ? label : "finished",
      state: exit === undefined ? "ok" : "idle",
      busy: exit === undefined,
      // A notified run wants you once — when it ends (or fails). The core only sees the edge into it.
      attention: wants && exit !== undefined,
      note: exit === undefined ? undefined : `finished with exit code ${exit}`,
    };
  },
};
