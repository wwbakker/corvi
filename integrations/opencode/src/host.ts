/**
 * The part of opencode's plugin API Corvi uses, as opencode 2.4.5 provides it: the context `setup`
 * is given, and the events it streams. Declared here because no stable `@opencode-ai/plugin`
 * release types this surface; `tests/integration/app/opencodeContract.test.ts` holds it against the installed
 * opencode.
 */

/** A session as `session.get` answers it: only what is read here. */
export type SessionInfo = {
  readonly id: string;
  /** The session that started this one, when it is a subagent's. */
  readonly parentID?: string;
  readonly title?: string;
};

/** The context opencode gives `setup`. */
export type PluginContext = {
  readonly event: {
    /** Every event of the process, whichever directory it belongs to. */
    readonly subscribe: (options: {
      readonly types: readonly string[];
      readonly signal: AbortSignal;
    }) => AsyncIterable<unknown>;
  };
  readonly session: {
    readonly get: (input: { readonly sessionID: string }) => Promise<SessionInfo>;
    /** Put a user message in the session and run it; resolves once it is queued, with the id its
     * `session.inbox.*` events carry as `inboxID`. */
    readonly prompt: (input: {
      readonly sessionID: string;
      readonly text: string;
    }) => Promise<{ readonly id: string }>;
  };
};

/** What a plugin module exports by default. */
export type Plugin = {
  readonly id: string;
  /** Runs once per directory opencode works in; the answered cleanup is awaited. */
  readonly setup: (context: PluginContext) => Promise<() => Promise<void>>;
};

/** The events Corvi reads, by the fields it reads. */
export type HostEvent =
  | {
      readonly type: "session.created";
      readonly data: { readonly sessionID: string; readonly parentID?: string; readonly title?: string };
    }
  | {
      readonly type: "session.renamed";
      readonly data: { readonly sessionID: string; readonly title: string };
    }
  | { readonly type: "session.deleted"; readonly data: { readonly sessionID: string } }
  | {
      readonly type: "session.inbox.enqueued";
      readonly data: {
        readonly sessionID: string;
        readonly inboxID: string;
        /** `user` is a prompt; `synthetic` is opencode's own, such as a background result. */
        readonly item: { readonly type: string };
      };
    }
  | {
      readonly type: "session.inbox.delivered" | "session.inbox.cancelled";
      readonly data: { readonly sessionID: string; readonly inboxID: string };
    }
  | {
      readonly type:
        | "session.execution.started"
        | "session.execution.succeeded"
        | "session.execution.interrupted"
        | "session.step.started";
      readonly data: { readonly sessionID: string };
    }
  | {
      readonly type: "session.execution.failed";
      readonly data: { readonly sessionID: string; readonly error?: { readonly message?: string } };
    }
  | {
      readonly type: "session.text.ended";
      readonly data: {
        readonly sessionID: string;
        readonly assistantMessageID: string;
        readonly ordinal: number;
        readonly text: string;
      };
    }
  | {
      readonly type: "permission.asked";
      readonly data: {
        readonly id: string;
        readonly sessionID: string;
        readonly action: string;
        readonly resources: readonly string[];
      };
    }
  | {
      readonly type: "permission.replied";
      readonly data: { readonly sessionID: string; readonly requestID: string };
    }
  | {
      readonly type: "form.created";
      readonly data: {
        readonly form: {
          readonly id: string;
          readonly sessionID: string;
          readonly title: string;
          readonly fields: readonly { readonly title?: string; readonly description?: string }[];
        };
      };
    }
  | {
      readonly type: "form.replied" | "form.cancelled";
      readonly data: { readonly id: string; readonly sessionID: string };
    }
  | {
      readonly type: "shell.created";
      readonly data: {
        readonly info: { readonly id: string; readonly metadata?: { readonly sessionID?: unknown } };
      };
    }
  | { readonly type: "shell.exited" | "shell.deleted"; readonly data: { readonly id: string } };

/** Every event type in `HostEvent`, the subscription's filter. A record, so a type added to the
 * union and not here does not compile. */
const EVENT_TYPES: Readonly<Record<HostEvent["type"], true>> = {
  "session.created": true,
  "session.renamed": true,
  "session.deleted": true,
  "session.inbox.enqueued": true,
  "session.inbox.delivered": true,
  "session.inbox.cancelled": true,
  "session.execution.started": true,
  "session.execution.succeeded": true,
  "session.execution.interrupted": true,
  "session.execution.failed": true,
  "session.step.started": true,
  "session.text.ended": true,
  "permission.asked": true,
  "permission.replied": true,
  "form.created": true,
  "form.replied": true,
  "form.cancelled": true,
  "shell.created": true,
  "shell.exited": true,
  "shell.deleted": true,
};

export const HOST_EVENT_TYPES: readonly string[] = Object.keys(EVENT_TYPES);

/** The session an event belongs to; a shell's end names only the shell. */
export const sessionOfEvent = (event: HostEvent): string | undefined => {
  switch (event.type) {
    case "form.created":
      return event.data.form.sessionID;
    case "shell.created": {
      const id = event.data.info.metadata?.sessionID;
      return typeof id === "string" ? id : undefined;
    }
    case "shell.exited":
    case "shell.deleted":
      return undefined;
    default:
      return event.data.sessionID;
  }
};
