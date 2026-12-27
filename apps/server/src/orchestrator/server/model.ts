/**
 * The orchestrator's arithmetic: which entries are waiting, which changes it started, what state
 * each is in, and how many more may start. Pure — the reads that feed it are `./status.ts`'s.
 *
 * Nothing here is stored. An entry marked for pickup that is still open is in the queue; one that
 * became a change is that change's record of having been started by the orchestrator. A server
 * restart therefore loses the start grace and the cooldowns, each about a minute long, and the
 * agents' statuses, until each reports again: the restart grace covers that minute.
 *
 * An orchestrator is a project's: its queue is the entries about that project's repositories only, and its
 * changes are the project's. The caps are the workspace's, shared by all its orchestrators. The working
 * cap counts every change of the workspace whose agent works, not only the ones an orchestrator started: a
 * change you work on by hand takes a slot too. The open cap counts what the orchestrators started: a
 * change of yours that waits holds nothing.
 */
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type {
  OrchestratedChangeDto,
  OrchestratedState,
  OrchestratorOverviewDto,
  OrchestratorStatusDto,
  OtherWorkingChangeDto,
} from "@corvi/contracts/orchestrator";

import { comparablePath } from "../../workspace/server/index.ts";
import { inRestartGrace } from "../../terminals/server/restart-grace.ts";

/** How long a change just started counts as working before its agent has said anything. A
 * reporter speaks at its first turn, so without this two starts in a row would both find the
 * same slot free. */
export const START_GRACE_MS = 60_000;

const oldestFirst = (a: FeedbackEntryDto, b: FeedbackEntryDto): number =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** The entries waiting to be picked up: marked, still open, and not a change yet. Oldest first,
 * so an entry does not starve behind newer ones by default; the agent may still choose another. */
export const queueOf = (entries: readonly FeedbackEntryDto[]): readonly FeedbackEntryDto[] =>
  entries
    .filter(
      (entry) => entry.pickup !== undefined && entry.status === "open" && entry.convertedTo === undefined,
    )
    .sort(oldestFirst);

/** The project an orchestrator belongs to: what it may pick up. */
export type OrchestratedProject = { readonly id: string; readonly repositories: readonly string[] };

/** The entry's repositories the project does not have. */
const foreignRepositories = (project: OrchestratedProject, entry: FeedbackEntryDto): readonly string[] => {
  const own = new Set(project.repositories.map(comparablePath));
  return entry.metadata.repositories.map(({ path }) => path).filter((path) => !own.has(comparablePath(path)));
};

/** Whether the project's orchestrator picks the entry up: all its repositories are the project's. */
export const covers = (project: OrchestratedProject, entry: FeedbackEntryDto): boolean =>
  entry.metadata.repositories.length > 0 && foreignRepositories(project, entry).length === 0;

/** An entry an orchestrator turned into a change. */
export type StartedEntry = FeedbackEntryDto & { readonly convertedTo: string };

/** The entries the orchestrator turned into changes: marked, and converted. An entry converted by
 * hand before it was marked cannot be marked afterwards (the store refuses), so a marked and
 * converted entry is always one the orchestrator started. Oldest first. */
export const startedEntriesOf = (entries: readonly FeedbackEntryDto[]): readonly StartedEntry[] =>
  entries
    .filter((entry): entry is StartedEntry => entry.pickup !== undefined && entry.convertedTo !== undefined)
    .sort(oldestFirst);

/** What was read about one change of the workspace. */
export type ChangeObservation = {
  readonly changeId: string;
  /** The project it belongs to. */
  readonly project?: string;
  /** Whether the change is still open: not completed, not cancelled, not gone. */
  readonly open: boolean;
  readonly title: string;
  /** Whether any of its agents — a window's or a subagent — reports working. */
  readonly agentWorking: boolean;
  /** Whether one of its agent windows has said nothing since this server started (`silent` on a
   * presented window): it may be working, and the restart grace counts it so. */
  readonly agentSilent: boolean;
  /** Whether an agent of the change has been seen working since it was started (or a subagent
   * of it exists). Until then a report of waiting is not taken at its word: a harness reports
   * waiting as its session starts, before it reads the message it was started on (pi does), and
   * that would end the grace and free the slot of an agent about to work. */
  readonly agentSeenWorking: boolean;
  /** Whether the agent the orchestrator started in it waits for its worktrees to be set up: it takes
   * its slot from the start. */
  readonly agentHeld?: boolean;
  /** When the orchestrator started its agent, while this server remembers it. */
  readonly startedAt?: number;
  /** When one of its agents was last seen working, while this server remembers it: the start of
   * the cooldown once none is. */
  readonly lastWorkingAt?: number;
};

/** Where one started change stands: its state, and while it cools down, when that ends. */
export type ChangeStanding = {
  readonly state: OrchestratedState;
  /** When the slot frees, for a change that holds it only through the cooldown. */
  readonly coolingUntil?: number;
};

