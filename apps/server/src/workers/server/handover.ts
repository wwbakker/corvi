/**
 * Where a change's checkouts live, and moving them.
 *
 * A change's checkouts live on one worker at a time, their *home*: this machine (no entry here),
 * or a worker on another one. Every session of the change runs on the home. Moving is a
 * **handover**, always through the server: from a worker the checkouts are copied whole to the
 * server, and from the server to the worker a session was asked for on. Nothing is merged: one
 * place is written at a time, and the copy on the server is the last one handed over until the
 * checkouts come back.
 *
 * What travels is each clone as git sees it (tracked and untracked files and `.git`, never what
 * git ignores), and the change's own top-level files (its plan, its record) for the session to
 * read. Of those only `PLAN.md` comes back. An agent's state goes when one is opened there, and
 * comes back with the checkouts (`./agentState.ts`).
 *
 * Which changes are away is in `./homes.ts`, and on each checkout's spec in the change's record
 * (`home`).
 */
import { createHash } from "node:crypto";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect, Schedule } from "effect";

import type { Change } from "@corvi/changes/record";
import { isCloneCheckout } from "@corvi/contracts/changes";
import { LOCAL_WORKER, type WorkerId } from "@corvi/contracts/runners";
import {
  livingSessions,
  remoteWorkerFacts,
  remoteWorkers,
  workerConnected,
  workerFiles,
} from "@corvi/terminals/node/workers";
import {
  agentStateRoot,
  packedDirectory,
  receiveDirectory,
  type RemoteEntry,
  type RpcPeer,
} from "@corvi/workers/node/remote";

import { announce } from "../../capabilities/bus.ts";
import { changeDir, readChange, writeChange } from "../../change/server/index.ts";
import { changeOwner, ownerKey, sessionOwnerKey } from "../../terminals/server/owner.ts";
import { followLogins, removeAgentState, returnAgentState } from "./agentState.ts";
import { setHomeBringer } from "./homes.ts";
import { readHomes, remoteHomeOf, writeHomes, type RemoteHome } from "./homes.ts";
import { returnTries } from "./returnTries.ts";

/** How a move stands, for whoever watches it. */
export type HandoverProgress = {
  readonly change: string;
  readonly from: WorkerId;
  readonly to: WorkerId;
  readonly step: string;
};

const moving = new Map<string, HandoverProgress>();

/** The moves under way now. */
export const handoversNow = (): readonly HandoverProgress[] => [...moving.values()];

const say = (progress: HandoverProgress): void => {
  moving.set(progress.change, progress);
  announce("changes");
};

/** The directories of the change's clones, by their name in the change's directory. */
const cloneNames = (change: Change): string[] =>
  (change.checkouts ?? []).filter(isCloneCheckout).map((spec) => basename(spec.path));

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

const PLAN = "PLAN.md";

const writeHomeInRecord = (changeId: string, home: WorkerId | undefined): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const change = yield* readChange(changeId);
      if (change === null || change.checkouts === undefined) return;
      yield* writeChange({
        ...change,
        checkouts: change.checkouts.map((spec) => {
          const { home: _before, ...rest } = spec as typeof spec & { home?: string };
          return home === undefined || !isCloneCheckout(spec) ? rest : { ...rest, home };
        }),
      });
    }).pipe(Effect.catch(() => Effect.void)),
  );

