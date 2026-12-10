/**
 * Agent state for Claude Code: what each hook event means for Corvi's status facts (working or
 * waiting for you, the session's name, and the first sentence of the last answer), and when the
 * session's reporter publishes.
 *
 * Claude Code has no in-process extension API, only hooks: short-lived commands run per event.
 * A hook therefore does not publish. It writes the state the event implies to a small file (under
 * a lock, so two hooks at once cannot lose a state), and one long-lived reporter per Claude
 * process (`./node/reporter.ts`) publishes every change in order, plus a heartbeat while working.
 * One publisher is what keeps the order: two `corvi status` processes started by two hooks could
 * otherwise land in either order.
 *
 * A turn that stops is not always done. Work it left running in the background (a shell, a
 * subagent, a monitor) wakes the session again when it finishes, and `Stop` lists it: while any
 * is in flight the session still reads working. And a session that does wake up again fires no
 * hook (no `UserPromptSubmit`), only a new turn in its transcript, which the reporter watches for
 * after every stop.
 *
 * Everything here is pure, so the meaning of an event is testable without Claude Code.
 */

/** The hook events the plugin subscribes to (`hooks/hooks.json`). */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "PostToolUseFailure",
  "Notification",
  "ElicitationResult",
  "Stop",
  "StopFailure",
  "SessionEnd",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const isHookEvent = (value: string | undefined): value is HookEvent =>
  (HOOK_EVENTS as readonly string[]).includes(value ?? "");

/** What the session reports: a status fact, or `clear` once the Claude session has ended. */
export type ReportedStatus = "working" | "waiting" | "clear";

/** Why a `waiting` session waits: its turn is `done`, or it needs your `input` (a permission
 * prompt, a question, a failed turn). A session that has only just started says neither. */
export type WaitingReason = "done" | "input";

/** What an event changes, before it is numbered. */
export type StateChange = {
  readonly status: ReportedStatus;
  /** Why it waits; only with `waiting`. */
  readonly reason?: WaitingReason;
  readonly message?: string;
  /** Waiting because the turn is blocked on you (a permission prompt, a question), not because it
   * ended: the reporter watches for the turn going on without a hook saying so. */
  readonly blocked?: boolean;
  /** Only with `blocked`: Claude's children when the hook wrote the state, the baseline a new
   * child (the approved command) is told from. Taken by the hook, not the reporter: an approval
   * that lands while the reporter is still publishing must not slip into the baseline. */
  readonly childrenAtPrompt?: readonly number[];
  /** The session's title, when the hook could read one. */
  readonly sessionName?: string;
  /** Claude's own id of the session, which `claude --resume` takes. */
  readonly agentSession?: string;
  /** Waiting because the turn ended: the transcript, and the byte offset after which a new turn
   * means the session went on without a hook saying so (`startsTurn`). */
  readonly resumeWatch?: ResumeWatch;
};

/** Where the reporter watches for a stopped session going on. */
export type ResumeWatch = { readonly transcript: string; readonly offset: number };

/** One state the hooks wrote. `seq` orders writes: the reporter publishes a state once, when its
 * `seq` is new. */
export type ReportedState = StateChange & { readonly seq: number };

/** The notifications that want the user: a permission prompt, a question, an elicitation. An
 * `idle_prompt` says nothing new (the session already reads as waiting). */
const NEEDS_YOU: readonly string[] = ["permission_prompt", "elicitation_dialog", "agent_needs_input"];

/** The first sentence of a text, as one line: the notification says the session's name and then
 * this, so it has to be short and finite. A text that never ends a sentence is cut and marked.
 * The same lines as the pi and opencode reporters' (`tests/integration/app/reporterProtocol.test.ts` pins them equal): each
 * is loaded by its agent outside Corvi's module graph, so they share nothing but the protocol. */
export const firstSentence = (text: string, cap = 180): string => {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const end = collapsed.search(/[.!?](?:\s|$)/);
  const sentence = end === -1 ? collapsed : collapsed.slice(0, end + 1);
  return sentence.length > cap ? `${sentence.slice(0, cap - 1).trimEnd()}…` : sentence;
};

const stringField = (input: unknown, key: string): string | undefined => {
  if (typeof input !== "object" || input === null) return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
};

/** A background task as `Stop` lists it (`background_tasks`): only what the message names. */
export type BackgroundTask = { readonly type: string; readonly description: string };

/** The background work a `Stop` says is still in flight (`background_tasks` lists only that):
 * empty when there is none, or when the input does not say (a Claude Code from before the field).
 * Scheduled wake-ups (`session_crons`) are not in it: until one fires the session is idle.
 *
 * Each task wakes the session when it ends — a shell killed from outside too, as `failed` — and
 * that turn's own stop settles it. A task that ended without waking it would leave the session
 * working: the accepted false `working`, which delays a power-off and never cuts work short.
 *
 * A watch that has no end is not work in flight, and is left out (`isOpenEndedWatch`): counted, it
 * would keep the session working for as long as it lives. */
