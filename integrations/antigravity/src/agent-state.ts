/**
 * Agent state for the Antigravity CLI (`agy`): what each hook event means for Corvi's status facts
 * (working or waiting for you, the session's name, and the first sentence of the last answer),
 * when the session's reporter publishes, and what a subagent's settled turn relays.
 *
 * agy has no in-process extension API, only hooks: short-lived commands run per event, which get
 * the event as JSON on stdin and answer JSON on stdout. A hook therefore does not publish. It
 * writes the state the event implies to a small file (under a lock, so two hooks at once cannot
 * lose a state), and one long-lived reporter per agy process (`./node/reporter.ts`) publishes every
 * change in order, plus a heartbeat while working.
 *
 * The events, as agy 1.5 sends them:
 *
 * - `PreInvocation` runs before every model call: a turn is going on. It also runs when the session
 *   wakes on its own (a background task finished), so no transcript has to be watched for that.
 * - `Stop` runs when the execution loop ends. `fullyIdle` is false while background work the turn
 *   started is still running: that work wakes the session again, so it still reads working.
 *   `terminationReason` says why the loop ended (`ERROR` with the text in `error`, `USER_CANCELED`
 *   for an Esc), as the hook documentation built into agy 1.5.25 states.
 * - `SessionStart` runs when a new conversation starts (not when one is resumed with `-r`).
 *
 * `PreToolUse` is deliberately not used: agy requires its answer to carry a `decision`, and an
 * empty answer denies the tool.
 *
 * Everything here is pure, so the meaning of an event is testable without agy.
 */

/** The hook events the plugin subscribes to (`plugin/hooks.json`). */
export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const isHookEvent = (value: string | undefined): value is HookEvent =>
  (HOOK_EVENTS as readonly string[]).includes(value ?? "");

/** What the session reports: a status fact, or `clear` once the agy process has ended. */
export type ReportedStatus = "working" | "waiting" | "clear";

/** Why a waiting session waits: its turn is done, or it needs the user's input. */
export type WaitingReason = "done" | "input";

/** What an event changes, before it is numbered. */
export type StateChange = {
  readonly status: ReportedStatus;
  /** Why it waits; only with `waiting`, and only when the event says. */
  readonly reason?: WaitingReason;
  readonly message?: string;
  /** The session's title, when the hook could read one. */
  readonly sessionName?: string;
};

/** One state the hooks wrote. `seq` orders writes: the reporter publishes a state once, when its
 * `seq` is new. */
export type ReportedState = StateChange & { readonly seq: number };

/** The first sentence of a text, as one line: the notification says the session's name and then
 * this, so it has to be short and finite. A text that never ends a sentence is cut and marked.
 * The same lines as the pi, opencode and claude reporters' (`tests/integration/app/reporterProtocol.test.ts` pins them equal): each
 * is loaded by its agent outside Corvi's module graph, so they share nothing but the protocol. */
export const firstSentence = (text: string, cap = 180): string => {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const end = collapsed.search(/[.!?](?:\s|$)/);
  const sentence = end === -1 ? collapsed : collapsed.slice(0, end + 1);
  return sentence.length > cap ? `${sentence.slice(0, cap - 1).trimEnd()}…` : sentence;
};

const field = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null ? (input as Record<string, unknown>)[key] : undefined;

const stringField = (input: unknown, key: string): string | undefined => {
  const value = field(input, key);
  return typeof value === "string" ? value : undefined;
};

/** The transcript a hook input names (`transcriptPath`), when it names one. */
export const transcriptPathOf = (input: unknown): string | undefined => {
  const path = stringField(input, "transcriptPath");
  return path === undefined || path === "" ? undefined : path;
};

/** The agy conversation a hook input belongs to (`conversationId`). */
export const conversationIdOf = (input: unknown): string | undefined => {
  const id = stringField(input, "conversationId");
  return id === undefined || id === "" ? undefined : id;
};

/** Whether a hook input is the session's own conversation, not one of agy's internal subagents
 * (a research or `invoke_subagent` child): those run their own hooks, with their own
 * `conversationId` and the session's as `rootConversationId`. A child's `Stop` is idle while the
 * session's turn goes on, so it says nothing about the session. An input without the field (an
 * older agy) is the session's. */
export const isSessionConversation = (input: unknown): boolean => {
  const root = stringField(input, "rootConversationId");
  return root === undefined || root === "" || root === conversationIdOf(input);
};

/** Whether a `Stop` left nothing running: agy's `fullyIdle`. An input without the field (an older
 * agy) counts as idle, the state every stop read as before the field existed. */
export const stoppedIdle = (input: unknown): boolean => field(input, "fullyIdle") !== false;

/** How a run ended when it did not end by itself: on an error (with agy's text for it, when it
 * gave one), or cancelled by the user. */
