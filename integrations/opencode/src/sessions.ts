/**
 * What opencode's sessions are doing, folded from its events: which are running, what they said
 * last, how their last run ended, and which prompts wait for the user. The reporter, the relay and
 * the inbox loop all read this one state.
 *
 * A run that ended is not always the end of the turn. opencode runs subagents (child sessions) and
 * background shells beside the session that started them, and wakes that session with their result.
 * So a session is busy while any of those is, and for a moment after, until the wake-up run starts.
 */
import type { HostEvent, SessionInfo } from "./host.ts";

/** How a session's last run ended. */
export type Outcome =
  | { readonly type: "succeeded" }
  | { readonly type: "interrupted" }
  | { readonly type: "failed"; readonly error: string };

/** Something a turn is blocked on until the user acts: a permission or a question. */
export type OpenPrompt = { readonly sessionID: string; readonly text: string };

/** One session that no other session started: what the user talks in. */
export type RootSession = {
  readonly id: string;
  readonly title?: string;
  /** The texts of the last answer, in order. */
  readonly answer: readonly string[];
  /** Undefined until a run ended, and again from the next prompt on. */
  readonly outcome?: Outcome;
};

export type Sessions = {
  /** Whether a session was seen before: an unknown one is looked up and told with `know`, since
   * opencode may have made it before the plugin was loaded. */
  readonly knows: (sessionID: string) => boolean;
  readonly know: (info: SessionInfo) => void;
  readonly see: (event: HostEvent) => void;
  /** The session of the user's last prompt. */
  readonly current: () => RootSession | undefined;
  readonly get: (sessionID: string) => RootSession | undefined;
  /** Whether this session, or anything it started, is running or about to. */
  readonly busy: (sessionID: string) => boolean;
  readonly anyBusy: () => boolean;
  /** The prompt that has been open longest. */
  readonly openPrompt: () => OpenPrompt | undefined;
  /** Events were missed: forget what was running or open, since its end may be among them. A run
   * that still goes on says so with its next step. */
  readonly forgetActivity: () => void;
  /** Drop the pending timers. */
  readonly stop: () => void;
};

type Session = {
  parentID: string | undefined;
  title: string | undefined;
  running: boolean;
  /** Messages opencode has accepted and not yet put in a run. */
  readonly queued: Set<string>;
  /** Set while a wake-up run is expected. */
  wake: ReturnType<typeof setTimeout> | undefined;
  answerMessage: string | undefined;
  readonly answer: Map<number, string>;
  outcome: Outcome | undefined;
};

/** How long a session stays busy after its background work ended, waiting for the run that work
 * starts. opencode starts it within milliseconds; work that was stopped may start none. */
const WAKE_MS = 3000;

