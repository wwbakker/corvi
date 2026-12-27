/**
 * The agent status of a host session, as its reporter last set it.
 *
 * Keyed by `(sessionId, incarnation)`, so a reused session id never inherits its predecessor's
 * status. It lives in server memory rather than the registry file: status is a live fact about a
 * running process, not product state worth persisting across a restart — a restarted server
 * clears it, and the reporter's next transition sets it again. The presenter reads this store
 * first and falls back to the status the host itself parsed from OSC (`session.status`), so the
 * CLI/HTTP channel and the OSC fallback share one shape.
 *
 * The trust model is the reporter's: any process inside the pty can name its own session id. A
 * later slice's per-window token is the extension point, not this one.
 */
import { resumesById } from "../../harnesses/server/implementation.ts";
import type { SessionStatus, WaitingReason } from "@corvi/terminal-host/protocol";
import { envNumber } from "../../capabilities/effect/support.ts";
import { hostClient, hostRunning } from "@corvi/terminals/node/host-connection";
import { eventOwner, ownerKey, ownerOfKey, sessionOwnerKey, type TerminalOwner } from "./owner.ts";
import { inRestartGrace } from "./restart-grace.ts";
import { saveAgentSession, withRegistryLock } from "./registry.ts";
import { recordEvent } from "../../event-log/server/record.ts";
import { isReportNews, wantsYou, type WantsYou } from "./attention.ts";

export type AgentStatus = SessionStatus;

/** A status report is a live fact about a running process, keyed by `(sessionId, incarnation)`.
 * The value is the reported status, `null` for an explicit clear (a tombstone, so the presenter
 * does not fall back to the host's OSC-parsed status), or absent when nothing was reported and
 * the OSC value should be used. */
const statuses = new Map<string, AgentStatus | null>();

/** When each session's reporter last reported anything — a status or a clear — by the same key.
 * Only `applyStatus` writes it: a server's own mark (`markState`) is not a report, so a pane whose
 * only status is a mark has not been heard from. */
const reports = new Map<string, string>();

const key = (sessionId: string, incarnation: number): string => `${sessionId}#${incarnation}`;

/** When the session's reporter last reported anything, if it has since this server started. */
export const reportedAtOf = (sessionId: string, incarnation: number): string | undefined =>
  reports.get(key(sessionId, incarnation));

/** A validated status body, as the endpoint accepts it. */
export type StatusInput = {
  readonly sessionId: string;
  readonly incarnation: number;
  readonly status: "working" | "waiting" | "clear";
  /** Why it waits; stored only with `waiting`. */
  readonly reason?: WaitingReason;
  readonly name?: string;
  readonly sessionName?: string;
  /** The harness's own id of the session it has open; `name` is the harness. */
  readonly agentSession?: string;
  readonly message?: string;
  readonly blocked?: boolean;
};

const NAME_CAP = 120;
const MESSAGE_CAP = 400;

const capped = (value: string | undefined, max: number): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value.slice(0, max);

export const setStatus = (sessionId: string, incarnation: number, status: AgentStatus): void => {
  statuses.set(key(sessionId, incarnation), status);
};

/** Mark a live session's state from the server's own knowledge, keeping what its reporter said
 * about the rest (its name, its session's name, its last message). For a subagent whose turns the
 * server delivers (agy): the server starts each turn and sees it settle before the reporter's next
 * tick can say so, and a decision made in that gap must not read the old state. The reporter's
 * next report replaces the mark as usual. A session that is gone is left alone. It never writes
 * `reports`: a mark is not a report, and counting it as one would call a pane with no reporter
 * quiet instead of silent (`liveStatusOf`). */
export const markState = async (sessionId: string, state: "working" | "waiting"): Promise<void> => {
  if (!hostRunning()) return;
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId && entry.alive);
  if (session === undefined) return;
  // The mark is the server's own: what it saw is a turn starting or settling, never a prompt, and
  // it says nothing about why — so neither a prompt nor a reason the reporter gave for an earlier
  // wait carries over to it.
  const { blocked: _blocked, reason: _reason, ...previous } = statusOf(sessionId, session.incarnation) ?? {};
  setStatus(sessionId, session.incarnation, { ...previous, state, at: new Date().toISOString() });
};

