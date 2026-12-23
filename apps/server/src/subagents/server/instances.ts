/**
 * Subagent instances: create, open, close, message, and await.
 *
 * Composes three things: the instance store (`@corvi/agents/node`, one directory per subagent),
 * the terminal (one host session per attached subagent, discovered by its session metadata), and
 * the waiter registry (`./waiters.ts`, the long poll's parking lot). The server is the single
 * writer of the `session.json` records and the message files; **every** read-modify-write of a
 * record goes through the store's per-subagent lock (`mutateRecord`/`appendMessageAndPatch`/
 * `claimInbound`), so two concurrent requests cannot interleave a cursor, an in-flight marker, or
 * a log.
 *
 * Presence is a live host session whose metadata carries `subagentId`, opened here and read back
 * with the host list (`./presence.ts`). Activity is the reporter's status (the CLI/HTTP store, or
 * the host's OSC parse), except that a claimed turn reads as working even while the reporter's last
 * status is a stale `waiting`. The one stored fact is `inFlight`: whether a turn was in flight
 * cannot be derived after a reboot, so it is written when `next` hands a message over and cleared
 * when the reply settles.
 */

import {
  LOCAL_WORKER,
  mergeTargets,
  type PlacementDto,
  type RunnerTargetDto,
  type WorkerId,
} from "@corvi/contracts/runners";
import { remoteWorkerFacts } from "@corvi/terminals/node/workers";
import { workspaceOf } from "../../workspace/server/index.ts";
import { currentAvailabilityInputs, refuseDisabled } from "../../harnesses/server/availability.ts";
import { Effect, Result, Semaphore } from "effect";

import { describeHarnessProfileError } from "@corvi/agents/harness-profile-discovery";
import { harnessProfileFieldsOf } from "@corvi/agents/subagent-profile";
import {
  REPLY_OVERDUE_MS,
  REPLY_SILENT_MS,
  replyOverdueOf,
  viewOf,
  type ReplyOverdue,
  type SubagentRecord,
  type SubagentWithMessages,
} from "@corvi/agents/instance";
import {
  appendMessageAndPatch,
  claimInbound,
  releaseClaim,
  createInstance,
  findCreatedByKey,
  instanceDir,
  readInstance,
  listInstances,
  listInstancesStrict,
  mutateRecord,
  removeInstance,
  SubagentStoreError,
  withCreateLock,
} from "@corvi/agents/node";
import type {
  SubagentCreateRequestDto,
  SubagentInstanceDto,
  SubagentPaneStatusDto,
} from "@corvi/contracts/subagents";
import { BadRequestError, ConflictError, NotFoundError } from "@corvi/contracts/errors";
import type { QueuedInDto } from "@corvi/contracts/pools";
import type { CommandFailure } from "@corvi/terminals/model";
import { announce } from "../../capabilities/bus.ts";
import { envNumber, messageOf } from "../../capabilities/effect/support.ts";
import { changeDir, factsFor } from "../../change/server/index.ts";
import {
  killHostWindow,
  newSubagentWindow,
  subagentWindowEnv,
  selectWindowById,
  placementFor,
  containerAsSeenBy,
} from "../../terminals/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { profileNamed, profileOfferedIn } from "./run.ts";
import {
  harnessProfileDiscoveryFor,
  resolveSubagentHarnessProfile,
  subagentHarnessProfileDecisions,
  subagentHarnessProfileLaunch,
  implementationOf,
  requireImplementation,
  trustLaunch,
  turnsTypedIntoPane,
  withWarningsLine,
} from "../../harnesses/server/index.ts";
import {
  endedBySubagent,
  seenWindows,
  SubagentPresence,
  windowIn,
  type Ended,
  type Live,
  type SeenWindow,
} from "./presence.ts";
import { renderSubagentBody } from "./prompt.ts";
import { LAUNCHING } from "./typed.ts";
import { notify } from "./waiters.ts";
import {
  extensionProblems,
  harnessProgramProblem,
  harnessStartProblem,
  problemFor,
  programMissingOn,
} from "./readiness.ts";
import { isOnWorker } from "../../workers/server/askedPrograms.ts";
import type { HarnessImplementation } from "@corvi/agents/harnesses";
import type { GlobalExtensionName } from "@corvi/agents/node";
import { runtimeAgentExtensions } from "../../capabilities/runtime.ts";
import { changeOwner } from "../../terminals/server/owner.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { admit, placesInQueue } from "../../pools/server/admit.ts";

