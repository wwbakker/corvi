/**
 * An agent's state on a worker of another machine: taken there with the change, brought back with
 * it.
 *
 * A program run for a change on another machine runs as it would here: with this machine's login
 * and settings, never that machine's own
 * (`docs/principles/decisions/agent-state-from-the-server.decision.md`). Each harness says how its
 * state is laid out in a directory of its own (`stateAway`); that directory is made here, copied to
 * the worker under its root, and named to the pane. It goes once per stay of the change's
 * checkouts there, with the sessions that ran in the change, and what the program wrote comes back
 * when the checkouts do: its sessions, filed here as sessions of the change's directory here, so
 * the conversation is resumed on any machine.
 *
 * A login the program renews is written on one machine and used up on the other. While a change
 * is away, whichever machine wrote the login last is copied to the other (`followLogins`).
 */
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";

import type { AwayState, HarnessImplementation } from "@corvi/agents/harnesses";
import { writeFileAtomic } from "@corvi/agents/node";
import { stateDir } from "@corvi/configuration/node";
import { workerFiles } from "@corvi/terminals/node/workers";
import { packedDirectory, unpackDirectory, type RpcPeer } from "@corvi/workers/node/remote";

import { HARNESSES } from "../../harnesses/registry.ts";
import { machineBase } from "../../terminals/server/window-env.ts";
import { readHomes, writeHomes, type RemoteHome } from "./homes.ts";

const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Where the state of a change's agents is on the worker the change is on, and one harness's. */
const allThere = (home: RemoteHome, changeId: string): string =>
  join(dirname(home.remoteDir), ".delivered", "agents", changeId);
const placeThere = (home: RemoteHome, changeId: string, harness: string): string =>
  join(allThere(home, changeId), harness);

/** Where a copy is made up before it goes, or laid down as it comes back: this server's own, and
 * gone again once the copy is. */
const staging = (changeId: string, harness: string, which: "out" | "back"): string =>
  join(stateDir(), "away", changeId, harness, which);

/** How a harness's state goes to another machine, as this machine has it now; undefined for one
 * that cannot be pointed at a directory. */
export const awayStateOf = async (harness: HarnessImplementation): Promise<AwayState | undefined> => {
  const state = await Effect.runPromise(harness.stateAway(machineBase(), homedir()));
  return state === "none" ? undefined : state;
};

const bytesOf = (path: string): Promise<Buffer | undefined> => readFile(path).catch(() => undefined);

const remember = (changeId: string, harness: string, followed: Readonly<Record<string, string>>): void => {
  const all = readHomes();
  const home = all[changeId];
  if (home === undefined) return;
  writeHomes({ ...all, [changeId]: { ...home, agents: { ...home.agents, [harness]: { followed } } } });
};

/** Have a harness's state on the worker the change is on, and answer the variables that point the
 * program at it. The state goes the first time an agent of that harness is opened during a stay;
 * later ones find it as the earlier ones left it. **Called inside the change's turn.** */
export const carryAgentState = async (input: {
  readonly changeId: string;
  readonly home: RemoteHome;
  readonly harness: string;
}): Promise<Readonly<Record<string, string>>> => {
  const implementation = HARNESSES.get(input.harness);
  const state = implementation === undefined ? undefined : await awayStateOf(implementation);
  if (implementation === undefined || state === undefined)
    throw new Error(`${input.harness} cannot be given its state on another machine`);
  const { home, changeId } = input;
  const there = placeThere(home, changeId, input.harness);
  if (home.agents?.[input.harness] !== undefined) return state.variables(there);

  const peer = workerFiles(home.worker);
  const staged = staging(changeId, input.harness, "out");
  await rm(staged, { recursive: true, force: true });
  await mkdir(staged, { recursive: true, mode: 0o700 });
  try {
    const followed: Record<string, string> = {};
    for (const entry of state.carried) {
      const found = await stat(entry.from).catch(() => undefined);
      if (found === undefined) continue;
      await mkdir(dirname(join(staged, entry.as)), { recursive: true });
      // What a link names goes, not the link: its target is not on the other machine.
      // A link that leads nowhere is left out: one stale link must not keep an agent from opening.
      await cp(entry.from, join(staged, entry.as), {
        recursive: true,
        dereference: true,
        filter: (source) =>
          stat(source).then(
            () => true,
            () => false,
          ),
      });
      // What went, exactly: the file may be written again while it is read.
      if (entry.follows === true && found.isFile())
        followed[entry.as] = digest(await readFile(join(staged, entry.as)));
    }
    if (state.sessions !== "stay")
      await Effect.runPromise(
        state.sessions.copy({
          from: {
            root: state.sessions.root,
            directories: [home.serverDir, ...(home.namedDir === undefined ? [] : [home.namedDir])],
          },
          to: { root: join(staged, state.sessions.as), directory: home.remoteDir },
        }),
      );
    // Trusted for where it will run, in the copy: the program there opens without its question.
    if (implementation.trust !== undefined)
      await Effect.runPromise(
        implementation.trust({
          root: dirname(home.remoteDir),
          directory: home.remoteDir,
          env: { ...machineBase(), ...state.variables(staged) },
          home: homedir(),
        }),
      );
    await peer.call("fs.remove", { path: there });
    try {
      await peer.call(
        "archive.unpack",
        { dir: there, content: { kind: "files" } },
        { send: packedDirectory(staged, { kind: "files" }) },
      );
    } catch (error) {
      // Half a copy may hold the login: not left there. What cannot be removed now goes when the
      // change returns or the worker is given up, which remove every harness's.
      await peer.call("fs.remove", { path: there }).catch(() => undefined);
      throw error;
    }
    remember(changeId, input.harness, followed);
  } finally {
    // It holds a login: not left lying in the server's state.
    await rm(staged, { recursive: true, force: true });
  }
  return state.variables(there);
};