export const backgroundTasks = (input: unknown): readonly BackgroundTask[] => {
  if (typeof input !== "object" || input === null) return [];
  const tasks = (input as Record<string, unknown>)["background_tasks"];
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task): BackgroundTask[] => {
    if (typeof task !== "object" || task === null) return [];
    const { type, description } = task as Record<string, unknown>;
    const listed = {
      type: typeof type === "string" ? type : "task",
      description: typeof description === "string" ? description : "",
    };
    return isOpenEndedWatch(listed) ? [] : [listed];
  });
};

/** How Claude Code names the watch it arms on an artifact: `live updates for artifact <url>
 * (auto-armed on publish)`, or `(watch requested)` and the like for one armed another way. Read
 * from the `claude` 2.1.337 binary and from a traced `Stop`. */
const ARTIFACT_WATCH = "live updates for artifact ";

/** Whether a listed task is a subscription with no end of its own: an artifact watch, which
 * Claude Code arms by itself on every publish and keeps for the rest of the session. It does wake
 * the session when someone comments, and that turn reports working like any other; until then the
 * session is idle at its prompt. Told by its description: the `type` Claude Code gives it in a
 * `Stop` is not known. */
const isOpenEndedWatch = (task: BackgroundTask): boolean => task.description.startsWith(ARTIFACT_WATCH);

/** What a session waiting on its background work says: how many, and the first one's name. */
export const backgroundMessage = (tasks: readonly BackgroundTask[]): string => {
  const first = tasks[0];
  if (first === undefined) return "";
  const count = tasks.length === 1 ? "1 background task" : `${tasks.length} background tasks`;
  const name = firstSentence(first.description, 120);
  return name === "" ? `Waiting on ${count}` : `Waiting on ${count}: ${name}`;
};

const withMessage = (
  status: ReportedStatus,
  text: string,
  options: { readonly blocked?: boolean; readonly reason?: WaitingReason } = {},
): StateChange => {
  const message = firstSentence(text);
  return {
    status,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
    ...(message === "" ? {} : { message }),
    ...(options.blocked === true ? { blocked: true } : {}),
  };
};

/** The state an event implies, given the last one written; undefined when it changes nothing.
 *
 * - a session that starts (or is cleared, resumed, compacted into) is waiting, and has said
 *   nothing yet;
 * - a submitted prompt is working, and the previous answer is no longer the news;
 * - a finished tool call (or a failed one, or an answered elicitation) is working: the turn is
 *   going on, whatever the last state said;
 * - a permission prompt or a question is waiting for your input — blocked on you, so nothing is
 *   happening — with its own text as the message;
 * - a turn that stops is waiting, done, with the first sentence of its answer — unless it left work
 *   running in the background, which wakes it again: then it is still working, and says on what;
 * - a turn that fails is waiting for your input, with Claude Code's line about it (a usage limit and
 *   when it resets). It may go on by itself once the limit resets, as a turn no hook announces;
 * - a session that ends is cleared. */
export const stateAfter = (
  event: HookEvent,
  input: unknown,
  previous: ReportedState | undefined,
): StateChange | undefined => {
  switch (event) {
    case "SessionStart":
      return { status: "waiting" };
    case "UserPromptSubmit":
      return { status: "working" };
    case "PostToolUse":
    case "PostToolUseFailure":
    case "ElicitationResult":
      return previous?.status === "working" ? undefined : { status: "working" };
    case "Notification":
      return NEEDS_YOU.includes(stringField(input, "notification_type") ?? "")
        ? withMessage("waiting", stringField(input, "message") ?? "", { blocked: true, reason: "input" })
        : undefined;
    case "Stop": {
      const pending = backgroundTasks(input);
      return pending.length > 0
        ? withMessage("working", backgroundMessage(pending))
        : withMessage("waiting", stringField(input, "last_assistant_message") ?? "", { reason: "done" });
    }
    case "StopFailure":
      return withMessage("waiting", stringField(input, "last_assistant_message") ?? "", { reason: "input" });
    case "SessionEnd":
      return { status: "clear" };
  }
};

/** The session a hook's input is about, by Claude's own id. */
export const agentSessionOf = (input: unknown): string | undefined =>
  stringField(input, "session_id") || undefined;

/** Number a change after the last state, keeping the session's name and id unless the change brings one
 * or the session itself is new or gone (`SessionStart` and `SessionEnd` start from nothing). */