export const now = (): string => new Date().toISOString();

/** One open per subagent at a time: two concurrent opens would otherwise both see "not live" and
 * launch two host sessions for one id. An in-process lock is enough, since the server is the only
 * writer of the instances. */
const openLocks = new Map<string, Semaphore.Semaphore>();
const openLock = (key: string): Semaphore.Semaphore => {
  let lock = openLocks.get(key);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    openLocks.set(key, lock);
  }
  return lock;
};

/** The `viewOf` input for a window: one projection, so `toDto` and `awaitReady` cannot disagree
 * about presence or the reporter's status. */
export const viewInputOf = ({
  presence,
  live,
}: SeenWindow): {
  readonly presence: SeenWindow["presence"];
  readonly agentStatus?: "working" | "waiting";
} => ({ presence, agentStatus: live?.agentStatus });

/** What a live pane last reported about itself, for the views: absent when it has reported
 * nothing (or there is no live pane). */
export const paneStatusOf = (live: Live | undefined): SubagentPaneStatusDto | undefined =>
  live?.agentStatus === undefined
    ? undefined
    : {
        status: live.agentStatus,
        ...(live.agentStatusAt === undefined ? {} : { at: live.agentStatusAt }),
        ...(live.agentMessage === undefined ? {} : { message: live.agentMessage }),
        ...(live.agentBlocked === true ? { blocked: true } : {}),
      };

/** Whether the record's turn in flight looks finished without a recorded reply (`replyOverdueOf`),
 * now. A silent turn names its harness's extension problem, when `problems` (`extensionProblems`)
 * has one, as its cause. `CORVI_REPLY_OVERDUE_MS` and `CORVI_REPLY_SILENT_MS` shorten the graces
 * for a test; read per call. */
export const replyOverdueFor = (
  record: SubagentWithMessages,
  window: SeenWindow,
  problems: ReadonlyMap<GlobalExtensionName, string> = new Map(),
): ReplyOverdue | undefined => {
  const { live } = window;
  const overdue = replyOverdueOf(
    record,
    {
      ...viewInputOf(window),
      ...(live?.agentStatusAt === undefined ? {} : { agentStatusAt: live.agentStatusAt }),
      ...(live?.agentBlocked === true ? { agentBlocked: true } : {}),
      ...(live?.agentReportedAt === undefined ? {} : { agentReportedAt: live.agentReportedAt }),
      // Statuses are kept in this process's memory: none from before it started is known.
      reportsSince: performance.timeOrigin,
    },
    Date.now(),
    envNumber("CORVI_REPLY_OVERDUE_MS", REPLY_OVERDUE_MS, 0),
    envNumber("CORVI_REPLY_SILENT_MS", REPLY_SILENT_MS, 0),
  );
  const cause = problemFor(problems, record.harness);
  return overdue !== undefined && "silentSince" in overdue && cause !== undefined
    ? { ...overdue, cause }
    : overdue;
};

/** What is wrong with each global extension now, for the views and awaits of this process. */
export const currentExtensionProblems = (): Effect.Effect<ReadonlyMap<GlobalExtensionName, string>> =>
  extensionProblems(runtimeAgentExtensions()?.dirs);

/** What an unpinned record's next start runs in, for the views (`currentHarnessProfiles`). */
export type CurrentHarnessProfile =
  | {
      readonly key: string;
      readonly from: "profile" | "change" | "default";
    }
  | { readonly problem: string };

/** What a view shows beyond the record and its live window. `current` is what an unpinned
 * record's next start runs in; a read that does not show it (the power monitor's) leaves it out.
 * `ended` is how the subagent's last window ended, shown only while it is interrupted. */
export type ViewExtras = {
  readonly current?: CurrentHarnessProfile;
  readonly problems?: ReadonlyMap<GlobalExtensionName, string>;
  readonly ended?: Ended;
};

