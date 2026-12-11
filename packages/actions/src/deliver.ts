/** Delivering an action: choosing the window and doing what the file said there.
 *
 * A prompt is pasted — a bracketed paste, so a multi-line text lands in the agent's editor whole
 * — and gets Enter only when the action submits it. A command is either pasted into a shell and
 * submitted (there, the keystroke is the user's to keep is *reading* it: no completion signal is
 * promised) or run in a new window of its own.
 *
 * Window choice (the agreed rule): `target: active` names the window you are on, and it must be of
 * the action's kind — a prompt into an agent, a command into a plain shell — or the delivery is
 * refused (`WrongWindowKind`) with nothing written; the menu, the CLI and the HTTP route all share
 * that refusal here. `target: agent` takes the window you are on when it is an agent, otherwise
 * the leftmost agent; with none running it starts the action's `start`, and without one there is
 * no window to deliver to. Which
 * windows are agent windows is the caller's knowledge — the app's presenters read `@agent_status`
 * and agent launch metadata — so candidates arrive already sorted by window index and tagged. */
import { Effect } from "effect";

import type { Action } from "./model.ts";
import type { CommandFailure, NewWindowOptions } from "@corvi/terminals/model";

export type WindowKind = "agent" | "plain";

export type CandidateWindow = {
  /** The window's id: stable across the reordering the tabs do. */
  readonly window: string;
  readonly label: string;
  readonly kind: WindowKind;
  readonly active: boolean;
};

export type DeliverRequest = {
  readonly changeId: string;
  /** Where a started window begins when the active pane has nowhere to ask. */
  readonly changeDir: string;
  readonly action: Action;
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
};

export type Delivery = {
  /** Whether Enter followed: a submitted prompt, or a command. */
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
export type NoWindowForAction = {
  readonly _tag: "NoWindowForAction";
};

/** A `target: active` action whose window is of the other kind: a prompt for a plain shell, or a
 * command for an agent. Nothing was written to it. */
export type WrongWindowKind = {
  readonly _tag: "WrongWindowKind";
  /** The kind the action needs. */
  readonly want: WindowKind;
  readonly window: { readonly id: string; readonly label: string };
};

export type DeliveryFailure = CommandFailure | NoWindowForAction | WrongWindowKind;

/** The kind of window an action delivered into an existing window belongs in: a prompt goes to an
 * agent, a command to a plain shell. This is the rule for `target: active`, which names the window
 * you are on — every caller (the menu, the CLI, the HTTP route) shares it through `deliverAction`. */
const windowKindFor = (action: Action): WindowKind => (action.kind === "prompt" ? "agent" : "plain");

/** The window you are on, when it is of the action's kind. */
const activeWindowFor = (
  action: Action,
  candidates: readonly CandidateWindow[],
  explicit: string | undefined,
): Effect.Effect<CandidateWindow, NoWindowForAction | WrongWindowKind> => {
  const here = selectTargetWindow(candidates, "here", explicit);
  if (!here) return Effect.fail({ _tag: "NoWindowForAction" });
  const want = windowKindFor(action);
  if (here.kind !== want) {
    return Effect.fail({ _tag: "WrongWindowKind", want, window: { id: here.window, label: here.label } });
  }
  return Effect.succeed(here);
};

/** The terminal operations action delivery needs: start a window and write to one. The host
 * implements it for every window now; delivery does not care how, only that a window can be
 * started and written to. */
export type ActionSessions = {
  readonly newWindowRunning: (
    changeId: string,
    dir: string,
    command: string,
    options: NewWindowOptions,
  ) => Effect.Effect<string, CommandFailure>;
  readonly pastePromptTo: (window: string, text: string) => Effect.Effect<void, CommandFailure>;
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

/** Run one action over the terminal operations. The caller lists the change's windows; a
 * `target: active` command in a change with none gets a shell from the route first, and any other
 * delivery that finds no window it may use is a `NoWindowForAction`. */
export const deliverAction = (
  sessions: ActionSessions,
  request: DeliverRequest,
): Effect.Effect<Delivery, DeliveryFailure> =>
  Effect.gen(function* () {
    const { action, text, changeId, changeDir, candidates } = request;

    if (action.kind === "prompt") {
      if (action.target === "new") {
        // The parser refuses a prompt into a new window without `start`; a hand-built one
        // without it has nothing to run the text in.
        if (action.start === undefined) {
          return yield* Effect.fail<NoWindowForAction>({ _tag: "NoWindowForAction" });
        }
        const started = yield* sessions.newWindowRunning(changeId, changeDir, action.start, {
          keepOpen: false,
          agent: "agent",
          ...(request.env === undefined ? {} : { env: request.env }),
          ...(request.harness === undefined ? {} : { harness: request.harness }),
        });
        yield* sessions.pastePromptTo(started, text);
        if (action.submit) yield* sessions.submit(started);
        return { submitted: action.submit, started: true, window: { id: started } };
      }
      const target =
        action.target === "active"
          ? yield* activeWindowFor(action, candidates, request.explicitWindow)
          : selectTargetWindow(candidates, "agent", request.explicitWindow);
      if (target) {
        yield* sessions.pastePromptTo(target.window, text);
        if (action.submit) yield* sessions.submit(target.window);
        return {
          submitted: action.submit,
          started: false,
          window: { id: target.window, label: target.label },
        };
      }
      if (action.target !== "agent" || action.start === undefined) {
        return yield* Effect.fail<NoWindowForAction>({ _tag: "NoWindowForAction" });
      }
      // An agent was asked for, none is running, and the action says what to start: start it,
      // and paste into it.
      const started = yield* sessions.newWindowRunning(changeId, changeDir, action.start, {
        keepOpen: false,
        agent: "agent",
        ...(request.env === undefined ? {} : { env: request.env }),
        ...(request.harness === undefined ? {} : { harness: request.harness }),
      });
      yield* sessions.pastePromptTo(started, text);
      if (action.submit) yield* sessions.submit(started);
      return { submitted: action.submit, started: true, window: { id: started } };
    }

    // A command: in a window of its own, or pasted into the shell you are on and submitted.
    if (action.target === "new") {
      // A notified run that is not kept still keeps a failure: a notification that something went
      // wrong needs the output behind it.
      const keepOpen = action.keepOpen || (action.notify !== false && "on-failure");
      const options: NewWindowOptions = {
        keepOpen,
        ...(action.keepOpen || action.notify !== false
          ? { announce: { label: action.label, notify: action.notify } }
          : {}),
        ...(request.env === undefined ? {} : { env: request.env }),
        ...(request.harness === undefined ? {} : { harness: request.harness }),
      };
      const started = yield* sessions.newWindowRunning(changeId, changeDir, text, options);
      return { submitted: true, started: true, window: { id: started } };
    }
    const target = yield* activeWindowFor(action, candidates, request.explicitWindow);
    yield* sessions.pastePromptTo(target.window, text);
    yield* sessions.submit(target.window);
    return {
      submitted: true,
      started: false,
      window: { id: target.window, label: target.label },
    };
  });
