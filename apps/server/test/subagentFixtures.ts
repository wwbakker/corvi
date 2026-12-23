/**
 * Fixtures for the subagent tests: the reviewer profile they create from, a change of a test's own,
 * and a presence a test scripts, so "live", "gone" and "the host cannot be read" need no terminal
 * host. Tests about the host itself provide `SubagentPresenceLive` instead.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Layer } from "effect";

import type { SubagentRecord } from "@corvi/agents/instance";
import { builtinSubagentProfilesDir, readInstance, writeRecord } from "@corvi/agents/node";
import type { Change } from "@corvi/changes/record";
import type { CommandFailure } from "@corvi/terminals/model";
import { changeDir } from "../src/change/server/index.ts";
import { launchPrompt, type SubagentLauncher } from "../src/subagents/server/instances.ts";
import { SubagentPresence, type Live } from "../src/subagents/server/presence.ts";
import { waiterCount } from "../src/subagents/server/waiters.ts";
import { configPath } from "../src/workspace/server/index.ts";
import { budget, until } from "./helpers.ts";

/** The change's workspace's folder (the default workspace's): where these tests' profiles live. */
export const workspaceDir = (id = "default"): string => join(dirname(configPath()), "workspaces", id);

export const REVIEWER = "workspace:subagents/reviewer";

/** The shipped reviewer is turned off; the tests run a workspace copy of it switched on, as a user
 * does before an agent may use it. */
export const installReviewer = async (): Promise<void> => {
  await mkdir(join(workspaceDir(), "subagents"), { recursive: true });
  const shipped = await readFile(join(builtinSubagentProfilesDir(), "reviewer.subagent.md"), "utf8");
  await writeFile(
    join(workspaceDir(), "subagents", "reviewer.subagent.md"),
    shipped.replace("enabled: false\n", ""),
  );
};

/** A change of its own, so `--any`/`--all` do not see every other test's instances. */
export const isolatedChange = async (): Promise<Change> => {
  const id = `PROJ-${Math.random().toString(36).slice(2, 8)}`;
  const change = {
    id,
    branch: id,
    checkouts: [],
    state: "Implementation",
    createdAt: "2026-01-01T00:00:00.000Z",
  } as Change;
  await mkdir(changeDir(change), { recursive: true });
  return change;
};

/** A launcher that returns a window id no host has, so create/open work without a host or a
 * harness: the subagent's window is gone, as after a reboot. */
export const fakeLauncher: SubagentLauncher = () => Effect.succeed("@fake");

/** Mark an instance's inbound messages through `through` as delivered without claiming a turn:
 * the durable state a settled run leaves behind, so a reply can be attributed to a turn the relay
 * handed over without an open `inFlight` or a live window. */
export const deliveredThrough = async (own: Change, id: string, through: number): Promise<void> => {
  const record = (await Effect.runPromise(readInstance(changeDir(own), id)))!;
  const next: SubagentRecord & { readonly messages?: unknown } = { ...record, deliveredThrough: through };
  await Effect.runPromise(writeRecord(changeDir(own), next));
};

/** Run `event` once `count` waiters are registered. An await registers before it reads the state, so
 * from then on it sees the event either way: as a wake, or in that read. */
export const onceParked = <A, E, R>(count: number, event: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.andThen(
    Effect.promise(() => until(async () => waiterCount(), count, budget(5_000), 10)),
    event,
  );

export type ScriptedPresence = {
  /** The presence the operations read. */
  readonly layer: Layer.Layer<SubagentPresence>;
  /** Opens a window that is live until `gone`, starting on its message as the real launcher does. */
  readonly launcher: SubagentLauncher;
  /** How many windows `launcher` opened in a change. */
  readonly launches: (change: Change) => number;
  /** What the subagent's live window last reported about itself. */
  readonly reports: (
    change: Change,
    id: string,
    status: Pick<Live, "agentStatus" | "agentStatusAt" | "agentMessage" | "agentBlocked" | "agentReportedAt">,
  ) => void;
  /** The subagent's window is gone, as after a reboot. */
  readonly gone: (change: Change, id: string) => void;
  /** The host cannot be read for this change: for the next `reads` reads, or until `readable`. */
  readonly unreadable: (change: Change, reads?: number) => void;
  readonly readable: (change: Change) => void;
  /** The next read of this change's windows never answers; the ones after it do. */
  readonly stallsOnce: (change: Change) => void;
};

/** A presence whose answers the test scripts, each change on its own. */
export const scriptedPresence = (): ScriptedPresence => {
  type State = { readonly live: Map<string, Live>; launches: number; failing: number; stalls: boolean };
  const states = new Map<string, State>();
  const stateOf = (changeId: string): State => {
    const state = states.get(changeId) ?? {
      live: new Map<string, Live>(),
      launches: 0,
      failing: 0,
      stalls: false,
    };
    states.set(changeId, state);
    return state;
  };
  const unread: CommandFailure = {
    message: "the terminal host does not answer",
    stderr: "",
    exitCode: 1,
  };
  return {
    layer: Layer.succeed(SubagentPresence, {
      live: (changeId) =>
        Effect.suspend(() => {
          const state = stateOf(changeId);
          if (state.stalls) {
            state.stalls = false;
            return Effect.never;
          }
          if (state.failing === 0) return Effect.succeed(new Map(state.live));
          state.failing -= 1;
          return Effect.fail(unread);
        }),
      // Only `live` counts the reads: an unreadable host fails both.
      ended: (changeId) =>
        Effect.suspend(() =>
          stateOf(changeId).failing === 0 ? Effect.succeed(new Map()) : Effect.fail(unread),
        ),
    }),
    launcher: (change, record) =>
      Effect.gen(function* () {
        yield* launchPrompt(changeDir(change), record);
        const state = stateOf(change.id);
        state.launches += 1;
        // Two ids, as on the host: the pane's session and the window it is in.
        const windowId = `@scripted-${state.launches}`;
        state.live.set(record.id, { window: `@scripted-pane-${state.launches}`, windowId });
        return windowId;
      }),
    launches: (change) => stateOf(change.id).launches,
    reports: (change, id, status) => {
      const { live } = stateOf(change.id);
      const window = live.get(id);
      if (window === undefined) throw new Error(`no live window for ${id} to report from`);
      live.set(id, { ...window, ...status });
    },
    gone: (change, id) => void stateOf(change.id).live.delete(id),
    unreadable: (change, reads = Number.POSITIVE_INFINITY) => {
      stateOf(change.id).failing = reads;
    },
    readable: (change) => {
      stateOf(change.id).failing = 0;
    },
    stallsOnce: (change) => {
      stateOf(change.id).stalls = true;
    },
  };
};
