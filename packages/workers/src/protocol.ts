/**
 * The terminal host's wire protocol: the version, the shared shapes, and the pure parsing of a
 * client request. Keeping the request grammar here — separate from the socket I/O in `host.ts` —
 * is what makes it unit-testable and keeps `host.ts` about sessions, not JSON.
 *
 * Every request is one newline-delimited JSON object. `requestId` is optional and echoed on the
 * reply, so a client can match replies by id rather than by type order.
 */
export const PROTOCOL = 2;

/** The last protocol whose `session.open` took `env`, the whole environment, where this one takes
 * `environment`. A client that adopted such a host sends it `env` (`host-client.ts`). */
export const PROTOCOL_WITH_ENV = 1;

/** The `code` of the error a host answers for a backend it does not have. */
export const BACKEND_UNAVAILABLE = "backend-unavailable";

/** How a session runs on its worker. A copy of `@corvi/contracts/runners`' `BackendKind`: the host
 * imports no other workspace package. */
export type Backend = "host" | "container";

export const isBackend = (value: unknown): value is Backend => value === "host" || value === "container";

/** A session's environment as its opener states it. With `inherit`, `set` and `unset` are laid
 * over the worker's own environment, for an opener that does not know the machine; without, `set`
 * is the whole environment, for one that does. */
export type SessionEnvironment = {
  readonly inherit: boolean;
  readonly set: Readonly<Record<string, string>>;
  readonly unset?: readonly string[];
};

/** What a worker says about itself beyond its ownership record: the labels a placement can select
 * it by, the backends it can run a session on, and the container runtime behind `container`. */
export type WorkerFacts = {
  readonly labels: Readonly<Record<string, string>>;
  readonly backends: readonly Backend[];
  readonly runtime?: string;
};

/** An image the worker's runtime built for a Containerfile (`corvi-environment:<hash>`): what
 * `images.list` answers with. Sizes and times are the runtime's own words. */
export type EnvironmentImage = {
  readonly tag: string;
  readonly size: string;
  readonly created: string;
  /** Whether a container, running or not, was made from it: the runtime keeps it then. */
  readonly inUse: boolean;
};

/** A directory or file of the worker's, as a container sees it. */
export type ContainerMount = {
  readonly source: string;
  readonly target: string;
  readonly readOnly?: boolean;
};

/** The container a `container` session runs in, stated whole by its opener: the worker adds
 * nothing of its own to it. Paths are the worker's. */
