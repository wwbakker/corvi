/** Delivering a script or a prompt: choosing the window and doing what the file said there.
 *
 * A prompt is pasted — a bracketed paste, so a multi-line text lands in the agent's editor whole
 * — and gets Enter only when the prompt submits it. A script is either pasted into a shell and
 * submitted (there, the keystroke is the user's to keep is *reading* it: no completion signal is
 * promised) or run in a new window of its own.
 *
 * Window choice (the agreed rule): `target: active` names the window you are on, and it must be of
 * the right kind — a prompt into an agent, a script into a plain shell — or the delivery is
 * refused (`WrongWindowKind`) with nothing written; the menu, the CLI and the HTTP route all share
 * that refusal here. A prompt's `target: agent` takes the window you are on when it is an agent,
 * otherwise the leftmost agent; with none running it starts the prompt's `start`, and without one
 * there is no window to deliver to. Which windows are agent windows is the caller's knowledge —
 * the app's presenters read `@agent_status` and agent launch metadata — so candidates arrive
 * already sorted by window index and tagged. */
import { mergeTargets, type RunnerTargetDto } from "@corvi/contracts/runners";
import { Effect } from "effect";

import type { CommandFailure, NewWindowOptions } from "@corvi/terminals/model";
import type { Prompt } from "./prompt.ts";
import type { Script } from "./script.ts";

export type WindowKind = "agent" | "plain";

export type CandidateWindow = {
  /** The window's id: stable across the reordering the tabs do. */
  readonly window: string;
  readonly label: string;
  readonly kind: WindowKind;
  readonly active: boolean;
};

/** What every delivery needs besides the file itself. */
export type DeliverContext = {
  readonly changeId: string;
  /** Where a started window begins when the active pane has nowhere to ask. */
  readonly changeDir: string;
  /** The key of the file being delivered. */
  readonly key: string;
  /** The rendered body: the prompt to paste, or the command to run. */
  readonly text: string;
  /** The change's windows, in index order — the order the selection rule walks. */
  readonly candidates: readonly CandidateWindow[];
  /** The window the menu was opened on; `target: active` names this one. */
  readonly explicitWindow?: string;
  /** Extra environment for a window this delivery starts (the change's harness). */
  readonly env?: Record<string, string>;
  /** The harness label that environment belongs to, shown beside the window's name. */
  readonly harness?: string;
  /** Where the run was asked to go, over what its file says: a window it starts runs there. */
  readonly runner?: RunnerTargetDto;
};

export type Delivery = {
  /** Whether Enter followed: a submitted prompt, or a script. */
  readonly submitted: boolean;
  /** A window was started for this run. */
  readonly started: boolean;
  readonly window?: {
    readonly id: string;
    readonly label?: string;
  };
};

/** A delivery that has nowhere to go: `target: active` with no window, or `agent` asked for
 * with no `start` to fall back on. */
export type NoWindowToRunIn = {
  readonly _tag: "NoWindowToRunIn";
};

/** A `target: active` script or prompt whose window is of the other kind: a prompt for a plain
 * shell, or a script for an agent. Nothing was written to it. */
export type WrongWindowKind = {
  readonly _tag: "WrongWindowKind";
  /** The kind the file needs. */
  readonly want: WindowKind;
  readonly window: { readonly id: string; readonly label: string };
};

export type DeliveryFailure = CommandFailure | NoWindowToRunIn | WrongWindowKind;

/** The window you are on, when it is of the kind wanted: an agent for a prompt, a plain shell for
 * a script. This is the rule for `target: active` — every caller (the menu, the CLI, the HTTP
 * route) shares it here. */
const activeWindowFor = (
  want: WindowKind,
  candidates: readonly CandidateWindow[],
  explicit: string | undefined,
): Effect.Effect<CandidateWindow, NoWindowToRunIn | WrongWindowKind> => {
  const here = selectTargetWindow(candidates, "here", explicit);
  if (!here) return Effect.fail({ _tag: "NoWindowToRunIn" });
  if (here.kind !== want) {
    return Effect.fail({ _tag: "WrongWindowKind", want, window: { id: here.window, label: here.label } });
  }
  return Effect.succeed(here);
};

/** The terminal operations delivery needs: start a window and write to one. The host implements it
 * for every window now; delivery does not care how, only that a window can be started and written
 * to. */
export type RunSessions = {
  readonly newWindowRunning: (
    changeId: string,
    dir: string,
    command: string,
    options: NewWindowOptions,
  ) => Effect.Effect<string, CommandFailure>;
  /** Paste into a window of the change. The text names this server's paths; where the window runs
   * on another machine, they are that machine's by the time it is pasted. */
  readonly pastePromptTo: (
    changeId: string,
    window: string,
    text: string,
  ) => Effect.Effect<void, CommandFailure>;
  readonly submit: (window: string) => Effect.Effect<void, CommandFailure>;
};

/** The window a delivery wants: the one you are on when it is of the right kind, else the
 * leftmost of the right kind. `here` is the pane you are on, whatever kind it is. Pure. */
