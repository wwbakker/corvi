/**
 * A side pane that is put away to give its neighbour the room: the button that hides it, in the
 * pane's own head, and the rail that stays in its place with the button that brings it back. Whether
 * it is away is the user's own, kept in a cookie (prefs.ts) under the pane's `pref`.
 */
import { type JSX, type RefObject, useEffect, useRef, useState } from "react";
import { getPref, setPref } from "../prefs.ts";
import { CollapsePaneIcon, ExpandPaneIcon } from "./icons.tsx";

export type CollapsiblePane = {
  readonly collapsed: boolean;
  readonly toggle: () => void;
  /** The button drawn now, which is another once the pane is toggled. */
  readonly button: RefObject<HTMLButtonElement | null>;
};

/** Whether the pane is put away, and what toggles it. The keyboard stays on the button: the one
 * pressed goes with the pane (or the rail), and the other takes its focus. */
export const useCollapsiblePane = (pref: string): CollapsiblePane => {
  const [collapsed, setCollapsed] = useState(() => getPref(pref) === "collapsed");
  const button = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    button.current?.focus();
  }, [collapsed]);
  const toggle = (): void => {
    toggled.current = true;
    setCollapsed(!collapsed);
    setPref(pref, collapsed ? "open" : "collapsed");
  };
  return { collapsed, toggle, button };
};

/** The button in the pane's head. `name` says what is hidden: "the file list". */
export function CollapseButton({ pane, name }: { pane: CollapsiblePane; name: string }): JSX.Element {
  return (
    <button
      ref={pane.button}
      type="button"
      className="pane-toggle"
      aria-expanded
      aria-label={`Hide ${name}`}
      title={`hide ${name}`}
      onClick={pane.toggle}
    >
      <CollapsePaneIcon />
    </button>
  );
}

/** What stays of a pane put away. */
export function CollapsedRail({ pane, name }: { pane: CollapsiblePane; name: string }): JSX.Element {
  return (
    <div className="pane-rail">
      <button
        ref={pane.button}
        type="button"
        className="pane-toggle"
        aria-expanded={false}
        aria-label={`Show ${name}`}
        title={`show ${name}`}
        onClick={pane.toggle}
      >
        <ExpandPaneIcon />
      </button>
    </div>
  );
}