/** Whether a session is at its prompt with nothing else on screen, so a line typed into it starts
 * a turn: alive in this incarnation, reported waiting, and not waiting on a prompt of its own (a
 * permission prompt would take the typed return as its answer). A session that never reported,
 * or whose host cannot be asked, is not known to be idle. */
export const idleAtPrompt = async (sessionId: string, incarnation: number): Promise<boolean> => {
  if (!hostRunning()) return false;
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId);
  if (session === undefined || !session.alive || session.incarnation !== incarnation) return false;
  const status = presentStatus(statusOf(sessionId, incarnation), session.status);
  return status?.state === "waiting" && status.blocked !== true;
};

/** Where the agent in one pane stands. `unheard`: it is there and has not said, or no longer says.
 * `input`: it waits for an answer, which a text typed into it would be taken for. */
export type AgentPaneState = "gone" | "working" | "input" | "done" | "unheard";

/** Where the agent in this pane stands: the pane's own, whichever pane of its window has the focus. */
export const agentPaneState = async (sessionId: string): Promise<AgentPaneState> => {
  if (!hostRunning()) return "gone";
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId);
  if (session === undefined || !session.alive) return "gone";
  const stored = statusOf(session.id, session.incarnation);
  if (stored === undefined && session.status === undefined)
    return inRestartGrace(Date.now()) ? "working" : "unheard";
  const status = presentStatus(stored, session.status);
  if (status === undefined) return "unheard";
  if (status.state === "working") return "working";
  return status.reason === "input" || status.blocked === true ? "input" : "done";
};

/** One live pane of an owner, with what its window recorded when it opened. */
export type LivePane = {
  readonly sessionId: string;
  readonly window: string;
  readonly metadata: Readonly<Record<string, string>>;
};

/** The owner's live panes, as the host lists them; none when the host is not running (it is not
 * started just to be asked). */
export const livePanes = async (owner: TerminalOwner): Promise<readonly LivePane[]> => {
  if (!hostRunning()) return [];
  const key = ownerKey(owner);
  return (await (await hostClient()).list())
    .filter((session) => session.alive && sessionOwnerKey(session) === key)
    .map((session) => ({
      sessionId: session.id,
      window: session.metadata?.window ?? session.id,
      metadata: session.metadata ?? {},
    }));
};

/** The agent a live session was opened for (`claude`, `pi`, …), as its window recorded it. */
export const agentOfSession = async (sessionId: string): Promise<string | undefined> => {
  if (!hostRunning()) return undefined;
  const session = (await (await hostClient()).list()).find((entry) => entry.id === sessionId && entry.alive);
  return session?.metadata?.agent;
};

/** A reporter's `waiting` for a session, with what the session belongs to. `owner` is absent only
 * for a session opened without one. */
export type WaitingReport = {
  readonly sessionId: string;
  readonly owner?: TerminalOwner;
  readonly subagentId?: string;
  /** It ends a turn: not a question, nor an agent that has only started. */
  readonly turnEnded: boolean;
};

const waitingListeners = new Set<(report: WaitingReport) => void>();

/** Be told whenever a reporter says a session is waiting: the moment work deferred while it was
 * working can go ahead (a subagent's next typed message). Answers the unsubscribe. */
export const onWaiting = (listener: (report: WaitingReport) => void): (() => void) => {
  waitingListeners.add(listener);
  return () => {
    waitingListeners.delete(listener);
  };
};

/** Clear the status. Stored as a tombstone rather than deleted: the presenter must not fall back
 * to an older OSC status for a session the CLI explicitly cleared. */
export const clearStatus = (sessionId: string, incarnation: number): void => {
  statuses.set(key(sessionId, incarnation), null);
};

/** The reported status, or `null` for an explicit clear, or `undefined` when nothing was
 * reported. */
export const statusOf = (sessionId: string, incarnation: number): AgentStatus | null | undefined =>
  statuses.get(key(sessionId, incarnation));

/** A `working` status older than this is stale: its reporter died mid-turn (the extension
 * heartbeats while working), so it must present as no status rather than pin the window on
 * "working" forever. `waiting` has no heartbeat and is left alone. A test can shorten it with
 * `CORVI_STATUS_TTL_MS`. */
const STATUS_TTL_MS = 60_000;
const statusTtlMs = (): number => envNumber("CORVI_STATUS_TTL_MS", STATUS_TTL_MS, 0);