export const toDto = (
  record: SubagentWithMessages,
  window: SeenWindow,
  { current, problems, ended }: ViewExtras = {},
): SubagentInstanceDto => {
  const { live } = window;
  const view = viewOf(record, viewInputOf(window), record.messages);
  const replyOverdue = replyOverdueFor(record, window, problems);
  const pane = paneStatusOf(live);
  return {
    id: record.id,
    changeId: record.changeId,
    profile: record.profile,
    label: record.label,
    ...(record.harnessProfileKey === undefined ? {} : { harnessProfileKey: record.harnessProfileKey }),
    ...(record.harnessProfileFrom === undefined ? {} : { harnessProfileFrom: record.harnessProfileFrom }),
    ...(record.harnessProfileKey !== undefined || current === undefined
      ? {}
      : "problem" in current
        ? { currentHarnessProfileProblem: current.problem }
        : { currentHarnessProfileKey: current.key, currentHarnessProfileFrom: current.from }),
    harness: record.harness,
    ...(record.model === undefined ? {} : { model: record.model }),
    ...(record.effort === undefined ? {} : { effort: record.effort }),
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    ...view,
    ...(replyOverdue === undefined ? {} : { replyOverdue }),
    ...(pane === undefined ? {} : { pane }),
    ...(view.interrupted && ended !== undefined ? { windowEnded: ended } : {}),
    ...(record.queuedAt === undefined || live !== undefined ? {} : { queuedAt: record.queuedAt }),
    // Stable identities for the pane to render and the window to focus; `windowIndex` is a
    // positional fallback only, and is omitted when the rebuild did not contain the window.
    ...(live === undefined
      ? {}
      : {
          paneId: live.window,
          windowId: live.windowId,
          ...(live.index === undefined ? {} : { windowIndex: live.index }),
        }),
    log: record.log,
    messages: [...record.messages],
  };
};

export const notFound = (id: string): NotFoundError =>
  new NotFoundError({ message: `no such subagent: ${id}` });

export const requireInstance = (
  change: Change,
  id: string,
): Effect.Effect<SubagentWithMessages, NotFoundError> =>
  Effect.flatMap(readInstance(changeDir(change), id), (record) =>
    record === null ? Effect.fail(notFound(id)) : Effect.succeed(record),
  );

/** What each unpinned record's next start runs in, by record id: the decision a start makes,
 * including a harness profile it cannot resolve, so the page and the CLI name what the start will
 * do — or why it will not. A pinned record has no entry. */
const currentHarnessProfiles = (
  change: Change,
  records: readonly SubagentRecord[],
): Effect.Effect<ReadonlyMap<string, CurrentHarnessProfile>> =>
  Effect.gen(function* () {
    const unpinned = records.filter((record) => record.harnessProfileKey === undefined);
    if (unpinned.length === 0) return new Map<string, CurrentHarnessProfile>();
    const outcomes = yield* subagentHarnessProfileDecisions(change, unpinned);
    return new Map(
      outcomes.map(({ record, decision }): [string, CurrentHarnessProfile] => {
        if (Result.isFailure(decision)) {
          return [record.id, { problem: describeHarnessProfileError(decision.failure) }];
        }
        return [record.id, { key: decision.success.resolved.key, from: decision.success.source }];
      }),
    );
  });

/** The DTO for one record, with what its next start runs in. */
const viewDto = (
  change: Change,
  record: SubagentWithMessages,
  window: SeenWindow,
): Effect.Effect<SubagentInstanceDto, never, SubagentPresence> =>
  Effect.gen(function* () {
    const current = yield* currentHarnessProfiles(change, [record]);
    const problems = yield* currentExtensionProblems();
    // Read only for a record with no live window: nothing else shows how a window ended.
    const ended = window.live === undefined ? (yield* endedBySubagent(change.id)).get(record.id) : undefined;
    return toDto(record, window, { current: current.get(record.id), problems, ended });
  });

/** The DTO for one instance, freshly read with its live window. */
const refreshSubagent = (
  change: Change,
  id: string,
): Effect.Effect<SubagentInstanceDto, NotFoundError, SubagentPresence> =>
  Effect.gen(function* () {
    const record = yield* requireInstance(change, id);
    const seen = yield* seenWindows(change.id);
    return yield* viewDto(change, record, seen(id));
  });

export const listSubagents = (
  change: Change,
): Effect.Effect<readonly SubagentInstanceDto[], never, SubagentPresence> =>
  Effect.gen(function* () {
    const records = yield* listInstances(changeDir(change));
    const seen = yield* seenWindows(change.id);
    const current = yield* currentHarnessProfiles(change, records);
    const problems = yield* currentExtensionProblems();
    const ended = yield* endedBySubagent(change.id);
    return records.map((record) =>
      toDto(record, seen(record.id), {
        current: current.get(record.id),
        problems,
        ended: ended.get(record.id),
      }),
    );
  });

/** The subagent views, read strictly for the power monitor: an unreadable store or host is a
 * failure, not an empty list, because "no subagents" would let the machine power off. The page's
 * own `listSubagents` stays best-effort. */
