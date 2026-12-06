import { Effect, type Scope } from "effect";

import { createCache, type CacheStore } from "./cache.ts";
import type { Config } from "@corvi/configuration/config";
import type { RemoteAccessStatusDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { NotFoundError } from "@corvi/contracts/errors";
import { DEFAULT_GATEWAY_TIMEOUTS, type GatewayTimeouts } from "../gateway/server/timeouts.ts";
import type { RemoteObservation } from "../remote-events/model.ts";
import { readConfig } from "../workspace/server/config.ts";
import { createRedeemLimiter, type RedeemLimiter } from "../devices/server/rate-limit.ts";
import type { ExtensionDirs } from "@corvi/agents/node";

/** Where Corvi's global agent extensions are installed, and the checkout the app runs from: what
 * a subagent start checks before it relies on agy's or opencode's plugin, and what a change's
 * completion repoints a link at before it removes the worktree the link points into. */
export type AgentExtensions = {
  readonly dirs: ExtensionDirs;
  readonly appRoot: string;
  /** Whether this process may repoint the links: only the installed app owns them. A development
   * instance only reads them, and reports a link it would leave dangling. */
  readonly repoint: boolean;
};

/**
 * The process's runtime services: constructed once by the server entrypoint and installed for the
 * lifetime of its application scope (`installRuntime`), then read through narrow accessors.
 * Configuration updates swap an immutable `Config` snapshot rather than mutating a shared object
 * in place; the installed value has exactly one owner, this module, and one lifetime, the scope
 * that installed it.
 */
export type Runtime = {
  readonly cache: CacheStore;
  readonly config: Config;
  /** The pairing-redeem rate limiter this process owns. */
  readonly redeemLimiter: RedeemLimiter;
  /** Whether the external listener is actually running; the settings page reads it. */
  readonly remoteAccessStatus: RemoteAccessStatusDto;
  /** The loopback port Corvi actually published through `tailscale serve`, when it did. */
  readonly tailscalePublishedPort: number | undefined;
  /** Bring the external listener in line with the current config. */
  readonly reconcileRemoteAccess: () => Effect.Effect<void>;
  /** Bring the remote-event subscriptions in line with the current config. */
  readonly reconcileRemoteEvents: () => Effect.Effect<void>;
  /** The availability owner's current map. */
  readonly remoteAvailabilitySnapshot: () => RemoteAvailabilitySnapshotDto;
  /** Ask the availability owner for an immediate coordinated health check of one source. */
  readonly remoteAvailabilityRetry: (
    source: string,
  ) => Effect.Effect<RemoteAvailabilitySnapshotDto, NotFoundError>;
  /** A transport-level observation from the gateway: at most a request for a recheck. */
  readonly remoteAvailabilityObserve: (source: string, observation: RemoteObservation) => void;
  /** The gateway's bounded waits. */
  readonly gatewayTimeouts: GatewayTimeouts;
  /** The global agent extensions, when this process manages them: the server entrypoint names
   * them; a test runtime names none, so no check reads or repoints the user's real plugins. */
  readonly agentExtensions: AgentExtensions | undefined;
};

/** Build a runtime from the config file as written, with `overrides` (reads config on call, never on import). */
export const createRuntime = (overrides: Partial<Runtime> = {}): Runtime => ({
  cache: createCache(),
  config: readConfig(),
  redeemLimiter: createRedeemLimiter(),
  remoteAccessStatus: { enabled: false, listening: false },
  tailscalePublishedPort: undefined,
  reconcileRemoteAccess: () => Effect.void,
  reconcileRemoteEvents: () => Effect.void,
  remoteAvailabilitySnapshot: () => ({ instance: "unstarted", revision: 0, availability: [] }),
  remoteAvailabilityRetry: (source) =>
    Effect.fail(new NotFoundError({ message: `no such remote workspace: ${source}` })),
  remoteAvailabilityObserve: () => undefined,
  gatewayTimeouts: DEFAULT_GATEWAY_TIMEOUTS,
  agentExtensions: undefined,
  ...overrides,
});

let installed: Runtime | undefined;

/**
 * The installed runtime. There is no implicit default: the server entrypoint installs the one it
 * built (and the test preload installs one for the test process), so a missing install is a
 * programming error, never a silent read of the real config file.
 */
const runtime = (): Runtime => {
  if (installed === undefined) throw new Error("the server runtime has not been installed");
  return installed;
};

/**
 * Install `next` for the lifetime of the surrounding scope; closing the scope restores whatever
 * was installed before. The entrypoint installs once in its application scope; a test installs a
 * variant for one body with `Effect.scoped`.
 */
export const installRuntime = (next: Runtime): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = installed;
      installed = next;
      return previous;
    }),
    (previous) =>
      Effect.sync(() => {
        installed = previous;
      }),
  ).pipe(Effect.asVoid);

