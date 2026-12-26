/** Whether someone is at Corvi on a computer, from what its pages report. A page that crashed or a
 * computer that went to sleep reports nothing, and so becomes away by itself. */
import { Effect } from "effect";

import { DESK_REPORT_EVERY_MS, DeskReportSchema, type DeskReportDto } from "@corvi/contracts/desk";
import { bodyAs } from "@corvi/contracts/body";

import { runRoute } from "./effect/run.ts";
import { guard, json } from "./web.ts";

/** Someone who touched nothing for this long is away, also when a Corvi window still has the focus. */
const AWAY_AFTER_MS = 2 * 60_000;

/** The last use, and the page it was of; `left` when that page then lost the focus. */
let last: { readonly page: string; readonly at: number; readonly left: boolean } | undefined;

export const reportUse = ({ page, using }: DeskReportDto, now = Date.now()): void => {
  if (using) last = { page, at: now, left: false };
  // Going from one Corvi window to another, the one that is left can report last. A window also loses the
  // focus to a screen lock, long after the user went: only a leave right after a use is one of theirs.
  else if (last?.page === page)
    last = { page, at: now - last.at <= DESK_REPORT_EVERY_MS ? now : last.at, left: true };
};

/** When someone last used Corvi; undefined when nobody has since the server started. */
export const lastUse = (): number | undefined => last?.at;

export const isAtDesk = (now = Date.now()): boolean =>
  last !== undefined && !last.left && now - last.at < AWAY_AFTER_MS;

/** Nobody ever used Corvi: for a test that needs to begin there. */
export const forgetDesk = (): void => {
  last = undefined;
};

export const deskRoutes = guard({
  "/api/desk": {
    POST: (req) =>
      runRoute(
        Effect.map(bodyAs(req, DeskReportSchema), (report) => {
          reportUse(report);
          return json({ ok: true });
        }),
      ),
  },
});
