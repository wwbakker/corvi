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
import type { Action as MenuEntry } from "../app-root/ui/ActionsMenu.tsx";

/** What kind of window is on screen. The agent kind is the presented icon — the app's
 * presenters set it from `@agent_status` and agent launch metadata. */
export type WindowKind = "agent" | "plain";

/** A prompt found by id, for a control outside the menu. */
export type NamedPrompt = {
  readonly label: string;
  /** It may be sent from the window you are on (the menu's own rule, `applicablePrompts`). */
  readonly fits: boolean;
  readonly run: () => void;
};

export const kindOf = (window?: TerminalWindow): WindowKind => (window?.icon === "agent" ? "agent" : "plain");

/** Which scripts this window may run. A new window is offered anywhere; an `active` target only on
 * a plain shell. The server's delivery (`deliverScript`) enforces the same rule for every caller;
 * this filter only keeps the menu from offering what it would refuse. Pure. */
export const applicableScripts = (
  scripts: readonly ScriptSummaryDto[],
  active?: TerminalWindow,
): ScriptSummaryDto[] =>
  scripts.filter(
    (script) => script.target !== "active" || (active !== undefined && kindOf(active) === "plain"),
  );

/** Which prompts this window may send. `agent` and `new` targets are offered anywhere; an `active`
 * target only into the agent you are looking at. The server's delivery (`deliverPrompt`) enforces
 * the same rule. Pure. */
export const applicablePrompts = (
  prompts: readonly PromptSummaryDto[],
  active?: TerminalWindow,
): PromptSummaryDto[] =>
  prompts.filter(
    (prompt) => prompt.target !== "active" || (active !== undefined && kindOf(active) === "agent"),
  );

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
  /** This change's windows, so the filter can see what is on screen. */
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
  entries: MenuEntry[];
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

  const entriesOf = (kind: "script" | "prompt", found: readonly Summary[]): MenuEntry[] =>
    found.map((one, index) => ({
      // A script and a prompt may share a label, and a key: the kind tells them apart.
      key: `${kind}:${one.key}`,
      // The change's own endings sit above the scripts, and the scripts above the prompts: a line
      // starts each block.
      separated: index === 0,
      // Named and disabled, not hidden: an unavailable workspace's entries explain themselves the
      // way the change's own menu does, and the cheat sheet (local) stays usable.
      disabled: disabled === true,
      // A repository's own carries its source ("review — orders-api"), so the same id from two
      // checkouts is two entries, each saying whose it is. A change sees one workspace: its files,
      // and the shipped ones, need no such word.
      label: one.source === "repository" ? `${one.label} — ${one.sourceLabel ?? one.source}` : one.label,
      title:
        disabled === true
          ? "Unavailable: this workspace cannot be reached"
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
    }));

  // The run entries first, then the cheat sheet: the menu's last section is reading, not doing.
  const entries: MenuEntry[] = [
    ...entriesOf("script", applicableScripts(scripts, active)),
    ...entriesOf("prompt", applicablePrompts(prompts, active)),
    { label: "terminal cheat sheet", separated: true, onSelect: onOpenCheatSheet },
  ];

  /** One prompt by id, the most specific scope's. `fits` says whether it may be sent from the window
   * you are on — the menu's own rule — so a caller outside the menu can say why it will not. */
  const namedPrompt = (id: string): NamedPrompt | undefined => {
    const found = prompts
      .filter((one) => one.key.split(":").at(-1)?.split("/").at(-1) === id)
      .sort((a, b) => SCOPE_RANK[b.source] - SCOPE_RANK[a.source])[0];
    return found === undefined
      ? undefined
      : {
          label: found.label,
          fits: applicablePrompts([found], active).length === 1,
          run: () => run("prompt", found),
        };
  };

  return { entries, refresh, namedPrompt };
}