/** The installed runtime with `overrides` applied: what a scoped variant starts from. */
export const currentRuntimeWith = (overrides: Partial<Runtime>): Runtime => ({ ...runtime(), ...overrides });

/** The runtime's cache. */
export const runtimeCache = (): CacheStore => runtime().cache;

/** The runtime's current immutable config snapshot. */
export const runtimeConfig = (): Config => runtime().config;

/** The runtime's pairing-redeem limiter. */
export const runtimeRedeemLimiter = (): RedeemLimiter => runtime().redeemLimiter;

/** Whether the external listener is running, for the settings page. */
export const runtimeRemoteAccessStatus = (): RemoteAccessStatusDto => runtime().remoteAccessStatus;

/** Record the result of the external listener's bind attempt. */
export const setRemoteAccessStatus = (status: RemoteAccessStatusDto): void => {
  installed = { ...runtime(), remoteAccessStatus: status };
};

/** The port Corvi last published through `tailscale serve`, or undefined. */
export const runtimeTailscalePublishedPort = (): number | undefined => runtime().tailscalePublishedPort;

/** Record (or clear, with `undefined`) the port Corvi published. */
export const setTailscalePublishedPort = (port: number | undefined): void => {
  installed = { ...runtime(), tailscalePublishedPort: port };
};

/** Bring the external listener in line with the config. */
export const runtimeReconcileRemoteAccess = (): Effect.Effect<void> => runtime().reconcileRemoteAccess();

/** Bring the remote-event subscriptions in line with the config. */
export const runtimeReconcileRemoteEvents = (): Effect.Effect<void> => runtime().reconcileRemoteEvents();

/** The availability owner's current map, for the snapshot route. */
export const runtimeRemoteAvailabilitySnapshot = (): RemoteAvailabilitySnapshotDto =>
  runtime().remoteAvailabilitySnapshot();

/** Ask for an immediate coordinated health check of one source, for the retry route. */
export const runtimeRemoteAvailabilityRetry = (
  source: string,
): Effect.Effect<RemoteAvailabilitySnapshotDto, NotFoundError> => runtime().remoteAvailabilityRetry(source);

/** Report a transport-level observation from the gateway. It may at most request a recheck. */
export const runtimeRemoteAvailabilityObserve = (source: string, observation: RemoteObservation): void =>
  runtime().remoteAvailabilityObserve(source, observation);

/** The gateway's bounded waits, built by the entrypoint. */
export const runtimeGatewayTimeouts = (): GatewayTimeouts => runtime().gatewayTimeouts;

/** Reload configuration from disk into a fresh immutable snapshot. */
export const reloadConfigSync = (): Config => {
  const next = readConfig();
  installed = { ...runtime(), config: next };
  return next;
};

/** The same snapshot reload as an Effect, for the settings write path. */
export const reloadConfig: Effect.Effect<Config> = Effect.sync(reloadConfigSync);

/** The global agent extensions this process manages, or undefined when it manages none. */
export const runtimeAgentExtensions = (): AgentExtensions | undefined => runtime().agentExtensions;
