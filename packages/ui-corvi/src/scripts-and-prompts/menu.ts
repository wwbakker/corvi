/** The scripts and prompts a change's terminal windows may run, as entries of the change's own
 * menu in the title row.
 *
 * There is one menu on a change page: the title row's. It carries the change's lifecycle entries
 * and, under them, the window's work — the scripts in one block, the prompts in the next. The lists
 * are fetched when the menu opens (discovery is per request, so an edited or newly written file
 * shows up on the next open), the client names a file by key when running one, and the text never
 * leaves the machine. After a run the notice names the window it went to and the keyboard goes back
 * to the terminal. */
import { useCallback, useEffect, useRef, useState } from "react";

import { ChangeId } from "@corvi/contracts/changes";
import type { PromptSummaryDto, RunResultDto, ScriptSummaryDto } from "@corvi/contracts/scripts-and-prompts";
import type { TerminalWindow } from "../domain/terminal.ts";
import { useChangeClient } from "../app-root/sources/sources.ts";
import type { MenuItem } from "../app-root/ui/Menu.tsx";

/** What kind of window is on screen. The agent kind is the presented icon — the app's
 * presenters set it from `@agent_status` and agent launch metadata. */
export type WindowKind = "agent" | "plain";

/** A prompt found by id, for a control outside the menu. */
export type NamedPrompt = {
  readonly label: string;
  /** Why it cannot be sent from the window you are on (the menu's own rule, `whyNotHere`), or
   * nothing when it can. */
  readonly whyNot: string | undefined;
  readonly run: () => void;
};

export const kindOf = (window?: TerminalWindow): WindowKind => (window?.icon === "agent" ? "agent" : "plain");

/** Why a script or a prompt cannot be run from the window you are on, or nothing when it can. A new
 * window, and a prompt for the window an agent runs in, fit anywhere; a script for the window you
 * are on only a plain shell — or no window at all, where the server opens the shell it runs in — and
 * a prompt for it only an agent. The server's delivery (`deliverScript`, `deliverPrompt`) enforces
 * the same rule for every caller; the menu says it before you pick. */
export const whyNotHere = (
  kind: "script" | "prompt",
  target: ScriptSummaryDto["target"] | PromptSummaryDto["target"],
  active?: TerminalWindow,
): string | undefined => {
  if (target !== "active") return undefined;
  if (kind === "script")
    return active === undefined || kindOf(active) === "plain"
      ? undefined
      : "Switch to a shell first: this script runs in the window you are on";
  if (active === undefined)
    return "Open an agent's window first: this prompt goes into the window you are on";
  return kindOf(active) === "agent"
    ? undefined
    : "Switch to an agent's window first: this prompt goes into the window you are on";
};

/** A more specific scope's file wins over a more general one's of the same id. */
const SCOPE_RANK: Record<PromptSummaryDto["source"], number> = {
  builtin: 0,
  workspace: 1,
  repository: 2,
};

/** The notice after a run, naming the window it went to ("Pasted into orders-api — read it and
 * send it"). Pure. */
export const noticeFor = (label: string, kind: "script" | "prompt", result: RunResultDto): string => {
  const where = result.window?.label ?? result.window?.id ?? "the terminal";
  if (result.started) {
    return kind === "script"
      ? `Running "${label}" in a new window`
      : `Started a window and pasted "${label}"`;
  }
  if (kind === "script") return `Running "${label}" in ${where}`;
  return result.submitted ? `Sent to ${where}` : `Pasted into ${where} — read it and send it`;
};

type Summary = ScriptSummaryDto | PromptSummaryDto;