export const numbered = (
  change: StateChange,
  previous: ReportedState | undefined,
  options: { readonly keepName: boolean },
): ReportedState => {
  const sessionName = change.sessionName ?? (options.keepName ? previous?.sessionName : undefined);
  const agentSession = change.agentSession ?? (options.keepName ? previous?.agentSession : undefined);
  return {
    seq: (previous?.seq ?? 0) + 1,
    status: change.status,
    ...(change.status === "waiting" && change.reason !== undefined ? { reason: change.reason } : {}),
    ...(change.message === undefined ? {} : { message: change.message }),
    ...(change.blocked === true ? { blocked: true } : {}),
    ...(change.blocked === true && change.childrenAtPrompt !== undefined
      ? { childrenAtPrompt: change.childrenAtPrompt }
      : {}),
    ...(sessionName === undefined ? {} : { sessionName }),
    ...(agentSession === undefined ? {} : { agentSession }),
    ...(change.resumeWatch === undefined ? {} : { resumeWatch: change.resumeWatch }),
  };
};

const parsedLines = (jsonl: string): readonly Record<string, unknown>[] =>
  jsonl.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const entry: unknown = JSON.parse(line);
      return typeof entry === "object" && entry !== null ? [entry as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });

/** The text of the last assistant message in a Claude Code transcript (JSONL), for a `Stop` whose
 * input carries no `last_assistant_message`. Loosely typed on purpose: a change in the
 * transcript's shape should leave the message empty, not fail the hook. */
export const lastAssistantText = (jsonl: string): string => {
  const entries = parsedLines(jsonl);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const { type, message } = entries[index] as { type?: unknown; message?: unknown };
    if (type !== "assistant" || typeof message !== "object" || message === null) continue;
    const content = (message as { content?: unknown }).content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter(
                (part): part is { text: string } =>
                  typeof part === "object" &&
                  part !== null &&
                  (part as { type?: unknown }).type === "text" &&
                  typeof (part as { text?: unknown }).text === "string",
              )
              .map((part) => part.text)
              .join(" ")
          : "";
    if (text.trim() !== "") return text;
  }
  return "";
};

/** Whether transcript lines (JSONL, appended after a stop) start a new turn: a `user` entry that
 * carries the turn it opens (`turnPosition`), as a typed prompt, a finished background task's
 * `<task-notification>` and a scheduled wake-up all do. A local command's output (`/config`) is a
 * `user` entry without it, and starts nothing. Verified against Claude Code 2.1.333; a transcript
 * without the field never reads as a new turn, which leaves the session waiting as before. */
export const startsTurn = (jsonl: string): boolean =>
  parsedLines(jsonl).some(
    (entry) => entry.type === "user" && typeof entry.turnPosition === "object" && entry.turnPosition !== null,
  );

/** The byte offset (in `jsonl` as UTF-8) after its last `assistant` entry: where a stopped
 * turn's own lines end, so a new turn written before the stop hook read the file is still seen
 * after it. Undefined when the text has no assistant entry (a turn that failed before answering,
 * or an answer longer than the text read); the caller then watches from what it read, and a turn
 * written in between is missed. */
export const afterLastAssistant = (jsonl: string): number | undefined => {
  const encoder = new TextEncoder();
  let end: number | undefined;
  let start = 0;
  let bytes = 0;
  while (start < jsonl.length) {
    const newline = jsonl.indexOf("\n", start);
    const stop = newline === -1 ? jsonl.length : newline + 1;
    const line = jsonl.slice(start, stop);
    bytes += encoder.encode(line).length;
    const [entry] = parsedLines(line);
    if (entry?.type === "assistant") end = bytes;
    start = stop;
  }
  return end;
};

/** The session's title in a Claude Code transcript: the last name you gave it (`/rename`) wins
 * over the title Claude Code generates, and the latest of either over earlier ones. Hook inputs do
 * not carry it; the transcript does. */
export const sessionTitle = (jsonl: string): string | undefined => {
  let generated: string | undefined;
  let custom: string | undefined;
  for (const entry of parsedLines(jsonl)) {
    if (entry.type === "custom-title" && typeof entry.customTitle === "string") custom = entry.customTitle;
    if (entry.type === "ai-title" && typeof entry.aiTitle === "string") generated = entry.aiTitle;
  }
  const title = (custom ?? generated)?.replace(/\s+/g, " ").trim();
  return title === undefined || title === "" ? undefined : title;
};

/** The uuid of the last transcript entry that has one: the line a turn's end was written as, so it
 * names that turn. Undefined when the text has none. */
export const lastEntryUuid = (jsonl: string): string | undefined => {
  const entries = parsedLines(jsonl);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const uuid = entries[index]?.uuid;
    if (typeof uuid === "string" && uuid !== "") return uuid;
  }
  return undefined;
};

/** A subagent's settled turn, as its pane relays it: the reply, a key that names the turn so
 * a relay that runs twice appends one reply, and why the turn failed when it did. */
