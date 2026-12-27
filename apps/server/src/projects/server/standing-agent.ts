/**
 * A project's standing agent: the one agent of a project that Corvi gives work to more than once, where
 * every other is started for one thing. It picks up feedback when the user starts that, and takes the text
 * of the schedules that ask for it. It is a terminal of the project like any other, and closing that ends
 * it.
 *
 * It is started on the first text it is given, and later ones are typed into it.
 */
import { Effect, Schema, Semaphore } from "effect";

import { typedTurn } from "@corvi/agents/harness";
import { InternalError, type CorviError } from "@corvi/contracts/errors";
import type { ProjectDto } from "@corvi/contracts/projects";

import { messageOf } from "../../capabilities/effect/support.ts";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";
import {
  openHarnessWindowIn,
  orchestratorHarnessProfileKey,
  projectScope,
} from "../../harnesses/server/env.ts";
import { agentPaneState, listWindows, typeIntoSession } from "../../terminals/server/index.ts";
import { projectOwner } from "../../terminals/server/owner.ts";
import type { Workspace } from "../../workspace/server/index.ts";

export type StandingAgent = {
  readonly window: string;
  /** The host session it runs in: one pane of its window. */
  readonly pane: string;
  /** What it last reported; absent until it has. */
  readonly status?: "working" | "waiting";
  /** It asked something, and waits for the answer. */
  readonly asks: boolean;
  /** The harness profile it runs in. */
  readonly harness?: string;
};

const internal =
  (what: string) =>
  ({ message }: { readonly message: string }): InternalError =>
    new InternalError({ message: `${what}: ${message}` });

/** The project's standing agent as it is now; undefined when it has none. */
export const standingAgent = (
  workspace: string,
  project: string,
): Effect.Effect<StandingAgent | undefined, InternalError> =>
  Effect.gen(function* () {
    const windows = yield* listWindows(projectOwner(workspace, project)).pipe(
      Effect.mapError(internal("could not read the project's windows")),
    );
    const window = windows.find((one) => one.standing !== undefined);
    if (window?.standing === undefined) return undefined;
    const pane = window.standing;
    // Its own pane's: the user can have split the window, and look at the other half.
    const state = yield* Effect.tryPromise({
      try: () => agentPaneState(pane),
      catch: (cause) =>
        internal("could not ask how the project's agent stands")({ message: messageOf(cause) }),
    });
    // It ended since the windows were read.
    if (state === "gone") return undefined;
    return {
      window: window.id,
      pane,
      ...(state === "working"
        ? { status: "working" }
        : state === "input" || state === "done"
          ? { status: "waiting" }
          : {}),
      asks: state === "input",
      ...(window.harness === undefined ? {} : { harness: window.harness }),
    };
  });

/** How long an agent that was just given a text counts as busy: it reports at its first turn, and a harness
 * that is still starting would lose what is typed into it. */
const TAKES_UP_MS = 60_000;

/** When each project's standing agent was last given a text, by its pane. */
const given = new Map<string, number>();

/** Its turn ended: it has taken up what it was given. */
export const standingTurnEnded = (pane: string): void => void given.delete(pane);

const isFree = (agent: StandingAgent | undefined): boolean => {
  if (agent === undefined) return true;
  const at = given.get(agent.pane);
  const takesUp = at !== undefined && Date.now() - at < TAKES_UP_MS;
  return !takesUp && agent.status !== "working" && !agent.asks;
};

/** Whether it can take a text now: it is not running, or it is done with what it was given. */
export const standingAgentFree = (
  workspace: string,
  project: string,
): Effect.Effect<boolean, InternalError> => Effect.map(standingAgent(workspace, project), isFree);

/** It has other work, or waits for the user: nothing was typed. */
export class StandingAgentBusy extends Schema.TaggedError<StandingAgentBusy>()("StandingAgentBusy", {
  message: Schema.String,
}) {}

/** One text at a time: two must not both start it, nor mix what they type. */
const oneAtATime = Semaphore.makeUnsafe(1);

export type StandingAgentText = {
  readonly workspace: Workspace;
  readonly project: ProjectDto;
  readonly text: string;
};

const give = (
  { workspace, project, text }: StandingAgentText,
  by: "user" | "schedule",
): Effect.Effect<string, CorviError | StandingAgentBusy> =>
  oneAtATime.withPermits(1)(
    Effect.gen(function* () {
      const running = yield* standingAgent(workspace.id, project.id);
      // Asked under the lock: the user can have given it something since the schedule was found due.
      if (by === "schedule" && !isFree(running))
        return yield* new StandingAgentBusy({ message: "the project's standing agent is busy" });
      if (running !== undefined) {
        yield* typeIntoSession(running.pane, typedTurn(text)).pipe(
          Effect.mapError(internal("could not type into the project's agent")),
        );
        given.set(running.pane, Date.now());
        return running.window;
      }
      const reporterDirs = by === "schedule" ? runtimeAgentExtensions()?.dirs : undefined;
      const { window } = yield* openHarnessWindowIn(
        projectScope(workspace, project.id, project.path),
        { harnessProfile: yield* orchestratorHarnessProfileKey(workspace) },
        undefined,
        {
          intent: by === "user" ? "activate" : "background",
          prompt: text,
          standing: true,
          ...(reporterDirs === undefined ? {} : { reporterDirs }),
        },
      );
      // Those of agents that are gone would stay otherwise.
      for (const [pane, at] of given) if (Date.now() - at >= TAKES_UP_MS) given.delete(pane);
      // A new window's first pane has the window's own id.
      given.set(window, Date.now());
      return window;
    }),
  );

/** Give the standing agent the user's text, whatever it is doing. One that is not running is started on it,
 * and takes the active tab. Answers its window. */
export const tellStandingAgent = (text: StandingAgentText): Effect.Effect<string, CorviError> =>
  give(text, "user").pipe(Effect.catchTag("StandingAgentBusy", (busy) => Effect.die(busy)));

/** Give the standing agent a schedule's text, if it is free. One that is not running is started on it, behind
 * what is on screen, and is refused on a harness that cannot report. Answers its window. */
export const tellStandingAgentWhenFree = (
  text: StandingAgentText,
): Effect.Effect<string, CorviError | StandingAgentBusy> => give(text, "schedule");
