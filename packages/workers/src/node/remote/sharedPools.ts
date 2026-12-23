/** The pools of one machine, for every Corvi that runs sessions on it: the machine's own, and one it was
 * added to. The machine keeps them, in one small file: what its pools are, and how much each Corvi holds in
 * them. A place is taken under a lock on that file, so two of them never both take the last one.
 *
 * Every Corvi counts its own sessions and says the whole count each time, so nothing has to be given back
 * and a wrong count is put right by the next. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, uptime } from "node:os";
import { join } from "node:path";

export type SharedPool = { readonly name: string; readonly active?: number; readonly total?: number };
export type PlacesHeld = { readonly active: number; readonly total: number };
/** By the pool's name. */
export type HeldByPool = Readonly<Record<string, PlacesHeld>>;

type Holder = { readonly at: number; readonly held: HeldByPool };
type Shared = {
  readonly pools?: readonly SharedPool[];
  readonly holders: Readonly<Record<string, Holder>>;
};

export type PoolsAsked = {
  /** All that this Corvi holds here now, what it is opening included. */
  readonly held: HeldByPool;
  /** Take one more place, working, in this pool, if it has room. */
  readonly take?: string;
  /** What the pools are to be from now on. */
  readonly pools?: readonly SharedPool[];
};
export type PoolsAnswered = {
  /** What the pools are; absent while nobody has said. */
  readonly pools?: readonly SharedPool[];
  /** What every other Corvi holds. */
  readonly others: HeldByPool;
  /** Whether the place that was asked for was given. */
  readonly taken: boolean;
};

/** A count nobody has put right for this long is not believed any more: that Corvi may be gone for good. */
const FORGET_MS = 24 * 60 * 60 * 1000;
/** A lock is held for one read and one write. */
const LOCK_STALE_MS = 5_000;
const LOCK_WAIT_MS = 2_000;

/** Beside the state of the Corvis themselves: it is the machine's. */
export const sharedPoolsDir = (): string =>
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "corvi-machine");

/** Who the machine's own Corvi is in the file. */
export const OWN_CORVI = "own";
/** Who the Corvi is that a state directory of `corvi-worker` serves. */
export const servedHolder = (servingState: string): string =>
  `served-${createHash("sha256").update(servingState).digest("hex").slice(0, 12)}`;

const none: PlacesHeld = { active: 0, total: 0 };
const plus = (one: PlacesHeld, other: PlacesHeld): PlacesHeld => ({
  active: one.active + other.active,
  total: one.total + other.total,
});

/** What is held in one of a machine's pools. What is in a pool that is not there any more counts in the
 * first, as a session does. */
export const heldIn = (pools: readonly SharedPool[], name: string, held: HeldByPool): PlacesHeld => {
  const known = new Set(pools.map((pool) => pool.name));
  return Object.entries(held)
    .filter(([in_]) => in_ === name || (name === pools[0]?.name && !known.has(in_)))
    .reduce((sum, [, places]) => plus(sum, places), none);
};

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const heldFrom = (value: unknown): HeldByPool =>
  Object.fromEntries(
    Object.entries(isObject(value) ? value : {}).flatMap(([name, places]) =>
      isObject(places) && isCount(places["active"]) && isCount(places["total"])
        ? [[name, { active: places["active"], total: places["total"] }] as const]
        : [],
    ),
  );

const poolsFrom = (value: unknown): readonly SharedPool[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const pools = value.filter(isObject).flatMap(({ name, active, total }) =>
    typeof name === "string" && name !== ""
      ? [
          {
            name,
            ...(isCount(active) && active > 0 ? { active } : {}),
            ...(isCount(total) && total > 0 ? { total } : {}),
          },
        ]
      : [],
  );
  return pools.length === 0 ? undefined : pools;
};

/** What a request over the wire asks. */
export const poolsAskedFrom = (value: unknown): PoolsAsked => {
  const asked = isObject(value) ? value : {};
  const pools = poolsFrom(asked["pools"]);
  return {
    held: heldFrom(asked["held"]),
    ...(typeof asked["take"] === "string" ? { take: asked["take"] } : {}),
    ...(pools === undefined ? {} : { pools }),
  };
};

