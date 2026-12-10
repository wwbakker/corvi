/**
 * The sidebar's width (stored, clamped to the platform's minimum) and a change row's second line:
 * its activity, its builds and its workflow step.
 */
import { type JSX } from "react";
import { AgentIcon, CiIcon, HaltIcon, TerminalIcon } from "./ui/icons.tsx";
import type { TerminalWindow } from "../domain/terminal.ts";
import type { WorkflowPointerDto } from "@corvi/contracts/change-workflow";
import { type ChangeSummary } from "../domain/change.ts";
import { trafficLightInset } from "../domain/chrome.ts";
import { getPref } from "./prefs.ts";
import { hostOf } from "./host.ts";
import { interfaceSize } from "./textSize.ts";

/** How wide the column is, remembered between visits: it is furniture, and moving it back every
 * morning would be its own small annoyance. A cookie rather than localStorage: the app serves
 * itself from a fresh port every launch, and localStorage is scoped to the port (see prefs.ts). */
export const WIDTH_KEY = "corvi:sidebar-width";

export const MIN = 160;

export const MAX = 480;

/** The app window's first row starts with the traffic lights on macOS (packages/ui-corvi/src/domain/chrome.ts), and
 * the switcher sits to their right: there the column cannot be narrower than the space they take
 * plus a switcher you can read. Truncating that control is not a narrower column, it is a broken
 * one. A browser has no lights and keeps the column's own minimum. */
export const minWidth = (): number =>
  hostOf()?.platform === "darwin" ? MIN + trafficLightInset(interfaceSize.read() / 100) : MIN;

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
 * row, so it needs no icon here. */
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

/** Whether anything in the change needs you or is working: an agent if it has one (the warning
 * colour while one is blocked on your input, else green while one works), a terminal otherwise
 * (green while one runs something). Nothing when it has no windows. Clicking it opens the window
 * it is about — an agent that needs your input first, then a working one — without leaving the
 * column's row: it is inside the change's button, so it stops the click there. */
export function Activity({
  windows,
  viewing,
  onOpen,
}: {
  windows: readonly TerminalWindow[];
  /** The change's terminal is on screen: its output needs no bell. */
  viewing: boolean;
  onOpen: (windowId: string) => void;
}): JSX.Element | null {
  if (windows.length === 0) return null;
  const agents = windows.filter((w) => w.icon === "agent");
  const pool = agents.length > 0 ? agents : windows;
  const working = pool.filter((w) => w.state === "ok");
  // An agent blocked on you is what to open first: nothing happens until you answer it.
  const blocked = pool.filter((w) => w.attention && w.attentionReason === "input");
  const target = blocked[0] ?? working[0] ?? pool.find((w) => w.active) ?? pool[0];
  if (target === undefined) return null;
  const what = agents.length > 0 ? "agent" : "terminal";
  const title =
    blocked.length > 0
      ? `${blocked.length} ${what}${blocked.length === 1 ? " needs" : "s need"} your input — open ${target.label}`
      : working.length > 0
        ? `${working.length} ${what}${working.length === 1 ? "" : "s"} working — open ${target.label}`
        : `${pool.length} ${what}${pool.length === 1 ? "" : "s"}, none working — open ${target.label}`;
  const stateClass = blocked.length > 0 ? "state-warn" : working.length > 0 ? "state-ok" : "state-idle";
  const bell = !viewing && windows.some((w) => w.activity);
  return (
    <span
      className={`activity ${stateClass}`}
      data-window-id={target.id}
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(target.id);
      }}
    >
      {agents.length > 0 ? <AgentIcon title={title} /> : <TerminalIcon title={title} />}
      {bell && <span className="bell" title="new output" />}
    </span>
  );
}

/** Where the change's workflow is: the current step's name, marked when it waits for the user. */
export function StepBadge({ pointer }: { pointer: WorkflowPointerDto | undefined }): JSX.Element | null {
  if (pointer === undefined) return null;
  const title =
    pointer.status === "waiting"
      ? `workflow halted before ${pointer.label}: waiting for you to continue`
      : pointer.status === "finished"
        ? "workflow finished"
        : `workflow step: ${pointer.label}`;
  return (
    <span className={`step-badge ${pointer.status}`} title={title}>
      {pointer.status === "waiting" && <HaltIcon title="halted" />}
      <span className="step-label">{pointer.status === "finished" ? "done" : pointer.label}</span>
    </span>
  );
}
