/**
 * The terminal host's wire protocol: the version, and the shapes of what a client asks and learns. The
 * host reads and writes them in Blood (`../host/src/request.blood`, `session.blood`), so change both.
 *
 * Every request is one newline-delimited JSON object. `requestId` is optional and echoed on the
 * reply, so a client can match replies by id rather than by type order.
 */
export const PROTOCOL = 2;

/** A session's environment as its opener states it: `set` is the whole of it, and nothing of the
 * host's own is added. `inherit` is written so that a host that could also add its own is told not to. */
export type SessionEnvironment = {
  readonly inherit: false;
  readonly set: Readonly<Record<string, string>>;
};

/** The `code` of the error a host answers for a session it does not have. */
export const NO_SUCH_SESSION = "no-such-session";

/** Why an agent waits: `done` — its turn settled; `input` — it wants you to act (a permission
 * prompt, a question, a failed turn). Wider than `blocked`, which says only that a prompt is open
 * and would take typed keys as its answer: a failed turn needs you but is not blocked. */
export type WaitingReason = "done" | "input";

export const isWaitingReason = (value: unknown): value is WaitingReason =>
  value === "done" || value === "input";

/** A reporter's status as the host carries it: parsed from an OSC sequence and validated. */
export type SessionStatus = {
  readonly state: "working" | "waiting";
  /** Why a `waiting` session waits: its turn is `done`, or it needs your `input`.
   * Absent when the reporter does not say, and never set with `working`. */
  readonly reason?: WaitingReason;
  readonly name?: string;
  readonly message?: string;
  readonly sessionName?: string;
  /** Waiting because the turn is blocked on the user (a permission prompt), not because it ended:
   * whatever is typed into the session then answers the prompt. Only a reporter that knows says
   * so; absent is not known. */
  readonly blocked?: boolean;
  readonly at: string;
};

/** The host's ownership record, written beside the socket after it is listening. */
export type Owner = {
  readonly pid: number;
  readonly socket: string;
  readonly checkout: string;
  readonly buildId: string;
  readonly protocol: number;
  readonly startedAt: string;
};

/** What `session.list` reports for one session, live or retained-dead. The opaque `metadata` is
 * whatever the server attached at open (at least a change id), so it can rebuild its registry
 * after a restart. */
export type SessionInfo = {
  readonly id: string;
  readonly incarnation: number;
  readonly cwd: string;
  readonly pid: number;
  readonly createdAt: string;
  readonly alive: boolean;
  readonly lastSeq: number;
  readonly exitCode?: number;
  readonly signal?: number;
  readonly exitedAt?: string;
  readonly status?: SessionStatus;
  /** The newest title the terminal in the session was given (`OSC 0`/`1`/`2`). A shell prompt
   * sets it to the directory it is in; a program sets it to its own name. It outlives a client
   * detach, like `status`, because the host owns the pty. */
  readonly title?: string;
  /** The directory the shell last announced with `OSC 7`, which moves as it `cd`s; `cwd` is where
   * the session was opened. A shell that announces none leaves this out. */
  readonly workingDirectory?: string;
  /** The process in the foreground of the session's terminal: a running command (`gradle`, `nvim`,
   * `pi`) or the shell's own name while it waits at a prompt. Sampled from `ps`, so it is as fresh
   * as the last read; absent while the session lives but nothing could be read. */
  readonly job?: string;
  readonly metadata?: Record<string, string>;
};

/** One that cannot be read is refused by its `type`, never guessed at. */
type RequestBase = { readonly requestId?: number };

export type HostRequest =
  | ({ readonly type: "hello"; readonly token?: string } & RequestBase)
  | ({ readonly type: "host.info" } & RequestBase)
  | ({ readonly type: "host.shutdown" } & RequestBase)
  | ({
      readonly type: "session.open";
      readonly id: string;
      readonly cwd?: string;
      readonly command?: readonly string[];
      readonly cols?: number;
      readonly rows?: number;
      readonly environment?: SessionEnvironment;
      /** What a protocol 1 host reads instead of `environment`; a later one ignores it. Remove it once no
       * such host can still be running. */
      readonly env?: Readonly<Record<string, string>>;
      readonly metadata?: Record<string, string>;
    } & RequestBase)
  | ({ readonly type: "session.attach"; readonly id: string; readonly since?: number } & RequestBase)
  | ({ readonly type: "session.detach"; readonly id?: string } & RequestBase)
  | ({ readonly type: "session.write"; readonly id?: string; readonly data?: string } & RequestBase)
  | ({
      readonly type: "session.resize";
      readonly id?: string;
      readonly cols?: number;
      readonly rows?: number;
    } & RequestBase)
  | ({ readonly type: "session.kill"; readonly id?: string } & RequestBase)
  | ({ readonly type: "session.list" } & RequestBase);