export const trackSessions = (options: {
  /** Called after time alone changed the state: an expected wake-up that did not come. */
  readonly onExpired: () => void;
  readonly wakeMs?: number;
}): Sessions => {
  const sessions = new Map<string, Session>();
  const shells = new Map<string, string>();
  const prompts = new Map<string, OpenPrompt>();
  let currentID: string | undefined;

  const sessionOf = (id: string): Session => {
    const known = sessions.get(id);
    if (known !== undefined) return known;
    const made: Session = {
      parentID: undefined,
      title: undefined,
      running: false,
      queued: new Set(),
      wake: undefined,
      answerMessage: undefined,
      answer: new Map(),
      outcome: undefined,
    };
    sessions.set(id, made);
    return made;
  };

  const stopWaiting = (session: Session): void => {
    clearTimeout(session.wake);
    session.wake = undefined;
  };

  const expectWake = (id: string): void => {
    const session = sessions.get(id);
    if (session === undefined || session.running) return;
    stopWaiting(session);
    session.wake = setTimeout(() => {
      session.wake = undefined;
      options.onExpired();
    }, options.wakeMs ?? WAKE_MS);
    session.wake.unref?.();
  };

  const start = (id: string): void => {
    const session = sessionOf(id);
    stopWaiting(session);
    session.running = true;
  };

  const end = (id: string, outcome: Outcome): void => {
    const session = sessionOf(id);
    session.running = false;
    session.outcome = outcome;
    // A prompt goes with the run that asked, whether or not opencode says it was answered.
    for (const [promptID, prompt] of prompts) if (prompt.sessionID === id) prompts.delete(promptID);
    if (session.queued.size > 0) {
      session.queued.clear();
      expectWake(id);
    }
    if (session.parentID !== undefined) expectWake(session.parentID);
  };

  const ownBusy = (id: string, session: Session): boolean =>
    session.running ||
    session.queued.size > 0 ||
    session.wake !== undefined ||
    [...shells.values()].includes(id);

  const within = (id: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    for (
      let at: string | undefined = id;
      at !== undefined && !seen.has(at);
      at = sessions.get(at)?.parentID
    ) {
      if (at === ancestor) return true;
      seen.add(at);
    }
    return false;
  };

  const get = (id: string): RootSession | undefined => {
    const session = sessions.get(id);
    if (session === undefined || session.parentID !== undefined) return undefined;
    return {
      id,
      ...(session.title === undefined ? {} : { title: session.title }),
      answer: [...session.answer].sort(([a], [b]) => a - b).map(([, text]) => text),
      ...(session.outcome === undefined ? {} : { outcome: session.outcome }),
    };
  };

  const know = (info: SessionInfo): void => {
    const session = sessionOf(info.id);
    session.parentID = info.parentID;
    session.title = info.title?.trim() || undefined;
  };

  const see = (event: HostEvent): void => {
    switch (event.type) {
      case "session.created":
        know({ ...event.data, id: event.data.sessionID });
        return;
      case "session.renamed":
        sessionOf(event.data.sessionID).title = event.data.title.trim() || undefined;
        return;
      case "session.deleted": {
        const id = event.data.sessionID;
        const session = sessions.get(id);
        if (session !== undefined) stopWaiting(session);
        sessions.delete(id);
        for (const [promptID, prompt] of prompts) if (prompt.sessionID === id) prompts.delete(promptID);
        for (const [shellID, owner] of shells) if (owner === id) shells.delete(shellID);
        if (currentID === id) currentID = undefined;
        return;
      }
      case "session.inbox.enqueued": {
        const session = sessionOf(event.data.sessionID);
        session.queued.add(event.data.inboxID);
        if (event.data.item.type !== "user") return;
        // A new prompt: what was said before it is no longer the news.
        session.answer.clear();
        session.answerMessage = undefined;
        session.outcome = undefined;
        if (session.parentID === undefined) currentID = event.data.sessionID;
        return;
      }
      case "session.inbox.delivered":
      case "session.inbox.cancelled":
        sessionOf(event.data.sessionID).queued.delete(event.data.inboxID);
        return;
      // A plugin loaded during a run missed its start; a step says one is on.
      case "session.step.started":
      case "session.execution.started":
        start(event.data.sessionID);
        return;
      case "session.execution.succeeded":
        end(event.data.sessionID, { type: "succeeded" });
        return;
      case "session.execution.interrupted":
        end(event.data.sessionID, { type: "interrupted" });
        return;
      case "session.execution.failed":
        // The run ended whatever the error looks like: without this it would read working for ever.
        end(event.data.sessionID, {
          type: "failed",
          error: event.data.error?.message ?? "opencode gave no reason",
        });
        return;
      case "session.text.ended": {
        const session = sessionOf(event.data.sessionID);
        if (session.answerMessage !== event.data.assistantMessageID) {
          session.answerMessage = event.data.assistantMessageID;
          session.answer.clear();
        }
        session.answer.set(event.data.ordinal, event.data.text);
        return;
      }
      case "permission.asked":
        prompts.set(event.data.id, {
          sessionID: event.data.sessionID,
          text: `Permission needed: ${[event.data.action, ...event.data.resources].join(" ")}`,
        });
        return;
      case "permission.replied":
        prompts.delete(event.data.requestID);
        return;
      case "form.created": {
        const { form } = event.data;
        const field = form.fields[0];
        prompts.set(form.id, {
          sessionID: form.sessionID,
          text: field?.description || field?.title || form.title,
        });
        return;
      }
      case "form.replied":
      case "form.cancelled":
        prompts.delete(event.data.id);
        return;
      case "shell.created": {
        const owner = event.data.info.metadata?.sessionID;
        if (typeof owner === "string") shells.set(event.data.info.id, owner);
        return;
      }
      case "shell.exited":
      case "shell.deleted": {
        const owner = shells.get(event.data.id);
        shells.delete(event.data.id);
        if (owner !== undefined) expectWake(owner);
        return;
      }
    }
  };

  return {
    knows: (id) => sessions.has(id),
    know,
    see,
    current: () => (currentID === undefined ? undefined : get(currentID)),
    get,
    busy: (id) => [...sessions].some(([at, session]) => ownBusy(at, session) && within(at, id)),
    anyBusy: () => [...sessions].some(([id, session]) => ownBusy(id, session)),
    openPrompt: () => prompts.values().next().value,
    forgetActivity: () => {
      for (const session of sessions.values()) {
        stopWaiting(session);
        session.running = false;
        session.queued.clear();
      }
      shells.clear();
      prompts.clear();
    },
    stop: () => {
      for (const session of sessions.values()) stopWaiting(session);
    },
  };
};