/** The state of one started change. A change that is gone or closed is done; an open one is
 * working while an agent says so, or while it was started too recently for one to have spoken.
 * The grace ends once an agent was seen working, not at its first report: a session that starts
 * reports waiting before its first turn. An agent that asks a question ten seconds in was working
 * first, so it waits once its cooldown ends.
 * A change whose agents were working and stopped keeps its slot for `cooldownMs` more, so an
 * answer typed straight away finds the slot still its own rather than taken by a new start.
 * Within `RESTART_GRACE_MS` of the server's start (`serverStartedAt`), a change with an agent
 * window not heard from yet is working: it may have been mid-turn when the server went down. */
export const standingOf = (
  observation: ChangeObservation,
  now: number,
  cooldownMs: number,
  serverStartedAt: number,
): ChangeStanding => {
  if (!observation.open) return { state: "done" };
  if (observation.agentWorking || observation.agentHeld === true) return { state: "working" };
  const coolingUntil =
    observation.lastWorkingAt === undefined ? undefined : observation.lastWorkingAt + cooldownMs;
  if (coolingUntil !== undefined && now < coolingUntil) return { state: "working", coolingUntil };
  if (observation.agentSilent && inRestartGrace(now, serverStartedAt)) return { state: "working" };
  if (observation.agentSeenWorking) return { state: "waiting" };
  const inGrace = observation.startedAt !== undefined && now - observation.startedAt < START_GRACE_MS;
  return { state: inGrace ? "working" : "waiting" };
};