export const listSubagentsStrict = (
  change: Change,
): Effect.Effect<readonly SubagentInstanceDto[], SubagentStoreError | CommandFailure, SubagentPresence> =>
  Effect.gen(function* () {
    const records = yield* listInstancesStrict(changeDir(change));
    const presence = yield* SubagentPresence;
    const live = yield* presence.live(change.id);
    return records.map((record) => toDto(record, windowIn(live, record.id)));
  });

export const showSubagent = (
  change: Change,
  id: string,
): Effect.Effect<SubagentInstanceDto, NotFoundError, SubagentPresence> => refreshSubagent(change, id);

/** A filename-shaped id derived from the label, with a timestamp and a counter for uniqueness. */
const uniqueId = (change: Change, label: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const slug =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 24) || "subagent";
    const stamp = now()
      .replace(/[-:T.]/g, "")
      .slice(0, 15);
    for (let attempt = 1; ; attempt += 1) {
      const id = attempt === 1 ? `${slug}-${stamp}` : `${slug}-${stamp}-${attempt}`;
      const taken = yield* readInstance(changeDir(change), id);
      if (taken === null) return id;
    }
  });

/** How an instance's window is opened. The default creates the host session and returns its id;
 * a test can supply one that returns a fake id, which is the only part of create/open that
 * touches the terminal substrate. The caller persists the id under the lock. */
export type SubagentLauncher = {
  (change: Change, record: SubagentRecord): Effect.Effect<string, BadRequestError>;
  /** What would refuse this start, asked before it waits for a slot: something that can never start is
   * refused when it is asked for, not at its turn. */
  readonly check?: (change: Change, record: SubagentRecord) => Effect.Effect<unknown, BadRequestError>;
};

/** The argv and working directory a subagent's host window runs: the program's session pinned to
 * an id made from the subagent's (`subagent.sessionId` on its harness's implementation), or what
 * else its harness resumes by, in the subagent's own directory.
 * Pure, so the resume contract a reopen depends on is testable without a session. */
export const subagentLaunch = (
  changeDirPath: string,
  record: SubagentRecord,
  prompt?: string,
): { readonly cwd: string; readonly command: string[] } => {
  const cwd = instanceDir(changeDirPath, record.id);
  const implementation = implementationOf(record.harness);
  const launch = implementation.subagent.launch({
    sessionId: implementation.subagent.sessionId(record.changeId, record.id),
    label: record.label,
    cwd,
    ...(record.model === undefined ? {} : { model: record.model }),
    ...(record.effort === undefined ? {} : { effort: record.effort }),
    ...(prompt === undefined ? {} : { prompt }),
  });
  return { cwd, command: [launch.command, ...launch.args] };
};

/** The message a subagent whose turns are typed into its pane starts on: its next inbound message, claimed
 * as `corvi subagent next` would, for the launch to pass on its command line. A message typed into
 * a program that has only just started can be lost, so the first one is never typed. Nothing for
 * any other harness, whose relay asks for its messages itself. */
export const launchPrompt = (
  changeDirPath: string,
  record: SubagentRecord,
): Effect.Effect<{ readonly number: number; readonly body: string } | undefined, BadRequestError> =>
  turnsTypedIntoPane(record.harness)
    ? claimInbound(changeDirPath, record.id, now(), undefined, LAUNCHING).pipe(
        Effect.map((claimed) =>
          claimed.status === "message"
            ? { number: claimed.message.number, body: claimed.message.body }
            : undefined,
        ),
        Effect.mapError((error) => new BadRequestError({ message: error.message })),
      )
    : Effect.succeed(undefined);

/** Why a harness's program cannot be run on a worker of another machine: it is not there. A worker
 * that cannot say refuses the start as well, with its own reason. */
const missingOnWorker = (
  implementation: HarnessImplementation,
  worker: WorkerId,
): Effect.Effect<string | undefined, BadRequestError> => {
  const name = remoteWorkerFacts(worker)?.name ?? worker;
  return Effect.tryPromise({
    try: async () =>
      (await isOnWorker(worker, implementation.program)) ? undefined : programMissingOn(implementation, name),
    catch: (error) =>
      new BadRequestError({
        message: `could not ask the machine "${name}" for \`${implementation.program}\`: ${messageOf(error)}`,
      }),
  });
};

