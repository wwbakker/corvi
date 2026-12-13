/**
 * The orchestrator's arithmetic: which entries are waiting, which changes it started, what state
 * each is in, and how many more may start. Pure — the reads that feed it are `./status.ts`'s.
 *
 * Nothing here is stored. An entry marked for pickup that is still open is in the queue; one that
 * became a change is that change's record of having been started by the orchestrator. A server
 * restart therefore loses the start grace and the cooldowns, each about a minute long, and the
 * agents' statuses, until each reports again: the restart grace covers that minute.
 *
 * The working cap counts every change of the workspace whose agent works, not only the ones the
 * orchestrator started: a change you work on by hand takes a slot too. The open cap is the
 * orchestrator's own: a change of yours that waits holds nothing.
 */
import type { FeedbackEntryDto } from "@corvi/contracts/feedback";
import type {
  OrchestratedChangeDto,
  OrchestratedState,
  OrchestratorStatusDto,
  OtherWorkingChangeDto,
} from "@corvi/contracts/orchestrator";

/** How long a change just started counts as working before its agent has said anything. A
 * reporter speaks at its first turn, so without this two starts in a row would both find the
 * same slot free. */
export const START_GRACE_MS = 60_000;

/** How long after this server started an agent window it has not heard from counts as working.
 * Statuses live in server memory (`terminals/server/status.ts`), so a restart forgets them; a
 * working reporter heartbeats every 20 seconds and a `working` older than a minute is dropped as
 * stale, so a minute after the start every working agent has spoken, and one still silent is not
 * working. Without this a restart would free every slot at once. */
export const RESTART_GRACE_MS = 60_000;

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

/** An entry the orchestrator turned into a change. */
export type StartedEntry = FeedbackEntryDto & { readonly convertedTo: string };

/** The entries the orchestrator turned into changes: marked, and converted. An entry converted by
 * hand before it was marked cannot be marked afterwards (the store refuses), so a marked and
 * converted entry is always one the orchestrator started. Oldest first. */
export const startedEntriesOf = (entries: readonly FeedbackEntryDto[]): readonly StartedEntry[] =>
  entries
    .filter((entry): entry is StartedEntry => entry.pickup !== undefined && entry.convertedTo !== undefined)
    .sort(oldestFirst);

/** What was read about one change the orchestrator started. */
export type ChangeObservation = {
  readonly changeId: string;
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
  if (observation.agentWorking) return { state: "working" };
  const coolingUntil =
    observation.lastWorkingAt === undefined ? undefined : observation.lastWorkingAt + cooldownMs;
  if (coolingUntil !== undefined && now < coolingUntil) return { state: "working", coolingUntil };
  if (observation.agentSilent && now - serverStartedAt < RESTART_GRACE_MS) return { state: "working" };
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
  ]);
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x9747b28c)}`;
};

/** The orchestrator's status from what was read. Changes that are done are counted out and left
 * out: they hold no slot and there is nothing left to watch. The workspace's other changes count
 * only while working (cooldown and restart grace included; they have no start grace), and only
 * toward the working cap. A start needs a slot under both caps: fewer than `maxActive` working,
 * its own and the others, and — when it is set — fewer than `maxOpen` of its own open. */
export const statusFrom = (input: {
  readonly workspace: string;
  readonly maxActive: number;
  /** The cap on open changes, working or waiting; absent means none. */
  readonly maxOpen?: number;
  readonly cooldownSeconds: number;
  readonly entries: readonly FeedbackEntryDto[];
  /** One observation per started entry's change. A change with none is gone. */
  readonly observations: ReadonlyMap<string, ChangeObservation>;
  /** The workspace's open changes the orchestrator did not start, observed. */
  readonly others: readonly ChangeObservation[];
  readonly now: number;
  /** When this server started, for the restart grace. */
  readonly serverStartedAt: number;
}): OrchestratorStatusDto => {
  const cooldownMs = input.cooldownSeconds * 1000;
  const changes: OrchestratedChangeDto[] = [];
  for (const entry of startedEntriesOf(input.entries)) {
    const observation = input.observations.get(entry.convertedTo);
    if (observation === undefined) continue;
    const { state, coolingUntil } = standingOf(observation, input.now, cooldownMs, input.serverStartedAt);
    if (state === "done") continue;
    changes.push({
      changeId: entry.convertedTo,
      entryId: entry.id,
      title: observation.title,
      state,
      ...(coolingUntil === undefined ? {} : { coolingUntil: new Date(coolingUntil).toISOString() }),
    });
  }
  const others: OtherWorkingChangeDto[] = [];
  for (const { startedAt: _noStartGrace, ...observation } of input.others) {
    // No start grace: the orchestrator did not start it here, whatever this server remembers.
    const { state, coolingUntil } = standingOf(observation, input.now, cooldownMs, input.serverStartedAt);
    if (state !== "working") continue;
    others.push({
      changeId: observation.changeId,
      title: observation.title,
      ...(coolingUntil === undefined ? {} : { coolingUntil: new Date(coolingUntil).toISOString() }),
    });
  }
  const active = changes.filter((change) => change.state === "working").length + others.length;
  const open = changes.length;
  const freeUnderActive = input.maxActive - active;
  const freeUnderOpen = input.maxOpen === undefined ? freeUnderActive : input.maxOpen - open;
  const status = {
    workspace: input.workspace,
    maxActive: input.maxActive,
    active,
    ...(input.maxOpen === undefined ? {} : { maxOpen: input.maxOpen }),
    open,
    cooldownSeconds: input.cooldownSeconds,
    freeSlots: Math.max(0, Math.min(freeUnderActive, freeUnderOpen)),
    queue: queueOf(input.entries),
    changes,
    others,
  };
  return { ...status, revision: revisionOf(status) };
};

/** Why an entry cannot be started now, or undefined when it can. The cap is the server's rule:
 * the orchestrator may hold a slot back, but never take one that is not there. */
export const startRefusal = (
  status: OrchestratorStatusDto,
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
  if (status.freeSlots === 0) {
    if (status.active >= status.maxActive) {
      const cooling = [...status.changes, ...status.others].filter(
        (change) => change.coolingUntil !== undefined,
      ).length;
      const notes = [
        ...(status.others.length === 0 ? [] : [`${status.others.length} not started by the orchestrator`]),
        ...(cooling === 0 ? [] : [`${cooling} cooling down after their agent stopped`]),
      ];
      const note = notes.length === 0 ? "" : ` (${notes.join(", ")})`;
      return `no free slot: ${status.active} of ${status.maxActive} changes are working${note}`;
    }
    return `no free slot: ${status.open} of ${status.maxOpen ?? status.open} started changes are still open — one has to be completed or cancelled first`;
  }
  return undefined;
};