export type SettledTurn = { readonly answer: string; readonly key?: string; readonly failed?: string };

/** The turn a `Stop` or `StopFailure` settles, for a subagent to relay (`corvi subagent turn`), or
 * undefined when the event settles none:
 *
 * - a `Stop` that left background work in flight has not settled: that work wakes the session,
 *   and the turn's own last stop is the one relayed;
 * - a `Stop` answers with `last_assistant_message`, or the transcript's last answer when the input
 *   has none;
 * - a `StopFailure` is a failed turn, and says why: Claude Code's own line about it
 *   (`last_assistant_message`: "You've hit your 5-hour limit · resets 11:40pm"), else its `error`
 *   code. The transcript's last answer is an earlier turn's, so it is not used.
 *
 * The key is the event, the session and the transcript's last entry: a failed turn's own entry may
 * not be written yet when the hook reads the file, so a `StopFailure` after a `Stop` can have the same last entry, and only the event keeps
 * its key from repeating the `Stop`'s (a repeated key is a replay, and the failure would never
 * settle). `transcript` is the transcript's tail. */
export const settledTurn = (
  event: HookEvent,
  input: unknown,
  transcript: string,
): SettledTurn | undefined => {
  if (event !== "Stop" && event !== "StopFailure") return undefined;
  if (event === "Stop" && backgroundTasks(input).length > 0) return undefined;
  const given = stringField(input, "last_assistant_message");
  const error = stringField(input, "error");
  const reason = [given, error].find((text) => text !== undefined && text.trim() !== "")?.trim();
  // The text says the turn failed too: a `corvi` that does not know `--failed` gets only the text.
  const answer =
    event === "Stop"
      ? (given ?? lastAssistantText(transcript))
      : `(the turn failed${reason === undefined ? "" : `: ${reason}`})`;
  const session = stringField(input, "session_id");
  const entry = lastEntryUuid(transcript);
  return {
    answer,
    ...(event === "StopFailure" ? { failed: reason ?? "Claude Code gave no reason" } : {}),
    ...(session === undefined || entry === undefined
      ? {}
      : { key: `claude-${event === "Stop" ? "stop" : "failure"}-${session}-${entry}` }),
  };
};

/** The arguments `corvi subagent turn` takes to relay a settled turn. An empty reply still settles
 * the turn, so the orchestrator is not left waiting. */
export const turnArgs = (subagentId: string, turn: SettledTurn): readonly string[] => [
  "subagent",
  "turn",
  "--subagent",
  subagentId,
  ...(turn.key === undefined ? [] : ["--idempotency-key", turn.key]),
  ...(turn.failed === undefined ? [] : [`--failed=${turn.failed}`]),
  "--json",
  "--",
  turn.answer.trim() === "" ? "(the run ended without a reply)" : turn.answer,
];

/** What of a state is published. */
export type PublishedState = Pick<
  ReportedState,
  "status" | "reason" | "message" | "sessionName" | "agentSession" | "blocked"
>;

/** The arguments `corvi status` takes for a state. */
export const statusArgs = (state: PublishedState): readonly string[] =>
  state.status === "clear"
    ? ["status", "clear"]
    : [
        "status",
        state.status,
        ...(state.status === "waiting" && state.reason !== undefined ? ["--reason", state.reason] : []),
        "--name",
        "claude",
        ...(state.sessionName === undefined || state.sessionName === ""
          ? []
          : ["--session-name", state.sessionName]),
        ...(state.agentSession === undefined ? [] : ["--agent-session", state.agentSession]),
        ...(state.message === undefined || state.message === "" ? [] : ["--message", state.message]),
        // Typing into a session that waits on a prompt answers the prompt: Corvi holds back then.
        ...(state.status === "waiting" && state.blocked === true ? ["--blocked"] : []),
      ];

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

/** Whether a turn blocked on you has gone on without a hook saying so: Claude has started a
 * process it did not have when the prompt opened — the command you approved. (Its long-lived
 * children, MCP servers and the like, were already there.) No hook fires when a permission prompt
 * is approved, only when the approved tool finishes, so this is what keeps a long approved command
 * from reading as waiting for its whole run. */
export const resumedAfterPrompt = (
  childrenAtPrompt: ReadonlySet<number>,
  childrenNow: readonly number[],
): boolean => childrenNow.some((pid) => !childrenAtPrompt.has(pid));

/** The heartbeat interval while working: the same default and override as the pi and opencode
 * reporters (`CORVI_STATUS_HEARTBEAT_MS`, `0` disables it). */
export const heartbeatMs = (env: Record<string, string | undefined>): number => {
  const raw = env.CORVI_STATUS_HEARTBEAT_MS;
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 20_000;
};