/** Whether a status is a stale `working` (its reporter stopped heartbeating). Pure over `now`, so
 * the rule is a unit test's own. */
export const isStale = (status: AgentStatus | null | undefined, now: number = Date.now()): boolean => {
  if (status === null || status === undefined || status.state !== "working") return false;
  const at = Date.parse(status.at);
  return Number.isFinite(at) && now - at > statusTtlMs();
};

/** The status to present: the store's value, or the host's OSC-parsed fallback when nothing was
 * reported (`stored === undefined`), with an explicit clear (`stored === null`) suppressing the
 * fallback. A stale `working` presents as no status. One helper, so the CLI store and the OSC
 * fallback share the TTL rule. */
export const presentStatus = (
  stored: AgentStatus | null | undefined,
  fallback: AgentStatus | undefined,
): AgentStatus | undefined => {
  const status = stored === undefined ? fallback : (stored ?? undefined);
  return isStale(status) ? undefined : status;
};

/** What a live pane's status says, as the views read it: the presented status (`presentStatus`)
 * and when the pane was last heard from at all (`agentReportedAt`) — its reporter's last report,
 * kept when that report's `working` has gone stale, or else the time of the status the host parsed
 * from the agent's own output. A server's mark (`markState`) shows as the status but is no report,
 * so a pane with nothing else has no `agentReportedAt`. Pure, so the rule is a unit test's own. */
export const liveStatusOf = (
  stored: AgentStatus | null | undefined,
  fallback: AgentStatus | undefined,
  reportedAt: string | undefined,
  now: number = Date.now(),
): {
  readonly agentStatus?: "working" | "waiting";
  readonly agentStatusAt?: string;
  readonly agentMessage?: string;
  readonly agentBlocked?: boolean;
  readonly agentReportedAt?: string;
} => {
  // `presentStatus`'s rule, judged at `now`.
  const status = stored === undefined ? fallback : (stored ?? undefined);
  const shown = status !== undefined && !isStale(status, now) ? status : undefined;
  const heard = reportedAt ?? (stored === undefined ? fallback?.at : undefined);
  return {
    ...(heard === undefined ? {} : { agentReportedAt: heard }),
    ...(shown === undefined
      ? {}
      : {
          agentStatus: shown.state,
          agentStatusAt: shown.at,
          ...(shown.message === undefined ? {} : { agentMessage: shown.message }),
          ...(shown.state === "waiting" && shown.blocked === true ? { agentBlocked: true } : {}),
        }),
  };
};

/** Forget statuses whose session incarnation is gone. */
export const pruneStatuses = (live: ReadonlySet<string>): void => {
  for (const existing of statuses.keys()) if (!live.has(existing)) statuses.delete(existing);
  for (const existing of reports.keys()) if (!live.has(existing)) reports.delete(existing);
};

/** Keep the agent session a report names with the pane's window, and forget it on a clear. A report
 * that names none changes nothing: opencode knows its session only from the first prompt on, and an
 * older reporter never says. A registry that cannot be written is logged: the status itself landed. */
const noteAgentSession = async (
  session: { readonly id: string; readonly metadata?: Readonly<Record<string, string>> },
  input: StatusInput,
): Promise<void> => {
  const owner = sessionOwnerKey(session);
  if (owner === undefined) return;
  const { name: harness, agentSession: sessionId, incarnation } = input;
  const open =
    input.status !== "clear" && sessionId && resumesById(harness)
      ? { incarnation, harness, sessionId }
      : undefined;
  if (open === undefined && input.status !== "clear") return;
  await withRegistryLock(async () => saveAgentSession(owner, session.id, open)).catch((error: unknown) =>
    console.error(`could not record the agent session of ${session.id}:`, error),
  );
};

const wants = (status: Pick<StatusInput, "reason"> & { readonly state: string }): WantsYou =>
  wantsYou({
    attention: status.state === "waiting",
    ...(status.reason === undefined ? {} : { attentionReason: status.reason }),
  });

/** Whether a report ends a turn. Not the rule for what is news (`isReportNews`): a question that was answered
 * out of sight goes straight to done, which nobody has to be told. One that waits and does not say why ended
 * its turn only if it was working: it can also have just started. */