export const selectTargetWindow = (
  candidates: readonly CandidateWindow[],
  want: WindowKind | "here",
  explicit?: string,
): CandidateWindow | undefined => {
  const named = explicit === undefined ? undefined : candidates.find((c) => c.window === explicit);
  const here = named ?? candidates.find((c) => c.active);
  if (want === "here") return here;
  if (here?.kind === want) return here;
  return candidates.find((c) => c.kind === want);
};

const harnessOptions = (context: DeliverContext): Pick<NewWindowOptions, "env" | "harness"> => ({
  ...(context.env === undefined ? {} : { env: context.env }),
  ...(context.harness === undefined ? {} : { harness: context.harness }),
});

/** Send one prompt over the terminal operations: into the agent you are on, an agent's window, or
 * a window it starts. */
export const deliverPrompt = (
  sessions: RunSessions,
  prompt: Prompt,
  context: DeliverContext,
): Effect.Effect<Delivery, DeliveryFailure> =>
  Effect.gen(function* () {
    const { text, changeId, changeDir, candidates } = context;
    const startAndPaste = (start: string): Effect.Effect<Delivery, CommandFailure> =>
      Effect.gen(function* () {
        const started = yield* sessions.newWindowRunning(changeId, changeDir, start, {
          keepOpen: false,
          agent: "agent",
          ...harnessOptions(context),
        });
        yield* sessions.pastePromptTo(changeId, started, text);
        if (prompt.submit) yield* sessions.submit(started);
        return { submitted: prompt.submit, started: true, window: { id: started } };
      });

    if (prompt.target === "new") {
      // The parser refuses a prompt into a new window without `start`; a hand-built one
      // without it has nothing to run the text in.
      if (prompt.start === undefined) return yield* Effect.fail<NoWindowToRunIn>({ _tag: "NoWindowToRunIn" });
      return yield* startAndPaste(prompt.start);
    }
    const target =
      prompt.target === "active"
        ? yield* activeWindowFor("agent", candidates, context.explicitWindow)
        : selectTargetWindow(candidates, "agent", context.explicitWindow);
    if (target) {
      yield* sessions.pastePromptTo(changeId, target.window, text);
      if (prompt.submit) yield* sessions.submit(target.window);
      return {
        submitted: prompt.submit,
        started: false,
        window: { id: target.window, label: target.label },
      };
    }
    if (prompt.target !== "agent" || prompt.start === undefined) {
      return yield* Effect.fail<NoWindowToRunIn>({ _tag: "NoWindowToRunIn" });
    }
    // An agent was asked for, none is running, and the prompt says what to start: start it, and
    // paste into it.
    return yield* startAndPaste(prompt.start);
  });

/** Where a script's own file says a window it starts runs. */
export const scriptTarget = (script: Script): RunnerTargetDto => ({
  ...(script.pool === undefined ? {} : { pool: script.pool }),
  ...(script.backend === undefined ? {} : { backend: script.backend }),
  ...(script.container === undefined ? {} : { container: script.container }),
});

/** Run one script over the terminal operations: in a window of its own, or pasted into the shell
 * you are on and submitted. The caller lists the change's windows; a `target: active` script in a
 * change with none gets a shell from the route first. */
export const deliverScript = (
  sessions: RunSessions,
  script: Script,
  context: DeliverContext,
): Effect.Effect<Delivery, DeliveryFailure> =>
  Effect.gen(function* () {
    const { text, changeId, changeDir, candidates } = context;
    if (script.target === "new") {
      // A notified run that is not kept still keeps a failure: a notification that something went
      // wrong needs the output behind it.
      const keepOpen = script.keepOpen || (script.notify !== false && "on-failure");
      const runner = mergeTargets(scriptTarget(script), context.runner);
      const options: NewWindowOptions = {
        keepOpen,
        ...(script.keepOpen || script.notify !== false
          ? { announce: { label: script.label, notify: script.notify } }
          : {}),
        ...(script.onCreate ? { setup: { key: context.key, label: script.label } } : {}),
        ...harnessOptions(context),
        // The file's own word, and the request's over it; the change and the settings are under both.
        ...(Object.keys(runner).length === 0 ? {} : { runner }),
      };
      const started = yield* sessions.newWindowRunning(changeId, changeDir, text, options);
      return { submitted: true, started: true, window: { id: started } };
    }
    // The shell it is typed into is where it is: asking for somewhere else is not something this
    // run can do, and doing it here anyway would be the wrong system without a word.
    if (context.runner !== undefined && Object.keys(context.runner).length > 0)
      return yield* Effect.fail<CommandFailure>({
        message: `"${script.label}" runs in the shell you are on (target: active), so where it runs cannot be asked for: only a script with target: new takes a pool, a backend or a container`,
        stderr: "",
        exitCode: 1,
      });
    const target = yield* activeWindowFor("plain", candidates, context.explicitWindow);
    yield* sessions.pastePromptTo(changeId, target.window, text);
    yield* sessions.submit(target.window);
    return {
      submitted: true,
      started: false,
      window: { id: target.window, label: target.label },
    };
  });