/** What a start needs, or why it is refused. Claims and opens nothing. */
const readyToStart = (
  change: Change,
  record: SubagentRecord,
): Effect.Effect<
  {
    readonly implementation: HarnessImplementation;
    readonly harness: Effect.Success<ReturnType<typeof subagentHarnessProfileLaunch>>;
    readonly placement: PlacementDto;
  },
  BadRequestError
> =>
  Effect.gen(function* () {
    const changeDirPath = changeDir(change);
    // The subagent's own generated environment (its harness profile plus the profile's overlay);
    // a warning is printed before pi starts, so the pane does not look broken without a reason.
    // Resolved before the message to start on is claimed: a refusal here claims nothing.
    // A record that names a harness this Corvi does not have cannot start: refused, naming it.
    const implementation = yield* requireImplementation(record.harness);
    yield* refuseDisabled(record.harness, currentAvailabilityInputs(workspaceOf(change)));
    const harness = yield* subagentHarnessProfileLaunch(change, record);
    // A harness that cannot relay its turns would look `working` for ever: refused before a
    // message is claimed or a window opens, with the reason and the fix.
    const problem = yield* harnessStartProblem(implementation, runtimeAgentExtensions()?.dirs);
    if (problem !== undefined) return yield* new BadRequestError({ message: problem });
    // A program the pane cannot find would end the window at once: refused here, naming it.
    const paneEnvironment = subagentWindowEnv(changeOwner(change.id), {
      changeDir: changeDirPath,
      subagentId: record.id,
      env: harness.env,
    });
    // Placed before a message is claimed: a subagent that cannot run where it was asked claims
    // nothing. In a container the program is the image's to have, so only the host's PATH is asked.
    const placement = yield* Effect.tryPromise({
      try: () => placementFor(changeOwner(change.id), record.runner),
      catch: (error) =>
        new BadRequestError({ message: error instanceof Error ? error.message : String(error) }),
    });
    // Nor is this machine's PATH another machine's: the worker there is asked.
    const missing =
      placement.backend !== "host"
        ? undefined
        : placement.worker === LOCAL_WORKER
          ? harnessProgramProblem(implementation, paneEnvironment.PATH)
          : yield* missingOnWorker(implementation, placement.worker);
    if (missing !== undefined) return yield* new BadRequestError({ message: missing });
    return { implementation, harness, placement };
  });

const openWindow = (change: Change, record: SubagentRecord): Effect.Effect<string, BadRequestError> =>
  Effect.gen(function* () {
    const changeDirPath = changeDir(change);
    const { implementation, harness, placement } = yield* readyToStart(change, record);
    const prompt = yield* launchPrompt(changeDirPath, record);
    const { cwd, command } = subagentLaunch(changeDirPath, record, prompt?.body);
    yield* trustLaunch(implementation, change, cwd, harness.env);
    const window = yield* newSubagentWindow(changeOwner(change.id), {
      changeDir: changeDirPath,
      cwd,
      subagentId: record.id,
      label: record.label,
      command: withWarningsLine(command, harness.warningsLine),
      env: harness.env,
      harness: harness.key,
      on: implementation.id,
      placement,
    }).pipe(
      Effect.mapError((failure) => new BadRequestError({ message: failure.message })),
      // No window, no turn: hand the claimed message back, so the next start begins on it.
      Effect.tapError(() =>
        prompt === undefined
          ? Effect.void
          : releaseClaim(changeDirPath, record.id, prompt.number, now()).pipe(
              Effect.asVoid,
              Effect.catch((error) =>
                Effect.sync(() => console.error(`could not release subagent ${record.id}'s claim:`, error)),
              ),
            ),
      ),
    );
    return window;
  });

/** The launcher a real subagent gets: its own host session, running the program in the harness
 * profile pinned to the subagent. Reopening the same id runs the same argv in the same directory,
 * which is what resumes the program's own session. */
const startWindow: SubagentLauncher = Object.assign(openWindow, { check: readyToStart });

/** Launch a subagent's window when it may start now, and have it wait for a slot of its pool when not
 * and `queue` says it may. Answers its window, or where it waits. */