const read = async (file: string): Promise<Shared> => {
  const text = await readFile(file, "utf8").catch(() => "{}");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Written whole or not at all: one that does not read was put there by hand.
    value = {};
  }
  const stored = isObject(value) ? value : {};
  const pools = poolsFrom(stored["pools"]);
  return {
    ...(pools === undefined ? {} : { pools }),
    holders: Object.fromEntries(
      Object.entries(isObject(stored["holders"]) ? stored["holders"] : {}).flatMap(([name, holder]) =>
        isObject(holder) && typeof holder["at"] === "number"
          ? [[name, { at: holder["at"], held: heldFrom(holder["held"]) }] as const]
          : [],
      ),
    ),
  };
};

const ageOf = (file: string): Promise<number | undefined> =>
  stat(file).then(
    ({ mtimeMs }) => Date.now() - mtimeMs,
    () => undefined,
  );
const isStale = async (file: string): Promise<boolean> => ((await ageOf(file)) ?? 0) > LOCK_STALE_MS;

/** Take away a lock that was left behind. One at a time, and looked at again when it is this one's turn:
 * another may have done it, and the lock that is there now is then held. */
const takeAway = async (lock: string): Promise<void> => {
  const mine = `${lock}.stale`;
  try {
    await (await open(mine, "wx")).close();
  } catch {
    if (await isStale(mine)) await rm(mine, { force: true });
    return;
  }
  try {
    if (await isStale(lock)) await rm(lock, { force: true });
  } finally {
    await rm(mine, { force: true });
  }
};

/** Alone with the file. A lock left by a program that ended in the middle is taken over. */
const locked = async <A>(dir: string, work: () => Promise<A>): Promise<A> => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "pools.lock");
  const mine = randomUUID();
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await writeFile(lock, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await isStale(lock)) await takeAway(lock);
      if (Date.now() > until) throw new Error(`${lock} is held by another program`, { cause: error });
      else await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  try {
    return await work();
  } finally {
    // One that took too long may have lost it to another.
    if ((await readFile(lock, "utf8").catch(() => "")) === mine) await rm(lock, { force: true });
  }
};

const changeShared = <A>(
  dir: string,
  change: (shared: Shared) => { readonly next: Shared; readonly answer: A },
): Promise<A> =>
  locked(dir, async () => {
    const file = join(dir, "pools.json");
    const { next, answer } = change(await read(file));
    const written = `${file}.${process.pid}`;
    await writeFile(written, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    await rename(written, file);
    return answer;
  });

/** Say what one Corvi holds on this machine, and hear what the pools are and what the others hold. */
export const sharePools = (
  holder: string,
  asked: PoolsAsked,
  options: { readonly dir?: string; readonly now?: number; readonly startedAt?: number } = {},
): Promise<PoolsAnswered> => {
  const now = options.now ?? Date.now();
  // Nothing that ran before the machine started runs now.
  const oldest = Math.max(now - FORGET_MS, options.startedAt ?? now - uptime() * 1000);
  return changeShared(options.dir ?? sharedPoolsDir(), (shared) => {
    const pools = asked.pools ?? shared.pools;
    const rest = Object.fromEntries(
      Object.entries(shared.holders).filter(([name, { at }]) => name !== holder && at >= oldest),
    );
    const others = Object.values(rest).reduce<Record<string, PlacesHeld>>((sum, { held }) => {
      for (const [name, places] of Object.entries(held)) sum[name] = plus(sum[name] ?? none, places);
      return sum;
    }, {});
    const { take } = asked;
    const pool = pools?.find(({ name }) => name === take) ?? pools?.[0];
    const now_ =
      pool === undefined || pools === undefined
        ? none
        : plus(heldIn(pools, pool.name, others), heldIn(pools, pool.name, asked.held));
    const taken =
      take !== undefined &&
      now_.active < (pool?.active ?? Infinity) &&
      now_.total < (pool?.total ?? Infinity);
    const held =
      taken && take !== undefined
        ? { ...asked.held, [take]: plus(asked.held[take] ?? none, { active: 1, total: 1 }) }
        : asked.held;
    return {
      next: { ...(pools === undefined ? {} : { pools }), holders: { ...rest, [holder]: { at: now, held } } },
      answer: { ...(pools === undefined ? {} : { pools }), others, taken },
    };
  });
};

/** A Corvi that has nothing to do with this machine any more holds nothing on it. */
export const forgetHolder = (holder: string, dir: string = sharedPoolsDir()): Promise<void> =>
  changeShared(dir, ({ holders, ...shared }) => {
    const { [holder]: _gone, ...rest } = holders;
    return { next: { ...shared, holders: rest }, answer: undefined };
  });
