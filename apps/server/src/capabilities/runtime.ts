import { Context, Effect, Layer } from "effect";

import { defaultCache, type CacheStore } from "./cache.ts";
import type { Config } from "@corvi/configuration/config";
import type { RemoteAccessStatusDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { NotFoundError } from "@corvi/contracts/errors";
import { DEFAULT_GATEWAY_TIMEOUTS, type GatewayTimeouts } from "../gateway/server/timeouts.ts";
import type { RemoteObservation } from "../remote-events/model.ts";
import { readConfig } from "../workspace/server/config.ts";
import { createRedeemLimiter, type RedeemLimiter } from "../devices/server/rate-limit.ts";

/**
 * The process's runtime services: constructed once by the server entrypoint (or overridden in
 * tests) and exposed both as an Effect `Context.Service` (`ServerRuntime`) and through narrow
 * read accessors. Configuration updates swap an immutable `Config` snapshot rather than mutating
 * a shared object in place.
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
};

/** Effect service tag for the server runtime snapshot. */
export class ServerRuntime extends Context.Service<ServerRuntime, Runtime>()("corvi/ServerRuntime") {}

/** Build a fresh default runtime snapshot (reading config lazily on call, never on import). */
export const createRuntime = (overrides: Partial<Runtime> = {}): Runtime => ({
  cache: defaultCache,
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
  ...overrides,
});

let current: Runtime | undefined;

const runtime = (): Runtime => (current ??= createRuntime());

/** Layer providing the active `ServerRuntime` snapshot lazily per construction. */
export const ServerRuntimeLive: Layer.Layer<ServerRuntime> = Layer.effect(
  ServerRuntime,
  Effect.sync(runtime),
);

/** Install (or replace parts of) the active runtime snapshot. */
export const setRuntime = (next: Partial<Runtime>): void => {
  current = { ...runtime(), ...next };
};

/** Drop the installed runtime; the next read constructs a fresh one. */
export const resetRuntime = (): void => {
  current = undefined;
};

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
  current = { ...runtime(), remoteAccessStatus: status };
};

/** The port Corvi last published through `tailscale serve`, or undefined. */
export const runtimeTailscalePublishedPort = (): number | undefined => runtime().tailscalePublishedPort;

/** Record (or clear, with `undefined`) the port Corvi published. */
export const setTailscalePublishedPort = (port: number | undefined): void => {
  current = { ...runtime(), tailscalePublishedPort: port };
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
  setRuntime({ config: next });
  return next;
};

/** The same snapshot reload as an Effect, for the settings write path. */
export const reloadConfig: Effect.Effect<Config> = Effect.sync(reloadConfigSync);