const launchOrQueue = (
  change: Change,
  record: SubagentRecord,
  launcher: SubagentLauncher,
  queue: boolean,
): Effect.Effect<{ readonly window: string } | { readonly queued: QueuedInDto }, BadRequestError> => {
  const launch = (
    on: RunnerTargetDto | undefined,
  ): Effect.Effect<{ readonly window: string } | { readonly queued: QueuedInDto }, BadRequestError> =>
    Effect.gen(function* () {
      const window = yield* launcher(change, on === undefined ? record : { ...record, runner: on });
      yield* opened(change, record.id, window);
      return { window };
    });
  if (!queue) return launch(undefined);
  return admit(change, { runner: record.runner, agentOn: record.harness }, launch, (queued, on) =>
    Effect.gen(function* () {
      // Nothing can be asked of a machine that is away: it is looked at when it is back.
      if (on !== undefined) yield* launcher.check?.(change, { ...record, runner: on }) ?? Effect.void;
      yield* mutateRecord(changeDir(change), record.id, (current) => ({
        write: true,
        record: {
          ...current,
          // Asked again while it waits, it keeps its place.
          queuedAt: current.queuedAt ?? now(),
          log: [...current.log, { kind: "queued", at: now(), note: `waits for a slot of "${queued.pool}"` }],
        },
        result: undefined,
      })).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));
      return { queued };
    }),
  );
};

export const opened = (change: Change, id: string, window: string): Effect.Effect<void, BadRequestError> =>
  mutateRecord(changeDir(change), id, (record) => ({
    write: true,
    record: {
      ...record,
      window,
      queuedAt: undefined,
      // A claim made for this launch now has its window.
      ...(record.inFlight !== undefined && record.inFlightWindow === LAUNCHING
        ? { inFlightWindow: window }
        : {}),
      log: [...record.log, { kind: "opened", at: now() }],
    },
    result: undefined,
  })).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));

/** Create a subagent from a profile, open its window, and append the rendered profile body as
 * the first inbound message. Create, open and the first message are bound on purpose. The render
 * always yields a message (a task, the await instruction, or the body plus one), so create always
 * sends a first message. With `queue`, one whose pool is full is made all the same and waits for its
 * window. A failed launcher rolls the whole instance back, and a retried create
 * with the same idempotency key returns the instance it already made. */
export const createSubagent = (
  change: Change,
  input: SubagentCreateRequestDto,
  launcher: SubagentLauncher = startWindow,
  key?: string,
): Effect.Effect<SubagentInstanceDto, BadRequestError | ConflictError | NotFoundError, SubagentPresence> =>
  Effect.gen(function* () {
    if (change.completedAt) {
      return yield* new BadRequestError({ message: "this change is finished: no new subagents" });
    }
    if (key !== undefined) {
      const existing = yield* findCreatedByKey(changeDir(change), key).pipe(
        Effect.mapError((error) => new BadRequestError({ message: error.message })),
      );
      if (existing) return yield* refreshSubagent(change, existing.id);
    }
    const named = yield* profileNamed(change, input.profile);
    if ("problem" in named) return yield* new BadRequestError({ message: named.problem });
    const profile = named.profile;
    if (!profile.profile.enabled) {
      return yield* new BadRequestError({ message: `"${profile.profile.label}" is turned off` });
    }
    if (!profileOfferedIn(change, profile)) {
      return yield* new BadRequestError({
        message: `"${profile.profile.label}" is not offered in ${change.state ?? "Implementation"}`,
      });
    }
    const discovery = yield* harnessProfileDiscoveryFor(change);
    const decision = resolveSubagentHarnessProfile({
      change,
      discovery,
      profile: profile.profile,
      profileFile: profile,
      overlay: harnessProfileFieldsOf(profile.profile),
    });
    if (Result.isFailure(decision)) {
      return yield* new BadRequestError({ message: describeHarnessProfileError(decision.failure) });
    }
    const resolvedHarnessProfile = decision.success.resolved;
    const harness = resolvedHarnessProfile.harness;
    // A harness that takes its effort only from the command line has its harness profile's effort
    // pinned like the model; others get it through their environment.
    const effort =
      profile.profile.effort ??
      (implementationOf(harness).subagent.pinsEffort ? resolvedHarnessProfile.fields.effort : undefined);
    const from = input.from ?? "orchestrator";
    const runner = mergeTargets(
      {
        ...(profile.profile.pool === undefined ? {} : { pool: profile.profile.pool }),
        ...(profile.profile.backend === undefined ? {} : { backend: profile.profile.backend }),
        // The profile file's `container:` as that file sees it, stored as the profile's key.
        ...(profile.profile.container === undefined
          ? {}
          : {
              container: yield* containerAsSeenBy(change, profile.profile.container, profile, input.runner),
            }),
      },
      input.runner,
    );
    const dir = changeDir(change);
    return yield* withCreateLock(
      dir,
      Effect.gen(function* () {
        const id = yield* uniqueId(change, profile.profile.label);
        const record: SubagentRecord = {
          id,
          changeId: change.id,
          profile: profile.key,
          label: profile.profile.label,
          // Pin only what was chosen: a profile's own base or the change's selector. A default
          // resolved from the settings chain is not pinned, so a later settings change reaches
          // this subagent on its next start.
          ...(decision.success.source === "default"
            ? {}
            : {
                harnessProfileKey: resolvedHarnessProfile.key,
                harnessProfileFrom: decision.success.source,
              }),
          harness,
          // The model the harness profile resolves to is pinned too: opencode takes only a model
          // from its profile, and a later edit must not silently change an existing subagent.
          ...((profile.profile.model ?? resolvedHarnessProfile.fields.model) === undefined
            ? {}
            : { model: profile.profile.model ?? resolvedHarnessProfile.fields.model }),
          ...(effort === undefined ? {} : { effort }),
          // The profile's own word about where it runs, and the creator's over it.
          ...(Object.keys(runner).length === 0 ? {} : { runner }),
          createdBy: from,
          createdAt: now(),
          ...(key === undefined ? {} : { createdKey: key }),
          log: [{ kind: "created", at: now() }],
        };
        yield* createInstance(dir, record).pipe(
          Effect.mapError(() => new ConflictError({ message: `subagent "${id}" already exists` })),
        );
        yield* appendMessageAndPatch(
          dir,
          id,
          {
            role: from,
            body: renderSubagentBody(profile.profile.body, factsFor(change), input.prompt),
            at: now(),
          },
          (current) => current,
        ).pipe(Effect.mapError((error) => new BadRequestError({ message: error.message })));
        // The launcher can still fail after the files exist: roll back so a failed create leaves
        // nothing behind, and a retry starts clean. A cleanup failure is logged, not surfaced:
        // the launcher's refusal is what the caller must see, not the rollback's.
        const start = yield* launchOrQueue(change, record, launcher, input.queue === true).pipe(
          Effect.catch((failure) =>
            Effect.andThen(
              removeInstance(dir, id).pipe(
                Effect.catch((cleanup) =>
                  Effect.sync(() => console.error(`could not roll back subagent ${id}:`, cleanup)),
                ),
              ),
              Effect.fail(failure),
            ),
          ),
        );
        recordEvent({
          kind: "subagent.created",
          change: change.id,
          title: `Subagent ${id} was created`,
          ...("window" in start
            ? { window: start.window }
            : { detail: `It waits for a slot of the pool "${start.queued.pool}".` }),
        });
        const view = yield* refreshSubagent(change, id);
        return "queued" in start ? { ...view, queued: start.queued } : view;
      }),
    );
  });

