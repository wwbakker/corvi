/**
 * The sidebar's width (stored, clamped to the platform's minimum) and a change row's CI/review icons.
 */
import { type JSX } from "react";
import { CiIcon } from "./ui/icons.tsx";
import { type ChangeSummary } from "../domain/change.ts";
import { TRAFFIC_LIGHTS } from "../domain/chrome.ts";
import { getPref } from "./prefs.ts";
import { hostOf } from "./host.ts";

/** How wide the column is, remembered between visits: it is furniture, and moving it back every
 * morning would be its own small annoyance. A cookie rather than localStorage: the app serves
 * itself from a fresh port every launch, and localStorage is scoped to the port (see prefs.ts). */
export const WIDTH_KEY = "corvi:sidebar-width";

export const MIN = 160;

export const MAX = 480;

/** The app window's first row starts with the traffic lights on macOS (apps/web/src/domain/chrome.ts), and
 * the switcher sits to their right: there the column cannot be narrower than the space they take
 * plus a switcher you can read. Truncating that control is not a narrower column, it is a broken
 * one. A browser has no lights and keeps the column's own minimum. */
export const minWidth = (): number => (hostOf()?.platform === "darwin" ? MIN + TRAFFIC_LIGHTS.inset : MIN);

export const storedWidth = (): number => {
  const stored = Number(getPref(WIDTH_KEY));
  return stored >= minWidth() && stored <= MAX ? stored : Math.max(220, minWidth());
};

export const CI_WORDS: Record<string, string> = {
  ok: "builds green",
  pending: "building",
  error: "build failing",
  warn: "builds need attention",
  none: "no builds",
};

/** What the change's builds are doing. Its own state is the coloured bar down the left of the
 * row, and its terminals are the rows underneath, so neither needs an icon here. */
export function Icons({ summary }: { summary?: ChangeSummary }): JSX.Element {
  const ci = summary?.state ?? "none";
  return (
    <span className="icons">
      <span className={summary ? `state-${ci}` : "state-idle"}>
        <CiIcon title={CI_WORDS[ci] ?? "builds"} />
      </span>
    </span>
  );
}
