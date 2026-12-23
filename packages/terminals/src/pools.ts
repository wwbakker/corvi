/**
 * What a session holds of the pool it is in. Pure: the server reads the sessions and acts on the
 * answer. Which pool that is, and whether more may start in it, is `./machines.ts`.
 */
import type { PoolSessionKind } from "@corvi/contracts/pools";
import type { PlacementDto } from "@corvi/contracts/runners";

/** What was read about one live session. */
export type SessionFacts = {
  readonly kind: PoolSessionKind;
  readonly placement: PlacementDto;
  /** An agent on a turn, a run that has not ended, or a shell with a command in front of it. */
  readonly working: boolean;
  /** An agent on a turn that only waits for its subagents (`corvi subagent await`). */
  readonly awaiting?: boolean;
  /** It was opened, or this server started, too recently for its agent to have said anything. */
  readonly unheard?: boolean;
  /** When its agent was last seen working, while the server remembers it. */
  readonly lastWorkingAt?: number;
};

/** The slots a session holds. */
export type SlotsHeld = {
  readonly total: boolean;
  readonly active: boolean;
  /** While only the cooldown holds the active slot: when that ends. */
  readonly coolingUntil?: number;
};

const NOTHING: SlotsHeld = { total: false, active: false };

/** The slots one session holds. An idle shell on a worker's host holds none; in a container it still
 * holds the container. An agent that stops working keeps its active slot for `cooldownMs`, so an
 * answer typed straight away does not find another run started in between. */
export const slotsOf = (session: SessionFacts, now: number, cooldownMs: number): SlotsHeld => {
  if (session.kind === "shell" && !session.working)
    return session.placement.backend === "container" ? { total: true, active: false } : NOTHING;
  if (session.kind === "shell" || session.kind === "run") return { total: true, active: session.working };
  if (session.awaiting === true) return { total: true, active: false };
  if (session.working || session.unheard === true) return { total: true, active: true };
  const coolingUntil = session.lastWorkingAt === undefined ? now : session.lastWorkingAt + cooldownMs;
  return now < coolingUntil ? { total: true, active: true, coolingUntil } : { total: true, active: false };
};

/** How many slots of a pool are held. */
export type PoolLoad = { readonly active: number; readonly total: number };

export const loadOf = (held: readonly SlotsHeld[]): PoolLoad => ({
  active: held.filter((one) => one.active).length,
  total: held.filter((one) => one.total).length,
});
