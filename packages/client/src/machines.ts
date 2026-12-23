/** The machines a server runs sessions on: their pools, what holds them, and what waits. */
import {
  AddableMachines,
  MachineCommandResponse,
  MachinesResponse,
  ServedCorvi,
  type AddableMachinesDto,
  type AddLinkedMachineDto,
  type AddMachineCommandDto,
  type MachineCommandResponseDto,
  type MachinePoolDto,
  type MachinesResponseDto,
  type ServeCorviDto,
  type ServedCorviDto,
} from "@corvi/contracts/machines";
import type { QueuedWorkRefDto } from "@corvi/contracts/pools";
import { GiveUpWorkerResponse } from "@corvi/contracts/runners";

import { request, type RequestOptions, type Send } from "./transport.ts";

/** What changes something answers the machines as they are after it. */
export interface MachinesApi {
  readonly list: (options?: RequestOptions) => Promise<MachinesResponseDto>;
  /** Start something that waits, whatever its pool holds. */
  readonly startNow: (ref: QueuedWorkRefDto) => Promise<MachinesResponseDto>;
  /** Take something out of the queue. */
  readonly drop: (ref: QueuedWorkRefDto) => Promise<MachinesResponseDto>;
  /** Set a machine's pools, all of them, in order. */
  readonly setPools: (id: string, pools: readonly MachinePoolDto[]) => Promise<MachinesResponseDto>;
  /** Set every workspace that may use a machine. */
  readonly setWorkspaces: (id: string, workspaces: readonly string[]) => Promise<MachinesResponseDto>;
  /** Give up a machine that will not return; answers the changes that go on from the server's copy. */
  readonly giveUp: (id: string, options?: RequestOptions) => Promise<readonly string[]>;
  /** The machines of linked Corvis, and the address another machine reaches this server at. `address`
   * is where the page is open, when that is one. */
  readonly addable: (address?: string, options?: RequestOptions) => Promise<AddableMachinesDto>;
  readonly addLinked: (machine: AddLinkedMachineDto) => Promise<MachinesResponseDto>;
  /** A command for a machine without a linked Corvi: it adds the one it is run on. */
  readonly addCommand: (wanted: AddMachineCommandDto) => Promise<MachineCommandResponseDto>;
  /** Whom the server's machine runs sessions for. */
  readonly serving: (options?: RequestOptions) => Promise<ServedCorviDto>;
  /** Have the server's machine run sessions for another Corvi, from now on. */
  readonly serve: (corvi: ServeCorviDto, options?: RequestOptions) => Promise<ServedCorviDto>;
  readonly stopServing: () => Promise<ServedCorviDto>;
}

export const makeMachinesApi = (send: Send): MachinesApi => {
  const at = (id: string, what: string): string => `/machines/${encodeURIComponent(id)}/${what}`;
  const queue = (what: string, { kind, change, id }: QueuedWorkRefDto): Promise<MachinesResponseDto> =>
    request(send, "POST", `/machines/queue/${what}`, MachinesResponse, { body: { kind, change, id } });
  return {
    list: (options) => request(send, "GET", "/machines", MachinesResponse, options),
    startNow: (ref) => queue("start-now", ref),
    drop: (ref) => queue("drop", ref),
    setPools: (id, pools) => request(send, "PUT", at(id, "pools"), MachinesResponse, { body: { pools } }),
    setWorkspaces: (id, workspaces) =>
      request(send, "PUT", at(id, "workspaces"), MachinesResponse, { body: { workspaces } }),
    giveUp: async (id, options) =>
      (await request(send, "POST", at(id, "give-up"), GiveUpWorkerResponse, options)).changes,
    addable: (address, options) =>
      request(
        send,
        "GET",
        `/machines/addable${address === undefined ? "" : `?address=${encodeURIComponent(address)}`}`,
        AddableMachines,
        options,
      ),
    addLinked: (machine) => request(send, "POST", "/machines/linked", MachinesResponse, { body: machine }),
    addCommand: (wanted) =>
      request(send, "POST", "/machines/command", MachineCommandResponse, { body: wanted }),
    serving: (options) => request(send, "GET", "/worker-service", ServedCorvi, options),
    serve: (corvi, options) =>
      request(send, "POST", "/worker-service", ServedCorvi, { body: corvi, ...options }),
    stopServing: () => request(send, "DELETE", "/worker-service", ServedCorvi),
  };
};