/** Open a subagent's window, or bring the one it has to the front. Presence is read strictly: over a
 * host that cannot be read, an open could start a second window for the same subagent, so it is
 * refused with the host's reason. With `queue`, one whose pool is full waits for its window. */
export const openSubagent = (
  change: Change,
  id: string,
  launcher: SubagentLauncher = startWindow,
  queue = false,
): Effect.Effect<SubagentInstanceDto, NotFoundError | BadRequestError, SubagentPresence> =>
  openLock(`${change.id}\u0000${id}`).withPermits(1)(
    Effect.gen(function* () {
      const record = yield* requireInstance(change, id);
      const presence = yield* SubagentPresence;
      const live = yield* presence
        .live(change.id)
        .pipe(Effect.mapError((failure) => new BadRequestError({ message: failure.message })));
      const existing = live.get(id);
      if (existing !== undefined) {
        // An explicit open is the user asking for this terminal: bring it to the front by its
        // stable window id, not a position another read computed. Creation (`createSubagent`)
        // runs in the background and leaves the current terminal selected. A selection failure is
        // reported: the caller asked for something that did not happen.
        yield* selectWindowById(changeOwner(change.id), existing.windowId).pipe(
          Effect.mapError((failure) => new BadRequestError({ message: failure.message })),
        );
        return yield* viewDto(change, record, { presence: "attached", live: existing });
      }
      const waits = queue ? yield* stillWaiting(change, record) : undefined;
      const start = waits ?? (yield* launchOrQueue(change, record, launcher, queue));
      if ("queued" in start) return { ...(yield* refreshSubagent(change, id)), queued: start.queued };
      const { window } = start;
      // The launcher returned the window's registration id; select exactly it.
      yield* selectWindowById(changeOwner(change.id), window).pipe(
        Effect.mapError((failure) => new BadRequestError({ message: failure.message })),
      );
      // The registry said the window exists when it opened it; this says the selection that just
      // followed, bringing it to the front. A selection is not a creation, so nothing else says it,
      // and a page that did not ask for this window would otherwise learn of it at the watcher's
      // next look.
      yield* Effect.sync(() => announce("windows"));
      return yield* refreshSubagent(change, id);
    }),
  );