const toWorker = async (change: Change, worker: WorkerId): Promise<void> => {
  const facts = remoteWorkerFacts(worker);
  const peer = workerFiles(worker);
  if (facts === undefined) throw new Error(`the worker ${worker} is not connected`);
  // As the file roots name it: where it really is.
  const serverDir = realpathSync(changeDir(change));
  const remoteDir = join(facts.root, change.id);
  const step = (text: string): void => say({ change: change.id, from: LOCAL_WORKER, to: worker, step: text });

  // The change's own files, for a session to read: one way, but for the plan.
  step("the change's files");
  const own = readdirSync(serverDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  // What an earlier stay left of them goes first: a plan given up there must not come back.
  const before = (await peer.call("fs.list", { path: remoteDir }).catch(() => [])) as RemoteEntry[];
  for (const entry of before)
    if (entry.kind === "file") await peer.call("fs.remove", { path: join(remoteDir, entry.name) });
  await peer.call(
    "archive.unpack",
    { dir: remoteDir, content: { kind: "files" } },
    { send: packedDirectory(serverDir, { kind: "files", names: own }) },
  );
  for (const name of cloneNames(change)) {
    step(name);
    await peer.call(
      "archive.unpack",
      { dir: join(remoteDir, name), content: { kind: "checkout" } },
      { send: packedDirectory(join(serverDir, name), { kind: "checkout" }) },
    );
  }
  const plan = await readFile(join(serverDir, PLAN), "utf8").catch(() => undefined);
  writeHomes({
    ...readHomes(),
    [change.id]: {
      worker,
      serverDir,
      ...(changeDir(change) === serverDir ? {} : { namedDir: changeDir(change) }),
      remoteDir,
      clones: cloneNames(change),
      ...(plan === undefined ? {} : { planSent: digest(plan) }),
    },
  });
  await writeHomeInRecord(change.id, worker);
};

/** Take the plan back. When both sides changed it since it was sent, the newer stays and the other
 * is kept beside it as `PLAN.conflict.md`. */
const returnPlan = async (peer: RpcPeer, home: RemoteHome): Promise<void> => {
  const there = (await peer.call("fs.stat", { path: join(home.remoteDir, PLAN) })) as {
    exists: boolean;
    modifiedMs?: number;
  };
  if (!there.exists) return;
  const read = (await peer.call("fs.read", { path: join(home.remoteDir, PLAN) })) as { content: string };
  const theirs = Buffer.from(read.content, "base64").toString("utf8");
  if (home.planSent !== undefined && digest(theirs) === home.planSent) return;
  const path = join(home.serverDir, PLAN);
  const ours = await readFile(path, "utf8").catch(() => undefined);
  if (
    ours === undefined ||
    ours === theirs ||
    home.planSent === undefined ||
    digest(ours) === home.planSent
  ) {
    await writeFile(path, theirs);
    return;
  }
  const oursNewer = statSync(path).mtimeMs >= (there.modifiedMs ?? 0);
  await writeFile(join(home.serverDir, "PLAN.conflict.md"), oursNewer ? theirs : ours);
  if (!oursNewer) await writeFile(path, theirs);
  console.error(
    `${basename(home.serverDir)}: PLAN.md changed here and on the worker; the newer one stands, the other is PLAN.conflict.md`,
  );
};

const toServer = async (change: Change, home: RemoteHome): Promise<void> => {
  const peer = workerFiles(home.worker);
  const step = (text: string): void =>
    say({ change: change.id, from: home.worker, to: LOCAL_WORKER, step: text });
  if (home.agents !== undefined) {
    step("the agents' conversations");
    await returnAgentState(peer, change.id, home);
  }
  for (const name of home.clones) {
    step(name);
    const dir = join(home.serverDir, name);
    await mkdir(dir, { recursive: true });
    await receiveDirectory(dir, { kind: "checkout" }, (take) =>
      peer.call(
        "archive.pack",
        { dir: join(home.remoteDir, name), content: { kind: "checkout" } },
        { receive: take },
      ),
    );
  }
  step("the plan");
  await returnPlan(peer, home);
  const { [change.id]: _gone, ...rest } = readHomes();
  writeHomes(rest);
  await writeHomeInRecord(change.id, undefined);
  // What is left there is a copy nobody will write: removed, so the next handover starts clean.
  await peer.call("fs.remove", { path: home.remoteDir }).catch(() => undefined);
  await removeAgentState(change.id, home);
};

/** The returns that failed, and when each is tried again. */
const returns = returnTries();

const queued = new Map<string, Promise<unknown>>();

/** One thing at a time for a change's home: deciding where it is, moving it, giving it up. What
 * runs in a turn sees the home as the turn before left it. */
export const inTurn = <A>(changeId: string, work: () => Promise<A>): Promise<A> => {
  const next = (queued.get(changeId) ?? Promise.resolve()).catch(() => undefined).then(work);
  queued.set(changeId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queued.get(changeId) === next) queued.delete(changeId);
    });
  return next;
};

/** Make `worker` the home of the change's checkouts: nothing when it is, else a handover through
 * the server. **Called inside the change's turn** (`inTurn`), by a caller that has made sure there
 * that no session runs on the home it leaves. Throws when a worker it needs cannot be reached:
 * nothing is moved halfway on purpose, and a copy that failed leaves the home where it was. */
export const moveHome = async (change: Change, worker: WorkerId): Promise<void> => {
  const home = remoteHomeOf(change.id);
  if ((home?.worker ?? LOCAL_WORKER) === worker) return;
  try {
    if (home !== undefined) await toServer(change, home);
    returns.forget(change.id);
    if (worker !== LOCAL_WORKER) await toWorker(change, worker);
  } finally {
    moving.delete(change.id);
    announce("changes");
  }
};

/** Have a change's checkouts on this machine before something here needs them whole: completing
 * or cancelling it, which removes its clones. Its sessions there may still run (they are ended a
 * step later): what one writes while the copy is taken may be missed, as with any teardown. Throws
 * when the worker they are on cannot be reached: taking the server's older copy instead would lose
 * what was done there without anybody having said so. */
export const bringHome = (changeId: string): Promise<void> =>
  inTurn(changeId, async () => {
    const home = remoteHomeOf(changeId);
    if (home === undefined) return;
    if (!workerConnected(home.worker))
      throw new Error(
        `the change's checkouts are on a worker that cannot be reached now: start it, or give it up on Settings › Workers to go on from the copy last handed over`,
      );
    const change = await Effect.runPromise(readChange(changeId).pipe(Effect.orElseSucceed(() => null)));
    if (change === null) return;
    await moveHome(change, LOCAL_WORKER);
  });

setHomeBringer(bringHome);

/** Give up a worker that will not return: its changes are at home on this machine again, as they
 * were last handed over. What was done there since is lost, which is what the user was told. Each
 * change in its own turn, after a copy that was under way. */