export type StopEnd = { readonly kind: "error"; readonly detail?: string } | { readonly kind: "cancelled" };

/** How a `Stop` says its run ended, when not by itself: `terminationReason` `ERROR` or a non-empty
 * `error` (a model call that failed, a quota that ran out), or `USER_CANCELED`. Undefined for a
 * run that ended normally, and for an input without the fields (an older agy). */
export const stopEndOf = (input: unknown): StopEnd | undefined => {
  const reason = stringField(input, "terminationReason");
  const error = stringField(input, "error")?.trim() ?? "";
  if (reason === "ERROR" || error !== "")
    return error === "" ? { kind: "error" } : { kind: "error", detail: error };
  return reason === "USER_CANCELED" ? { kind: "cancelled" } : undefined;
};

/** What a run that ended on an error says in place of an answer's first sentence. */
const errorMessage = (end: StopEnd & { readonly kind: "error" }): string =>
  firstSentence(
    end.detail === undefined ? "The run ended on an error." : `The run ended on an error: ${end.detail}`,
  );

/** What an event changes, or undefined when it changes nothing. */
export const stateAfter = (event: HookEvent, input: unknown): StateChange | undefined => {
  switch (event) {
    case "SessionStart":
    case "PreInvocation":
      return { status: "working" };
    case "Stop": {
      if (!stoppedIdle(input))
        return { status: "working", message: "Waiting for background work to finish." };
      const end = stopEndOf(input);
      // A run that failed needs the user (a quota, a model that is gone); one the user cancelled
      // says nothing about why it waits; any other stop is a finished turn.
      if (end?.kind === "error") return { status: "waiting", reason: "input", message: errorMessage(end) };
      return end?.kind === "cancelled" ? { status: "waiting" } : { status: "waiting", reason: "done" };
    }
  }
};

/** Number a change after the last state, keeping the session's name unless the change brings one
 * or the session itself is new (`SessionStart` starts from nothing). */
export const numbered = (
  change: StateChange,
  previous: ReportedState | undefined,
  options: { readonly keepName: boolean },
): ReportedState => {
  const sessionName = change.sessionName ?? (options.keepName ? previous?.sessionName : undefined);
  return {
    seq: (previous?.seq ?? 0) + 1,
    status: change.status,
    ...(change.status === "waiting" && change.reason !== undefined ? { reason: change.reason } : {}),
    ...(change.message === undefined ? {} : { message: change.message }),
    ...(sessionName === undefined ? {} : { sessionName }),
  };
};

/** One transcript step, as agy writes them to `transcript_full.jsonl`: `type` is `USER_INPUT` for
 * a user turn and `PLANNER_RESPONSE` for the model's answer (its `content`). Loosely typed on
 * purpose: a change in the transcript's shape should leave the message empty, not fail the hook. */
type Step = { readonly type?: unknown; readonly content?: unknown; readonly step_index?: unknown };

const steps = (jsonl: string): readonly Step[] =>
  jsonl.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const entry: unknown = JSON.parse(line);
      return typeof entry === "object" && entry !== null ? [entry as Step] : [];
    } catch {
      return [];
    }
  });

/** The text of the last answer in a transcript's latest turn: the last `PLANNER_RESPONSE` with
 * content after the last `USER_INPUT`. A response that only called tools has none, and a turn that
 * ended without text (an Esc, an error) has none either: an earlier turn's answer is not its answer. */
export const lastAnswerText = (jsonl: string): string => {
  const all = steps(jsonl);
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const step = all[index];
    if (step?.type === "USER_INPUT") break;
    if (step?.type === "PLANNER_RESPONSE" && typeof step.content === "string" && step.content.trim() !== "") {
      return step.content;
    }
  }
  return "";
};

/** The index of the transcript's last step, which identifies the turn a `Stop` settles. */
export const lastStepIndex = (jsonl: string): number | undefined => {
  const all = steps(jsonl);
  const index = all[all.length - 1]?.step_index;
  return typeof index === "number" ? index : undefined;
};

/** What the user asked in a `USER_INPUT` step: agy wraps it in `<USER_REQUEST>` and appends
 * metadata of its own (the local time, a changed setting), which is not the request. */
export const userRequestOf = (content: string): string => {
  // Found by position, not a pattern: a regular expression around free text backtracks badly on a
  // long run of whitespace.
  const open = "<USER_REQUEST>";
  const start = content.indexOf(open);
  if (start === -1) return content.trim();
  const end = content.indexOf("</USER_REQUEST>", start + open.length);
  if (end === -1) return content.trim();
  return content.slice(start + open.length, end).trim();
};

/** The session's title: the first sentence of the conversation's first request. agy keeps a
 * generated title in its own database, not in the transcript or a hook's input. */