/** Where a subagent that waits for a slot already stands, so that asking again keeps its place. */
const stillWaiting = (
  change: Change,
  record: SubagentRecord,
): Effect.Effect<{ readonly queued: QueuedInDto } | undefined> =>
  record.queuedAt === undefined
    ? Effect.succeed(undefined)
    : Effect.map(placesInQueue, (placeOf) => {
        const queued = placeOf({ kind: "subagent", change: change.id, id: record.id });
        return queued === undefined ? undefined : { queued };
      });

/** What a message to a subagent did about its window. */
export type Reopened = "opened" | "nothing" | { readonly queued: QueuedInDto };

/** Open a detached subagent's window in the background, for a message sent to it: after a reboot
 * or a terminal-host restart its session is gone, and nothing else would deliver the message. The
 * launch resumes the harness session and starts on the pending message as any open does. Unlike
 * `openSubagent` it leaves the current terminal selected, as a create does. Presence is read
 * strictly: a host that cannot be read says nothing, and opens nothing. With `queue`, one whose pool
 * is full waits for its window. A finished change opens none. */
export const reopenDetached = (
  change: Change,
  id: string,
  launcher: SubagentLauncher = startWindow,
  queue = false,
): Effect.Effect<Reopened, NotFoundError | BadRequestError | CommandFailure, SubagentPresence> =>
  change.completedAt
    ? Effect.succeed("nothing")
    : openLock(`${change.id}\u0000${id}`).withPermits(1)(
        Effect.gen(function* (): Effect.fn.Return<
          Reopened,
          NotFoundError | BadRequestError | CommandFailure,
          SubagentPresence
        > {
          const presence = yield* SubagentPresence;
          const live = yield* presence.live(change.id);
          if (live.has(id)) return "nothing";
          const record = yield* requireInstance(change, id);
          const waits = queue ? yield* stillWaiting(change, record) : undefined;
          const start = waits ?? (yield* launchOrQueue(change, record, launcher, queue));
          if ("queued" in start) return start;
          yield* Effect.sync(() => announce("windows"));
          return "opened";
        }),
      );

/** Open the window of a subagent whose turn in the queue has come, on the placement it was let in on.
 * One that is no longer waiting (opened, closed or dropped meanwhile) is left as it is. */
export const startQueuedSubagent = (
  change: Change,
  id: string,
  on: RunnerTargetDto,
  launcher: SubagentLauncher = startWindow,
): Effect.Effect<void, NotFoundError | BadRequestError | CommandFailure, SubagentPresence> =>
  openLock(`${change.id}\u0000${id}`).withPermits(1)(
    Effect.gen(function* () {
      const record = yield* requireInstance(change, id);
      if (record.queuedAt === undefined) return;
      const presence = yield* SubagentPresence;
      const live = (yield* presence.live(change.id)).get(id);
      if (live !== undefined) return yield* opened(change, id, live.windowId);
      const window = yield* launcher(change, { ...record, runner: on });
      yield* opened(change, id, window);
      yield* Effect.sync(() => announce("windows"));
    }),
  );

/** End a subagent's window, or its wait for one. One that is being opened is closed once it is open. */
export const closeSubagent = (
  change: Change,
  id: string,
): Effect.Effect<SubagentInstanceDto, NotFoundError, SubagentPresence> =>
  openLock(`${change.id}\u0000${id}`).withPermits(1)(
    Effect.gen(function* () {
      const record = yield* requireInstance(change, id);
      if (record.window !== undefined) {
        yield* killHostWindow(changeOwner(change.id), record.window).pipe(Effect.catch(() => Effect.void));
      }
      yield* mutateRecord(changeDir(change), id, (current) => ({
        write: true,
        record: {
          ...current,
          window: undefined,
          queuedAt: undefined,
          log: [...current.log, { kind: "closed", at: now() }],
        },
        result: undefined,
      })).pipe(Effect.catch(() => Effect.void));
      yield* notify(change.id, id, { kind: "lost", id });
      yield* Effect.sync(() => announce("windows"));
      return yield* refreshSubagent(change, id);
    }),
  );
