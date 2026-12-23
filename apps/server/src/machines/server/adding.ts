/** Adding a machine: from a Corvi that is linked already, which sets its own machine up when asked, or
 * with a command that is run there. Either way the machine redeems a code, and the code carries which
 * workspaces may use it, so a machine that is added is never one that nobody may use. */
import { Effect } from "effect";

import { makeCorviClient, type ClientError, type CorviClient } from "@corvi/client";
import { isDeviceActive } from "@corvi/configuration/devices";
import { BadRequestError } from "@corvi/contracts/errors";
import type {
  AddableMachinesDto,
  AddLinkedMachineDto,
  AddMachineCommandDto,
  LinkedMachineDto,
  MachineCommandResponseDto,
} from "@corvi/contracts/machines";
import type { RemoteWorkspaceDto } from "@corvi/contracts/config";
import { WorkerId } from "@corvi/contracts/runners";

import { runtimeConfig, runtimeRemoteAccessStatus } from "../../capabilities/runtime.ts";
import { parseHttpUrl } from "../../capabilities/url.ts";
import { createPairingCode, revokeDevice } from "../../devices/server/index.ts";
import { tailscaleStatus } from "../../tailscale/server/index.ts";
import { outbound } from "../../workspace/server/pairRemote.ts";
import { workspaces } from "../../workspace/server/index.ts";
import { forgetMachine, setMachineWorkspaces } from "./settings.ts";

/** A list is not held up by a machine that sleeps. */
const ASK_MS = 4_000;
/** The other Corvi pairs and starts a program before it answers. */
const SET_UP_MS = 90_000;

const clientOf = (remote: RemoteWorkspaceDto, timeoutMs: number): CorviClient =>
  makeCorviClient({
    baseUrl: remote.url.replace(/\/+$/, ""),
    fetch: outbound(remote.token, undefined, timeoutMs),
  });

/** Where another machine reaches this server: where the page is open, when it says so, or else what is
 * published. That is asked for only while this server listens for it: another Corvi on this machine may
 * hold the published port. */
const addressForOthers = (given: string | undefined): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (given !== undefined && parseHttpUrl(given) !== undefined) return given.replace(/\/+$/, "");
    if (!runtimeRemoteAccessStatus().listening) return undefined;
    return (yield* tailscaleStatus()).publishedUrl?.replace(/\/+$/, "");
  });

const NO_ADDRESS = "no other machine can reach this Corvi yet: turn remote access on";

const problemOf = (error: unknown): string => {
  const { status, message } = error as Partial<ClientError>;
  if (status === 404) return "Its Corvi is older than this one: update it there.";
  if (status === 401 || status === 403) return "Its Corvi does not let this one in any more: link it again.";
  return message ?? String(error);
};

/** The linked servers, each once, by the first workspace that is on it. */
const linkedServers = (): readonly {
  readonly id: string;
  readonly name: string;
  readonly remote: RemoteWorkspaceDto;
}[] => {
  const seen = new Set<string>();
  return workspaces().flatMap(({ id, name, remote }) => {
    if (remote === undefined || seen.has(remote.url)) return [];
    seen.add(remote.url);
    return [{ id, name, remote }];
  });
};

const askLinked = ({
  id,
  name,
  remote,
}: ReturnType<typeof linkedServers>[number]): Effect.Effect<LinkedMachineDto> => {
  const client = clientOf(remote, ASK_MS);
  const base = { workspace: id, name, url: remote.url };
  return Effect.tryPromise(() => Promise.all([client.machines.serving(), client.settings.read()])).pipe(
    Effect.map(([serving, { machineName }]) => {
      const added = runtimeConfig().devices.some(
        (device) => device.id === serving.id && device.role === "worker" && isDeviceActive(device),
      );
      return {
        ...base,
        name: machineName,
        added,
        ...(added || serving.url === undefined
          ? {}
          : { problem: `It runs sessions for ${serving.url}: stop that on its own Machines page first.` }),
      };
    }),
    Effect.catch((error) => Effect.succeed({ ...base, added: false, problem: problemOf(error.cause) })),
  );
};

export const addableMachines = (given: string | undefined): Effect.Effect<AddableMachinesDto> =>
  Effect.gen(function* () {
    const [linked, address] = yield* Effect.all(
      [Effect.forEach(linkedServers(), askLinked, { concurrency: "unbounded" }), addressForOthers(given)],
      { concurrency: "unbounded" },
    );
    return { linked, ...(address === undefined ? {} : { address }) };
  });

const knownWorkspaces = (chosen: readonly string[]): Effect.Effect<void, BadRequestError> => {
  const unknown = chosen.find(
    (id) => !workspaces().some((workspace) => workspace.id === id && workspace.remote === undefined),
  );
  return unknown === undefined
    ? Effect.void
    : Effect.fail(new BadRequestError({ message: `there is no workspace "${unknown}" on this server` }));
};

/** A code whose machine these workspaces may use from the moment it is paired. */
const codeFor = (
  chosen: readonly string[],
  onPaired: (id: string) => void = () => undefined,
): ReturnType<typeof createPairingCode> =>
  createPairingCode("worker", ({ id }) => {
    onPaired(id);
    return setMachineWorkspaces(id, chosen).pipe(
      Effect.catch((error) =>
        Effect.sync(() => console.error(`who may use the machine ${id} was not kept: ${error.message}`)),
      ),
    );
  });

export const machineCommand = ({
  workspaces: chosen,
  address: given,
}: AddMachineCommandDto): Effect.Effect<MachineCommandResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    yield* knownWorkspaces(chosen);
    const address = yield* addressForOthers(given);
    if (address === undefined) return yield* new BadRequestError({ message: NO_ADDRESS });
    const { code, expiresAt } = yield* codeFor(chosen);
    return { command: `corvi machine join ${address} ${code}`, expiresAt };
  });

export const addLinkedMachine = ({
  linked,
  workspaces: chosen,
  address: given,
}: AddLinkedMachineDto): Effect.Effect<void, BadRequestError> =>
  Effect.gen(function* () {
    yield* knownWorkspaces(chosen);
    const remote = workspaces().find((one) => one.id === linked)?.remote;
    if (remote === undefined)
      return yield* new BadRequestError({ message: `there is no linked workspace "${linked}"` });
    const address = yield* addressForOthers(given);
    if (address === undefined) return yield* new BadRequestError({ message: NO_ADDRESS });
    let paired: string | undefined;
    const { code } = yield* codeFor(chosen, (id) => (paired = id));
    const client = clientOf(remote, SET_UP_MS);
    yield* Effect.tryPromise(() => client.machines.serve({ url: address, code })).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          // It paired and then could not go on: it would be a machine that never connects.
          if (paired !== undefined) yield* removePaired(paired);
          return yield* new BadRequestError({ message: problemOf(error.cause) });
        }),
      ),
    );
  });

const removePaired = (id: string): Effect.Effect<void> =>
  revokeDevice(id).pipe(
    Effect.flatMap((device) => forgetMachine({ id: WorkerId.make(device.id), name: device.name })),
    Effect.ignore,
  );
