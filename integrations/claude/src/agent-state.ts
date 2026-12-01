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

/** What an event changes, before it is numbered. */
export type StateChange = {
  readonly status: ReportedStatus;
  readonly message?: string;
  /** Waiting because the turn is blocked on you (a permission prompt, a question), not because it
   * ended: the reporter watches for the turn going on without a hook saying so. */
  readonly blocked?: boolean;
  /** The session's title, when the hook could read one. */
  readonly sessionName?: string;
};

/** One state the hooks wrote. `seq` orders writes: the reporter publishes a state once, when its
 * `seq` is new. */
export type ReportedState = StateChange & { readonly seq: number };

/** The notifications that want the user: a permission prompt, a question, an elicitation. An
 * `idle_prompt` says nothing new (the session already reads as waiting). */
const NEEDS_YOU: readonly string[] = ["permission_prompt", "elicitation_dialog", "agent_needs_input"];

/** The first sentence of a text, as one line: the notification says the session's name and then
 * this, so it has to be short and finite. A text that never ends a sentence is cut and marked.
 * The same lines as the pi and opencode reporters' (`test/server/cliGuide.test.ts` pins them equal): each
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

const withMessage = (status: ReportedStatus, text: string, blocked?: boolean): StateChange => {
  const message = firstSentence(text);
  return {
    status,
    ...(message === "" ? {} : { message }),
    ...(blocked === true ? { blocked } : {}),
  };
};

/** The state an event implies, given the last one written; undefined when it changes nothing.
 *
 * - a session that starts (or is cleared, resumed, compacted into) is waiting, and has said
 *   nothing yet;
 * - a submitted prompt is working, and the previous answer is no longer the news;
 * - a finished tool call (or a failed one, or an answered elicitation) is working: the turn is
 *   going on, whatever the last state said;
 * - a permission prompt or a question is waiting — blocked on you, so nothing is happening — with
 *   its own text as the message;
 * - a turn that stops is waiting, with the first sentence of its answer; one that fails is too;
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
        ? withMessage("waiting", stringField(input, "message") ?? "", true)
        : undefined;
    case "Stop":
      return withMessage("waiting", stringField(input, "last_assistant_message") ?? "");
    case "StopFailure":
      return { status: "waiting" };
    case "SessionEnd":
      return { status: "clear" };
  }
};

/** Number a change after the last state, keeping the session's name unless the change brings one
 * or the session itself is new or gone (`SessionStart` and `SessionEnd` start from nothing). */
export const numbered = (
  change: StateChange,
  previous: ReportedState | undefined,
  options: { readonly keepName: boolean },
): ReportedState => {
  const sessionName = change.sessionName ?? (options.keepName ? previous?.sessionName : undefined);
  return {
    seq: (previous?.seq ?? 0) + 1,
    status: change.status,
    ...(change.message === undefined ? {} : { message: change.message }),
    ...(change.blocked === true ? { blocked: true } : {}),
    ...(sessionName === undefined ? {} : { sessionName }),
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

/** The arguments `corvi status` takes for a state. */
export const statusArgs = (
  state: Pick<ReportedState, "status" | "message" | "sessionName">,
): readonly string[] =>
  state.status === "clear"
    ? ["status", "clear"]
    : [
        "status",
        state.status,
        "--name",
        "claude",
        ...(state.sessionName === undefined || state.sessionName === ""
          ? []
          : ["--session-name", state.sessionName]),
        ...(state.message === undefined || state.message === "" ? [] : ["--message", state.message]),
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