export const sessionTitle = (jsonl: string): string | undefined => {
  const first = steps(jsonl).find((step) => step.type === "USER_INPUT" && typeof step.content === "string");
  if (first === undefined) return undefined;
  const title = firstSentence(userRequestOf(first.content as string), 80);
  return title === "" ? undefined : title;
};

/** The arguments `corvi status` takes for a state. */
export const statusArgs = (
  state: Pick<ReportedState, "status" | "reason" | "message" | "sessionName">,
): readonly string[] =>
  state.status === "clear"
    ? ["status", "clear"]
    : [
        "status",
        state.status,
        ...(state.status === "waiting" && state.reason !== undefined ? ["--reason", state.reason] : []),
        "--name",
        "antigravity",
        ...(state.sessionName === undefined || state.sessionName === ""
          ? []
          : ["--session-name", state.sessionName]),
        ...(state.message === undefined || state.message === "" ? [] : ["--message", state.message]),
      ];

/** The arguments `corvi subagent turn` takes to relay a subagent's settled turn: the whole last
 * answer, keyed by the conversation and the step it ended at, so a hook that runs twice for one
 * stop relays it once. Without the step (the transcript could not be read) nothing about the turn
 * names it: a key two turns could share would drop the second reply, and agy's `executionNum` is no
 * help (it was 0 on every stop, measured with agy 1.5.22). Such a turn is keyed by `nonce`, one the
 * hook makes up for this stop, so its own retries are still recorded once; without one it has no
 * key. agy does not know which message the turn answered; the server, which delivered it, does.
 *
 * A run that did not end by itself (`end`) says so: the orchestrator reads why there is no reply
 * (a quota that ran out reads as its error, not as silence), or that an answer was cut short. One
 * that ended on an error is a failed turn (`--failed`), whatever it had said by then. */
export const turnArgs = (input: {
  readonly subagentId: string;
  readonly conversationId: string;
  readonly stepIndex: number | undefined;
  readonly answer: string;
  readonly nonce?: string;
  readonly end?: StopEnd;
}): readonly string[] => {
  const key = turnKey(input);
  return [
    "subagent",
    "turn",
    "--subagent",
    input.subagentId,
    ...(key === undefined ? [] : ["--idempotency-key", key]),
    ...(input.end?.kind === "error" ? [`--failed=${input.end.detail ?? "agy gave no reason"}`] : []),
    "--json",
    "--",
    turnBody(input.answer, input.end),
  ];
};

/** What a settled turn relays: the answer, and how the run ended when it did not end by itself. */
const turnBody = (answer: string, end: StopEnd | undefined): string => {
  const detail = end?.kind === "error" && end.detail !== undefined ? `: ${end.detail}` : "";
  if (answer.trim() === "") {
    if (end?.kind === "error") return `(the run ended on an error, without a reply${detail})`;
    return end?.kind === "cancelled"
      ? "(the run was cancelled before it replied)"
      : "(the run ended without a reply)";
  }
  if (end?.kind === "error") return `${answer}\n\n(the run then ended on an error${detail})`;
  return end?.kind === "cancelled" ? `${answer}\n\n(the run was then cancelled)` : answer;
};

/** The idempotency key `turnArgs` gives a turn, or undefined when nothing names it. */
export const turnKey = (input: {
  readonly conversationId: string;
  readonly stepIndex: number | undefined;
  readonly nonce?: string;
}): string | undefined =>
  input.stepIndex !== undefined
    ? `agy-${input.conversationId}-${input.stepIndex}`
    : input.nonce !== undefined
      ? `agy-${input.conversationId}-once-${input.nonce}`
      : undefined;

/** What the reporter last did. */
export type ReporterMemory = {
  /** The `seq` it last published; 0 before the first. */
  readonly publishedSeq: number;
  /** When it last published anything, heartbeat included. */
  readonly publishedAt: number;
};

/** Whether the reporter publishes now: a state it has not published yet, or — while working —
 * the heartbeat that keeps a long turn from reading as stale (the server drops a `working` older
 * than a minute). `heartbeatMs` 0 disables the heartbeat. */
export const shouldPublish = (
  state: ReportedState | undefined,
  memory: ReporterMemory,
  now: number,
  heartbeatMs: number,
): boolean => {
  if (state === undefined) return false;
  if (state.seq !== memory.publishedSeq) return true;
  return state.status === "working" && heartbeatMs > 0 && now - memory.publishedAt >= heartbeatMs;
};

/** The heartbeat interval while working: the same default and override as the other reporters
 * (`CORVI_STATUS_HEARTBEAT_MS`, `0` disables it). */
export const heartbeatMs = (env: Record<string, string | undefined>): number => {
  const raw = env.CORVI_STATUS_HEARTBEAT_MS;
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 20_000;
};