/** FNV-1a over the text's UTF-16 units, from `seed`, as eight hex digits. */
const fnv1a = (text: string, seed: number): string => {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

/** A name for one exact status: equal statuses share it, and any difference an orchestrator
 * could act on changes it. It tells two reads apart and guards nothing, so a plain hash does: two
 * different statuses sharing a name would cost one wait its wake-up until the horizon, no more. */
const revisionOf = (status: Omit<OrchestratorStatusDto, "revision">): string => {
  const text = JSON.stringify([
    status.maxActive,
    status.maxOpen ?? null,
    status.cooldownSeconds,
    status.queue.map((entry) => [entry.id, entry.updatedAt]),
    // Not `coolingUntil`: a change entering or leaving its cooldown still holds its slot, so a
    // parked wait has nothing to act on until its state flips to waiting.
    status.changes.map((change) => [change.changeId, change.state]),
    status.others.map((change) => change.changeId),
    // Another project's change that opens or closes may free a slot under the open cap.
    status.open,
  ]);
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x9747b28c)}`;
};

/** What was read of a workspace: its settings, its entries, and its changes. */
export type WorkspaceReading = {
  readonly workspace: string;
  readonly maxActive: number;
  /** The cap on open changes, working or waiting; absent means none. */
  readonly maxOpen?: number;
  readonly cooldownSeconds: number;
  readonly entries: readonly FeedbackEntryDto[];
  /** One observation per started entry's change. A change with none is gone. */
  readonly observations: ReadonlyMap<string, ChangeObservation>;
  /** The workspace's open changes no orchestrator started, observed. */
  readonly others: readonly ChangeObservation[];
  readonly now: number;
  /** When this server started, for the restart grace. */
  readonly serverStartedAt: number;
};

type StartedChange = OrchestratedChangeDto & { readonly project?: string };

/** The workspace's changes that count, and the room the caps leave. Changes that are done are left out:
 * they hold no slot and there is nothing left to watch. The changes no orchestrator started count only
 * while working (cooldown and restart grace included; they have no start grace), and only toward the
 * working cap. A start needs a slot under both caps: fewer than `maxActive` working, and, when it is set,
 * fewer than `maxOpen` started ones open. */
const tally = (
  reading: WorkspaceReading,
): {
  readonly started: readonly StartedChange[];
  readonly yours: readonly OtherWorkingChangeDto[];
  readonly slots: Pick<OrchestratorStatusDto, "maxActive" | "active" | "maxOpen" | "open" | "freeSlots">;
} => {
  const { now, serverStartedAt, maxActive, maxOpen } = reading;
  const cooldownMs = reading.cooldownSeconds * 1000;
  const until = (coolingUntil: number | undefined): { readonly coolingUntil?: string } =>
    coolingUntil === undefined ? {} : { coolingUntil: new Date(coolingUntil).toISOString() };
  const started: StartedChange[] = [];
  for (const entry of startedEntriesOf(reading.entries)) {
    const observation = reading.observations.get(entry.convertedTo);
    if (observation === undefined) continue;
    const { state, coolingUntil } = standingOf(observation, now, cooldownMs, serverStartedAt);
    if (state === "done") continue;
    started.push({
      changeId: entry.convertedTo,
      entryId: entry.id,
      title: observation.title,
      state,
      ...until(coolingUntil),
      ...(observation.project === undefined ? {} : { project: observation.project }),
    });
  }
  const yours: OtherWorkingChangeDto[] = [];
  for (const { startedAt: _noStartGrace, ...observation } of reading.others) {
    // No start grace: no orchestrator started it here, whatever this server remembers.
    const { state, coolingUntil } = standingOf(observation, now, cooldownMs, serverStartedAt);
    if (state !== "working") continue;
    yours.push({ changeId: observation.changeId, title: observation.title, ...until(coolingUntil) });
  }
  const active = started.filter((change) => change.state === "working").length + yours.length;
  const open = started.length;
  const freeUnderActive = maxActive - active;
  const freeUnderOpen = maxOpen === undefined ? freeUnderActive : maxOpen - open;
  return {
    started,
    yours,
    slots: {
      maxActive,
      active,
      ...(maxOpen === undefined ? {} : { maxOpen }),
      open,
      freeSlots: Math.max(0, Math.min(freeUnderActive, freeUnderOpen)),
    },
  };
};

/** The status of one project's orchestrator from what was read. A started change belongs to the project it
 * is in now: one its user moved is the other project's, and counts the same. */
export const statusFrom = (
  reading: WorkspaceReading,
  project: OrchestratedProject,
): OrchestratorStatusDto => {
  const { started, yours, slots } = tally(reading);
  const changes: OrchestratedChangeDto[] = [];
  const elsewhere: OtherWorkingChangeDto[] = [];
  for (const { project: of, ...change } of started) {
    if (of === project.id) changes.push(change);
    else if (change.state === "working") {
      const { entryId: _entry, state: _working, ...other } = change;
      elsewhere.push(other);
    }
  }
  const status = {
    workspace: reading.workspace,
    project: project.id,
    ...slots,
    cooldownSeconds: reading.cooldownSeconds,
    queue: queueOf(reading.entries).filter((entry) => covers(project, entry)),
    changes,
    others: [...elsewhere, ...yours],
  };
  return { ...status, revision: revisionOf(status) };
};

/** The workspace's orchestrators beside each other, from what was read: the slots they share, what waits
 * for each project, and which entries no project covers. */
export const overviewFrom = (
  reading: WorkspaceReading,
  projects: readonly OrchestratedProject[],
): Omit<OrchestratorOverviewDto, "projects"> & {
  readonly projects: readonly { readonly project: string; readonly queued: number; readonly open: number }[];
} => {
  const { started, slots } = tally(reading);
  const queue = queueOf(reading.entries);
  return {
    workspace: reading.workspace,
    ...slots,
    projects: projects.map((project) => ({
      project: project.id,
      queued: queue.filter((entry) => covers(project, entry)).length,
      open: started.filter((change) => change.project === project.id).length,
    })),
    uncovered: queue
      .filter((entry) => !projects.some((project) => covers(project, entry)))
      .map((entry) => entry.id),
  };
};

/** Why an entry cannot be started now, or undefined when it can. The cap is the server's rule:
 * the orchestrator may hold a slot back, but never take one that is not there. */
export const startRefusal = (
  status: OrchestratorStatusDto,
  project: OrchestratedProject,
  entry: FeedbackEntryDto | undefined,
  entryId: string,
): string | undefined => {
  if (entry === undefined) return `no feedback entry ${entryId}`;
  if (entry.convertedTo !== undefined) {
    return `feedback ${entry.id} is already the change ${entry.convertedTo}`;
  }
  if (entry.pickup === undefined) return `feedback ${entry.id} is not marked for automated pickup`;
  if (entry.status !== "open") return `feedback ${entry.id} is ${entry.status}`;
  if (entry.metadata.repositories.length === 0) {
    return `feedback ${entry.id} names no repository: a change made from it would have nothing to work in`;
  }
  const foreign = foreignRepositories(project, entry);
  if (foreign.length > 0) {
    return `feedback ${entry.id} is also about ${foreign.join(", ")}, which the project ${project.id} does not have`;
  }
  if (status.freeSlots === 0) {
    if (status.active >= status.maxActive) {
      const cooling = [...status.changes, ...status.others].filter(
        (change) => change.coolingUntil !== undefined,
      ).length;
      const notes = [
        ...(status.others.length === 0 ? [] : [`${status.others.length} not started by this orchestrator`]),
        ...(cooling === 0 ? [] : [`${cooling} cooling down after their agent stopped`]),
      ];
      const note = notes.length === 0 ? "" : ` (${notes.join(", ")})`;
      return `no free slot: ${status.active} of ${status.maxActive} changes are working${note}`;
    }
    return `no free slot: ${status.open} of ${status.maxOpen ?? status.open} changes started by orchestrators are still open — one has to be completed or cancelled first`;
  }
  return undefined;
};
