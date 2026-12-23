/** The machines a server runs sessions on, and the pools each has: how much may run there at once,
 * whatever workspace it is for. Which pools a workspace may use is a setting of the workspace. */
import { Schema } from "effect";

import { PairingCodeSchema } from "./devices.ts";
import { PoolLimit, PoolStatus, QueuedWork } from "./pools.ts";
import { LOCAL_WORKER, WorkerInfo } from "./runners.ts";

/** One pool of a machine. A limit that is absent is no limit. */
export const MachinePool = Schema.Struct({
  /** What it is called on its machine: no `/`, which parts it from the machine in a reference. */
  name: Schema.String.pipe(Schema.check(Schema.isPattern(/^[^/\s](?:[^/]*[^/\s])?$/))),
  /** How many of its sessions may work at the same time. */
  active: Schema.optional(PoolLimit),
  /** How many of its sessions may live at the same time, working or waiting. */
  total: Schema.optional(PoolLimit),
});
export type MachinePoolDto = typeof MachinePool.Type;

/** What is kept of one machine. */
export const MachineSettings = Schema.Struct({ pools: Schema.Array(MachinePool) });
export type MachineSettingsDto = typeof MachineSettings.Type;

/** Every machine something is kept of, by its worker's id. One that is not in it has one pool,
 * without limits. */
export const MachinesSettings = Schema.Record(Schema.String, MachineSettings);
export type MachinesSettingsDto = typeof MachinesSettings.Type;

/** A pool as a setting, a change or a command names it: `<machine>/<pool>`, or `<machine>` alone for
 * its first. The machine is its worker's id or its name. */
export const PoolReference = Schema.String.pipe(Schema.check(Schema.isMinLength(1)));
export type PoolReferenceDto = typeof PoolReference.Type;

/** The machines and pools a workspace may use, in order: its new work runs in the first. */
export const RunsOn = Schema.mutable(Schema.Array(PoolReference));

/** What a workspace that says nothing may use: the server's own machine. */
export const DEFAULT_RUNS_ON: readonly string[] = [LOCAL_WORKER];

/** A machine as the page and the command line show it. */
export const MachineStatus = Schema.Struct({
  ...WorkerInfo.fields,
  pools: Schema.Array(PoolStatus),
});
export type MachineStatusDto = typeof MachineStatus.Type;

/** The machines of a server, its own first. */
export const MachinesResponse = Schema.Struct({
  machines: Schema.Array(MachineStatus),
  /** What waits in no pool, since where it runs cannot be told now: it says why. */
  unplaced: Schema.Array(QueuedWork),
  /** Why the sessions could not be counted; the pools then hold none, and nothing starts. */
  problem: Schema.optional(Schema.String),
  /** The address of the other Corvi this server's machine runs sessions for, when it does. */
  worksFor: Schema.optional(Schema.String),
});
export type MachinesResponseDto = typeof MachinesResponse.Type;

/** A machine's pools as they are to be, in order. */
export const SetMachinePools = Schema.Struct({ pools: Schema.Array(MachinePool) });

/** Every workspace that may use a machine, by id. */
export const SetMachineWorkspaces = Schema.Struct({ workspaces: Schema.Array(Schema.String) });

/** At least one: a machine that is added is for something. */
const SomeWorkspaces = Schema.Array(Schema.String).pipe(Schema.check(Schema.isMinLength(1)));

/** A machine whose Corvi is linked to this one: a workspace here is hosted there. */
export const LinkedMachine = Schema.Struct({
  /** The linked workspace it is reached through, by its id here. */
  workspace: Schema.String,
  name: Schema.String,
  url: Schema.String,
  /** It is one of this server's machines already. */
  added: Schema.Boolean,
  /** Why it cannot be added now, with what to do about it. */
  problem: Schema.optional(Schema.String),
});
export type LinkedMachineDto = typeof LinkedMachine.Type;

/** What a machine can be added from, and the address it would reach this server at. */
export const AddableMachines = Schema.Struct({
  linked: Schema.Array(LinkedMachine),
  /** Absent when no other machine can reach this server yet. */
  address: Schema.optional(Schema.String),
});
export type AddableMachinesDto = typeof AddableMachines.Type;

/** Use a linked Corvi's machine, for these workspaces. */
export const AddLinkedMachine = Schema.Struct({
  linked: Schema.String,
  workspaces: SomeWorkspaces,
  /** Where the page is open, when another machine can reach that. */
  address: Schema.optional(Schema.String),
});
export type AddLinkedMachineDto = typeof AddLinkedMachine.Type;

/** A command that adds the machine it is run on, for these workspaces. */
export const AddMachineCommand = Schema.Struct({
  workspaces: SomeWorkspaces,
  address: Schema.optional(Schema.String),
});
export type AddMachineCommandDto = typeof AddMachineCommand.Type;
export const MachineCommandResponse = Schema.Struct({ command: Schema.String, expiresAt: Schema.String });
export type MachineCommandResponseDto = typeof MachineCommandResponse.Type;

/** What another Corvi asks of this one's machine: to run sessions for the server at that address. No
 * command, path or environment: only where, and the code it is let in with. */
export const ServeCorvi = Schema.Struct({ url: Schema.String, code: PairingCodeSchema });
export type ServeCorviDto = typeof ServeCorvi.Type;

/** Whom this machine runs sessions for, and what that server knows it by. */
export const ServedCorvi = Schema.Struct({
  url: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
});
export type ServedCorviDto = typeof ServedCorvi.Type;