export type SessionContainer = {
  /** An image the runtime has or can pull. */
  readonly image?: string;
  /** Or a Containerfile to build one from. */
  readonly containerfile?: string;
  /** The directory that build sees (what `COPY` reads from): the Containerfile's own when absent. */
  readonly context?: string;
  readonly mounts: readonly ContainerMount[];
  /** Ports the container publishes on the worker's loopback, under their own numbers. */
  readonly ports?: readonly number[];
  /** Corvi's API for the session: the worker listens on `socket` (a path inside a mount) and
   * forwards every connection to `target`, a `host:port` only the worker can reach. */
  readonly api?: { readonly socket: string; readonly target: string };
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
  readonly node: string | undefined;
  readonly electron: string | undefined;
  readonly bun: string | undefined;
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

type RequestBase = { readonly requestId?: number };

export type HostRequest =
  | ({ readonly type: "hello"; readonly token?: string } & RequestBase)
  | ({ readonly type: "host.info" } & RequestBase)
  | ({ readonly type: "host.shutdown" } & RequestBase)
  /** Where Corvi's API is now (`host:port`), for every session's API socket: a server that
   * restarted listens somewhere else, and its sessions outlived it. */
  | ({ readonly type: "host.api"; readonly target: string } & RequestBase)
  | ({
      readonly type: "session.open";
      readonly id: string;
      readonly cwd?: string;
      readonly command?: readonly string[];
      readonly cols?: number;
      readonly rows?: number;
      readonly environment?: SessionEnvironment;
      /** Absent means `host`. */
      readonly backend?: Backend;
      /** What a `container` session runs in; required with that backend. */
      readonly container?: SessionContainer;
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
  | ({ readonly type: "session.list" } & RequestBase)
  /** The images its runtime built for Containerfiles, and removing some of them. */
  | ({ readonly type: "images.list" } & RequestBase)
  | ({ readonly type: "images.remove"; readonly tags: readonly string[] } & RequestBase);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? [...(value as string[])]
    : undefined;

/** A string-to-string map for an environment's `set` and for `metadata`: a non-string value drops the field. */
const asStringMap = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined;
  const map: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") return undefined;
    map[key] = entry;
  }
  return map;
};

/** `environment`: a boolean `inherit` and a string map `set`; anything else drops the field, as a
 * malformed `unset` does. */
const asEnvironment = (value: unknown): SessionEnvironment | undefined => {
  if (!isRecord(value) || typeof value.inherit !== "boolean") return undefined;
  const set = asStringMap(value.set);
  if (set === undefined) return undefined;
  if (value.unset === undefined) return { inherit: value.inherit, set };
  const unset = asStringArray(value.unset);
  return unset === undefined ? undefined : { inherit: value.inherit, set, unset };
};

const asMount = (value: unknown): ContainerMount | undefined => {
  if (!isRecord(value)) return undefined;
  const source = asString(value.source);
  const target = asString(value.target);
  if (source === undefined || target === undefined) return undefined;
  if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") return undefined;
  return { source, target, ...(value.readOnly === true ? { readOnly: true } : {}) };
};

/** `container`: every field read strictly, because a mount or a port that was dropped quietly
 * would start a session in another container than the one asked for. */
const asContainer = (value: unknown): SessionContainer | undefined => {
  if (!isRecord(value) || !Array.isArray(value.mounts)) return undefined;
  const mounts = value.mounts.map(asMount);
  if (mounts.some((mount) => mount === undefined)) return undefined;
  const image = asString(value.image);
  const containerfile = asString(value.containerfile);
  const context = asString(value.context);
  if (
    (value.image !== undefined && image === undefined) ||
    (image === undefined) === (containerfile === undefined) ||
    (value.context !== undefined && (context === undefined || containerfile === undefined))
  )
    return undefined;
  let ports: number[] | undefined;
  if (value.ports !== undefined) {
    if (!Array.isArray(value.ports)) return undefined;
    ports = [];
    for (const port of value.ports) {
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
      ports.push(port);
    }
  }
  let api: SessionContainer["api"];
  if (value.api !== undefined) {
    if (!isRecord(value.api)) return undefined;
    const socket = asString(value.api.socket);
    const target = asString(value.api.target);
    if (socket === undefined || target === undefined) return undefined;
    api = { socket, target };
  }
  return {
    ...(image !== undefined ? { image } : {}),
    ...(containerfile !== undefined ? { containerfile } : {}),
    ...(context !== undefined ? { context } : {}),
    mounts: mounts as ContainerMount[],
    ...(ports !== undefined ? { ports } : {}),
    ...(api !== undefined ? { api } : {}),
  };
};

/** `requestId`, present only when the client sent a finite number. */
const requestIdOf = (value: Record<string, unknown>): RequestBase => {
  const requestId = asNumber(value.requestId);
  return requestId === undefined ? {} : { requestId };
};

const optional = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value === undefined ? {} : ({ [key]: value } as { [P in K]: V });

/** The `type` of a candidate request, for an error reply to an unparseable message. */
export const requestTypeOf = (value: unknown): string =>
  isRecord(value) && typeof value.type === "string" ? value.type : "unknown";

/** The `requestId` of a candidate request, so an error reply can still be correlated. */
export const requestIdFrom = (value: unknown): number | undefined =>
  isRecord(value) ? asNumber(value.requestId) : undefined;

/** Parse one raw client message. `undefined` means the shape is unknown or malformed; the host
 * answers an error rather than guessing. */
export const parseRequest = (value: unknown): HostRequest | undefined => {
  if (!isRecord(value) || typeof value.type !== "string") return undefined;
  const base = requestIdOf(value);
  switch (value.type) {
    case "hello":
      return { type: "hello", ...optional("token", asString(value.token)), ...base };
    case "host.info":
      return { type: "host.info", ...base };
    case "host.shutdown":
      return { type: "host.shutdown", ...base };
    case "host.api": {
      const target = asString(value.target);
      return target === undefined || target === "" ? undefined : { type: "host.api", target, ...base };
    }
    case "session.open": {
      const id = asString(value.id);
      if (id === undefined) return undefined;
      // A stated environment or backend this host cannot read is refused, never opened without it:
      // the session would run with the worker's own environment, or on another backend.
      const environment = asEnvironment(value.environment);
      if (value.environment !== undefined && environment === undefined) return undefined;
      if (value.backend !== undefined && !isBackend(value.backend)) return undefined;
      const container = value.container === undefined ? undefined : asContainer(value.container);
      if (value.container !== undefined && container === undefined) return undefined;
      return {
        type: "session.open",
        id,
        ...optional("cwd", asString(value.cwd)),
        ...optional("command", asStringArray(value.command)),
        ...optional("cols", asNumber(value.cols)),
        ...optional("rows", asNumber(value.rows)),
        ...optional("environment", environment),
        ...optional("backend", isBackend(value.backend) ? value.backend : undefined),
        ...optional("container", container),
        ...optional("metadata", asStringMap(value.metadata)),
        ...base,
      };
    }
    case "session.attach": {
      const id = asString(value.id);
      if (id === undefined) return undefined;
      return { type: "session.attach", id, ...optional("since", asNumber(value.since)), ...base };
    }
    case "session.detach":
      return { type: "session.detach", ...optional("id", asString(value.id)), ...base };
    case "session.write":
      return {
        type: "session.write",
        ...optional("id", asString(value.id)),
        ...optional("data", asString(value.data)),
        ...base,
      };
    case "session.resize":
      return {
        type: "session.resize",
        ...optional("id", asString(value.id)),
        ...optional("cols", asNumber(value.cols)),
        ...optional("rows", asNumber(value.rows)),
        ...base,
      };
    case "session.kill":
      return { type: "session.kill", ...optional("id", asString(value.id)), ...base };
    case "session.list":
      return { type: "session.list", ...base };
    case "images.list":
      return { type: "images.list", ...base };
    case "images.remove": {
      // Every tag a string: a request that names something else names nothing to remove.
      if (!Array.isArray(value.tags) || value.tags.some((tag) => typeof tag !== "string")) return undefined;
      return { type: "images.remove", tags: value.tags as string[], ...base };
    }
    default:
      return undefined;
  }
};