/** One file both machines may write: the one written since it was last the same on both is copied
 * to the other, this machine's when both were. Answers what is now on both. */
const followOne = async (
  peer: RpcPeer,
  here: string,
  there: string,
  last: string | undefined,
): Promise<string | undefined> => {
  const ours = await bytesOf(here);
  const read = (await peer.call("fs.read", { path: there }).catch(() => undefined)) as
    { content: string } | undefined;
  const theirs = read === undefined ? undefined : Buffer.from(read.content, "base64");
  if (ours !== undefined && digest(ours) !== last) {
    if (theirs === undefined || digest(theirs) !== digest(ours))
      await peer.call("fs.write", { path: there, content: ours.toString("base64") });
    return digest(ours);
  }
  if (theirs !== undefined && digest(theirs) !== last) {
    const mode = await stat(here).then(
      (found) => found.mode & 0o777,
      () => 0o600,
    );
    await mkdir(dirname(here), { recursive: true });
    await Effect.runPromise(writeFileAtomic(here, theirs.toString("utf8"), { mode }));
    return digest(theirs);
  }
  return last;
};

/** Keep the logins of a change that is away the same on both machines. **Called inside the
 * change's turn**, with a worker that is connected. */
export const followLogins = async (changeId: string, home: RemoteHome): Promise<void> => {
  const peer = workerFiles(home.worker);
  for (const [harness, sent] of Object.entries(home.agents ?? {})) {
    const implementation = HARNESSES.get(harness);
    const state = implementation === undefined ? undefined : await awayStateOf(implementation);
    if (state === undefined) continue;
    const followed: Record<string, string> = {};
    for (const entry of state.carried) {
      if (entry.follows !== true) continue;
      const now = await followOne(
        peer,
        entry.from,
        join(placeThere(home, changeId, harness), entry.as),
        sent.followed[entry.as],
      );
      if (now !== undefined) followed[entry.as] = now;
    }
    if (JSON.stringify(followed) !== JSON.stringify(sent.followed)) remember(changeId, harness, followed);
  }
};

/** Bring back what the change's agents wrote on the worker: their logins as they are now, and
 * their sessions as sessions of the change's directory here. The copy there stays until the home
 * is forgotten (`removeAgentState`): a return that fails further on is tried again, and an agent
 * opened meanwhile finds its state. **Called inside the change's turn.** */
export const returnAgentState = async (peer: RpcPeer, changeId: string, home: RemoteHome): Promise<void> => {
  if (home.agents === undefined) return;
  await followLogins(changeId, home);
  for (const harness of Object.keys(home.agents)) {
    const implementation = HARNESSES.get(harness);
    const state = implementation === undefined ? undefined : await awayStateOf(implementation);
    const there = placeThere(home, changeId, harness);
    if (state !== undefined && state.sessions !== "stay") {
      const sessionsThere = join(there, state.sessions.as);
      const found = (await peer.call("fs.stat", { path: sessionsThere })) as { exists: boolean };
      if (found.exists) {
        const staged = staging(changeId, harness, "back");
        await rm(staged, { recursive: true, force: true });
        await mkdir(staged, { recursive: true, mode: 0o700 });
        try {
          const held: Uint8Array[] = [];
          await peer.call(
            "archive.pack",
            { dir: sessionsThere, content: { kind: "files" } },
            { receive: (chunk: Uint8Array) => void held.push(chunk) },
          );
          await unpackDirectory(
            staged,
            { kind: "files" },
            (async function* () {
              yield* held;
            })(),
          );
          await Effect.runPromise(
            state.sessions.copy({
              from: { root: staged, directories: [home.remoteDir] },
              to: { root: state.sessions.root, directory: home.serverDir },
            }),
          );
        } finally {
          await rm(staged, { recursive: true, force: true });
        }
      }
    }
  }
  await rm(join(stateDir(), "away", changeId), { recursive: true, force: true });
};

/** Remove what a worker holds of the state of a change's agents, every harness's and whatever a
 * copy that failed left: a login is not left on a machine where nothing of the change runs. For a
 * change that has come back, and for a worker that is given up while it still answers. Best
 * effort: a worker that cannot be asked keeps it. */
export const removeAgentState = async (changeId: string, home: RemoteHome): Promise<void> => {
  await workerFiles(home.worker)
    .call("fs.remove", { path: allThere(home, changeId) })
    .catch(() => undefined);
};