export const giveUpWorker = async (worker: WorkerId): Promise<readonly string[]> => {
  const lost: string[] = [];
  // Also a change being copied to it now: it is that worker's once its turn ends.
  for (const changeId of new Set([...Object.keys(readHomes()), ...moving.keys()])) {
    await inTurn(changeId, async () => {
      const all = readHomes();
      const home = all[changeId];
      if (home?.worker !== worker) return;
      if (workerConnected(worker)) await removeAgentState(changeId, home);
      const { [changeId]: _gone, ...rest } = all;
      writeHomes(rest);
      returns.forget(changeId);
      await writeHomeInRecord(changeId, undefined);
      lost.push(changeId);
    });
  }
  announce("changes");
  return lost;
};

const held = new Map<string, number>();

/** Keep a change's checkouts where they are while a session is being opened for it; the answer
 * lets go. What the session leaves is new to bring back, so a return that failed before starts over. */
export const holdHome = (changeId: string): (() => void) => {
  returns.forget(changeId);
  held.set(changeId, (held.get(changeId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(changeId) ?? 1) - 1;
    if (left <= 0) held.delete(changeId);
    else held.set(changeId, left);
  };
};

/** One look: every change whose checkouts are on a worker where no session of it runs any more
 * has them handed back to the server, so the server's copy is the current one again and any
 * worker can go on from it. A worker that is not connected is left: its sessions may live.
 * Whether one is idle is decided inside the change's turn, where no session can be opening. One
 * whose return failed is tried again after a pause that grows (`./returnTries.ts`). */
export const returnIdleHomes = async (): Promise<void> => {
  for (const changeId of Object.keys(readHomes())) {
    if (held.has(changeId) || queued.has(changeId)) continue;
    await inTurn(changeId, async () => {
      const home = remoteHomeOf(changeId);
      if (home === undefined || held.has(changeId) || !workerConnected(home.worker)) return;
      const key = ownerKey(changeOwner(changeId));
      // A worker that does not answer is left: "no session" is only ever its own word.
      const running = await livingSessions(home.worker, (s) => sessionOwnerKey(s) === key).catch(() => 1);
      if (running > 0 || held.has(changeId)) return returns.forget(changeId);
      const connection = workerFiles(home.worker);
      if (!returns.due(changeId, connection)) return;
      const change = await Effect.runPromise(readChange(changeId).pipe(Effect.orElseSucceed(() => null)));
      if (change === null) return;
      await moveHome(change, LOCAL_WORKER).catch((error: unknown) => {
        returns.failed(changeId, connection);
        throw error;
      });
    }).catch((error: unknown) =>
      console.error(`${changeId}: its checkouts could not be taken back from the worker:`, error),
    );
  }
};

/** One look at the logins of the changes that are away with an agent: see `followLogins`. */
const followLoginsAway = async (): Promise<void> => {
  for (const [changeId, listed] of Object.entries(readHomes())) {
    if (listed.agents === undefined) continue;
    await inTurn(changeId, async () => {
      const home = remoteHomeOf(changeId);
      if (home?.agents === undefined || !workerConnected(home.worker)) return;
      await followLogins(changeId, home);
    }).catch((error: unknown) =>
      console.error(`${changeId}: its agents' logins could not be compared with the worker's:`, error),
    );
  }
};

/** The connection of each worker whose leftovers were looked for: once per connection. */
const swept = new Map<WorkerId, RpcPeer>();

/** Remove the agents' state a worker holds for changes that are not there any more: what stayed
 * when it was given up, or a copy could not be removed, while it could not be asked. Each in the
 * change's own turn, where nothing is being taken there. */
const removeLeftAgentState = async (): Promise<void> => {
  for (const { id: worker, facts } of remoteWorkers()) {
    if (!workerConnected(worker)) continue;
    const peer = workerFiles(worker);
    if (swept.get(worker) === peer) continue;
    const root = agentStateRoot(facts.root);
    try {
      const there = (await peer.call("fs.stat", { path: root })) as { exists: boolean };
      const held = there.exists ? ((await peer.call("fs.list", { path: root })) as RemoteEntry[]) : [];
      for (const { name: changeId } of held)
        await inTurn(changeId, async () => {
          if (remoteHomeOf(changeId)?.worker !== worker)
            await peer.call("fs.remove", { path: join(root, changeId) });
        });
      swept.set(worker, peer);
    } catch (error) {
      console.error(`${facts.name}: what it still holds of agents' logins could not be removed:`, error);
    }
  }
};

/** A login is looked at every this many looks: a program renews one hours apart. */
const LOGIN_EVERY = 10;
let looks = 0;

const look = async (): Promise<void> => {
  looks += 1;
  if (looks % LOGIN_EVERY === 0) await followLoginsAway();
  await removeLeftAgentState();
  await returnIdleHomes();
};

/** The look, every few seconds for as long as the server runs. */
export const keepHomes: Effect.Effect<void> = Effect.tryPromise(look).pipe(
  Effect.ignore,
  Effect.repeat(Schedule.spaced("3 seconds")),
  Effect.asVoid,
);