const endsTurn = (previous: AgentStatus | null | undefined, input: StatusInput): boolean => {
  const was = previous ? wants(previous) : undefined;
  const now = wants({ ...input, state: input.status });
  return now === "done" ? was !== "done" : now === "waiting" && was === "no";
};

/** Log what a report changes: an agent that starts working, is done, or needs input. The report that
 * says the same again (a working agent sends one every few seconds) changes nothing. A subagent's
 * turns are logged as its replies. */
const recordTransition = (
  session: { readonly id: string; readonly metadata?: Readonly<Record<string, string>> },
  previous: AgentStatus | null | undefined,
  input: StatusInput,
): void => {
  const owner = sessionOwnerKey(session);
  if (owner === undefined || session.metadata?.subagentId !== undefined) return;
  const was = previous ? wants(previous) : undefined;
  const now = wants({ ...input, state: input.status });
  if (input.status === "working" ? previous?.state === "working" : !isReportNews(was, now)) return;
  const of = ownerOfKey(owner);
  const sessionName = capped(input.sessionName, NAME_CAP);
  // The session's name tells one agent of a change from another, as its tab does.
  const who = sessionName === undefined ? (capped(input.name, NAME_CAP) ?? "The agent") : `"${sessionName}"`;
  const message = capped(input.message, MESSAGE_CAP);
  recordEvent({
    kind: input.status === "working" ? "agent.working" : now === "input" ? "agent.input" : "agent.done",
    ...eventOwner(of),
    window: session.metadata?.window ?? session.id,
    title: `${who} ${input.status === "working" ? "is working" : now === "input" ? "needs your input" : "is done"}`,
    // While it works, the message is still the previous turn's.
    ...(message === undefined || input.status === "working" ? {} : { detail: message }),
  });
};

/** Apply one endpoint report, validating it against the live sessions. Unknown or dead
 * incarnations are refused rather than stored for a window that cannot present them.
 *
 * A session with a kill pending is still alive until the host observes the pty's exit, so a
 * report for it is accepted; once `session.list` says `alive:false` it is refused. (The report's
 * session-list round trip is per report; folding it into the host's push channel is a Phase 6
 * item.) */
export const applyStatus = async (input: StatusInput): Promise<void> => {
  if (!hostRunning()) throw new Error("no terminal host is running");
  const client = await hostClient();
  const session = (await client.list()).find((entry) => entry.id === input.sessionId);
  if (session === undefined || session.incarnation !== input.incarnation) {
    throw new Error(`no such session incarnation: ${input.sessionId}#${input.incarnation}`);
  }
  if (input.status === "clear") {
    reports.set(key(input.sessionId, input.incarnation), new Date().toISOString());
    clearStatus(input.sessionId, input.incarnation);
    await noteAgentSession(session, input);
    return;
  }
  if (!session.alive) throw new Error(`the session has ended: ${input.sessionId}#${input.incarnation}`);
  const at = new Date().toISOString();
  reports.set(key(input.sessionId, input.incarnation), at);
  const previous = statusOf(input.sessionId, input.incarnation);
  recordTransition(session, previous, input);
  setStatus(input.sessionId, input.incarnation, {
    state: input.status,
    ...(input.status === "waiting" && input.reason !== undefined ? { reason: input.reason } : {}),
    ...(capped(input.name, NAME_CAP) ? { name: capped(input.name, NAME_CAP) } : {}),
    ...(capped(input.sessionName, NAME_CAP) ? { sessionName: capped(input.sessionName, NAME_CAP) } : {}),
    ...(capped(input.message, MESSAGE_CAP) ? { message: capped(input.message, MESSAGE_CAP) } : {}),
    ...(input.status === "waiting" && input.blocked === true ? { blocked: true } : {}),
    at,
  });
  await noteAgentSession(session, input);
  if (input.status === "waiting") {
    const key = sessionOwnerKey(session);
    const report: WaitingReport = {
      sessionId: input.sessionId,
      turnEnded: endsTurn(previous, input),
      ...(key === undefined ? {} : { owner: ownerOfKey(key) }),
      ...(session.metadata?.subagentId === undefined ? {} : { subagentId: session.metadata.subagentId }),
    };
    for (const listener of waitingListeners) {
      try {
        listener(report);
      } catch (error) {
        console.error("a waiting listener failed:", error);
      }
    }
  }
};