/** The scripts and prompts entries of the change's menu, and the way to refresh them. */
export function useScriptsAndPrompts({
  changeId,
  windows,
  disabled,
  onOpenCheatSheet,
  onRan,
  onNotice,
}: {
  changeId: string;
  /** This change's windows, so the menu can say which entries fit the one on screen. */
  windows: TerminalWindow[];
  /** The change's workspace is unavailable: the cheat sheet is local and still offered, but nothing
   * that would reach the remote is. */
  disabled?: boolean;
  /** The cheat sheet is the page's dialog: the menu only asks for it. */
  onOpenCheatSheet: () => void;
  /** The keyboard goes back to the terminal after a run. */
  onRan: () => void;
  /** What the page says after a run: the window it went to, or why it could not run. */
  onNotice: (message: string | null) => void;
}): {
  entries: MenuItem[];
  refresh: () => void;
  /** The prompt with this id, as the most specific scope has it, ready to send — none when no
   * scope has one (the user deleted it). */
  namedPrompt: (id: string) => NamedPrompt | undefined;
} {
  const client = useChangeClient();
  const [scripts, setScripts] = useState<readonly ScriptSummaryDto[]>([]);
  const [prompts, setPrompts] = useState<readonly PromptSummaryDto[]>([]);
  const clear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // A notice is the page's, not the menu's: it outlives the menu closing on the way to the run.
  useEffect(() => () => clearTimeout(clear.current), []);

  const say = useCallback(
    (message: string | null): void => {
      clearTimeout(clear.current);
      onNotice(message);
      if (message !== null) clear.current = setTimeout(() => onNotice(null), 2500);
    },
    [onNotice],
  );

  const refresh = useCallback((): void => {
    const change = ChangeId.make(changeId);
    client.scripts
      .list(change)
      .then(setScripts)
      .catch((e: Error) => say(e.message));
    client.prompts
      .list(change)
      .then(setPrompts)
      .catch((e: Error) => say(e.message));
  }, [client, changeId, say]);

  const active = windows.find((w) => w.active);

  const run = (kind: "script" | "prompt", found: Summary): void => {
    onRan();
    const api = kind === "script" ? client.scripts : client.prompts;
    api
      .run(ChangeId.make(changeId), found.key, active?.id)
      .then((result) => say(noticeFor(found.label, kind, result)))
      .catch((e: Error) => say(e.message));
  };

  const entriesOf = (kind: "script" | "prompt", found: readonly Summary[]): MenuItem[] =>
    found.map((one, index) => {
      // Listed whether or not it fits the window you are on: one that does not is disabled and says
      // why, so a file of yours is never missing from the menu without a word.
      const notHere = whyNotHere(kind, one.target, active);
      return {
        // A script and a prompt may share a label, and a key: the kind tells them apart.
        key: `${kind}:${one.key}`,
        // The change's own endings sit above the scripts, and the scripts above the prompts: a line
        // starts each block.
        separated: index === 0,
        // Named and disabled, not hidden: an unavailable workspace's entries explain themselves the
        // way the change's own menu does, and the cheat sheet (local) stays usable.
        disabled: disabled === true || notHere !== undefined,
        // A repository's own carries its source ("review — orders-api"), so the same id from two
        // checkouts is two entries, each saying whose it is. A change sees one workspace: its files,
        // and the shipped ones, need no such word.
        label: one.source === "repository" ? `${one.label} — ${one.sourceLabel ?? one.source}` : one.label,
        title:
          disabled === true
            ? "Unavailable: this workspace cannot be reached"
            : notHere !== undefined
              ? notHere
              : one.target === "active"
                ? kind === "script"
                  ? "Script, in this shell"
                  : "Prompt, to this agent"
                : one.target === "agent"
                  ? "Prompt, to the window where an agent runs"
                  : kind === "script"
                    ? "Script, in a new window"
                    : "Prompt, in a new window",
        onSelect: () => run(kind, one),
      };
    });

  // The run entries first, then the cheat sheet: the menu's last section is reading, not doing.
  const entries: MenuItem[] = [
    ...entriesOf("script", scripts),
    ...entriesOf("prompt", prompts),
    { label: "terminal cheat sheet", separated: true, onSelect: onOpenCheatSheet },
  ];

  /** One prompt by id, the most specific scope's. `whyNot` says why it may not be sent from the
   * window you are on — the menu's own rule — so a caller outside the menu says the same. */
  const namedPrompt = (id: string): NamedPrompt | undefined => {
    const found = prompts
      .filter((one) => one.key.split(":").at(-1)?.split("/").at(-1) === id)
      .sort((a, b) => SCOPE_RANK[b.source] - SCOPE_RANK[a.source])[0];
    return found === undefined
      ? undefined
      : {
          label: found.label,
          whyNot: whyNotHere("prompt", found.target, active),
          run: () => run("prompt", found),
        };
  };

  return { entries, refresh, namedPrompt };
}
