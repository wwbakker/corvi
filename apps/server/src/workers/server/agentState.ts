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
 * is away, whichever machine wrote the login last is copied to the other (`followLogins`). One
 * the program here keeps in a keyring cannot be carried: the login made on a worker instead is
 * kept in this server's state, for later stays.
 */
import { chmod, cp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { Effect } from "effect";

import type { AwayEntry, AwayState, HarnessImplementation } from "@corvi/agents/harnesses";
import { stateDir } from "@corvi/configuration/node";
import { remoteWorkerFacts, workerFiles } from "@corvi/terminals/node/workers";
import { agentStateRoot, packedDirectory, receiveDirectory, type RpcPeer } from "@corvi/workers/node/remote";

import { HARNESSES } from "../../harnesses/registry.ts";
import { machineBase } from "../../terminals/server/window-env.ts";
import { environmentThere, programHere, programThere } from "./askedPrograms.ts";
import { askedLogin, digest, followOne, loginFileHere, loginFileThere } from "./logins.ts";
import { readHomes, writeHomes, type RemoteHome } from "./homes.ts";

/** Where the state of a change's agents is on the worker the change is on, and one harness's. */
const allThere = (home: RemoteHome, changeId: string): string =>
  join(agentStateRoot(dirname(home.remoteDir)), changeId);
const placeThere = (home: RemoteHome, changeId: string, harness: string): string =>
  join(allThere(home, changeId), harness);

/** Where a copy is made up before it goes, or laid down as it comes back: this server's own, and
 * gone again once the copy is. */
const staging = (changeId: string, harness: string, which: "out" | "back" | "generated"): string =>
  join(stateDir(), "away", changeId, harness, which);

/** The checkout a worker runs Corvi from, given where its `corvi` is. */
export const checkoutThere = (cliDir: string): string => dirname(dirname(dirname(cliDir)));

/** How a harness's state goes to another machine, as this machine has it now; undefined for one
 * that cannot be pointed at a directory. */
export const awayStateOf = async (harness: HarnessImplementation): Promise<AwayState | undefined> => {
  const state = await Effect.runPromise(harness.stateAway(machineBase(), homedir()));
  return state === "none" ? undefined : state;
};

const isThere = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The file here that stands for an entry: the program's own, or, for a login it keeps in a
 * keyring, the one Corvi keeps of what was made on a worker. By the place of the program's own, so
 * two accounts never share one. */
const fileHere = async (harness: string, entry: AwayEntry): Promise<string> =>
  entry.keptApart !== true || (await isThere(entry.from))
    ? entry.from
    : join(stateDir(), "away-logins", harness, digest(entry.from).slice(0, 16), basename(entry.as));

const remember = (changeId: string, harness: string, followed: Readonly<Record<string, string>>): void => {
  const all = readHomes();
  const home = all[changeId];
  if (home === undefined) return;
  writeHomes({ ...all, [changeId]: { ...home, agents: { ...home.agents, [harness]: { followed } } } });
};

/** The places of an asked login among what is followed: no file is called this. One that does not
 * renew is compared only as the change comes back, for one made on the worker meanwhile: each
 * question starts the program on both machines. */
const ASKED_LOGIN = "asked:login";
const ASKED_LOGIN_KEPT = "asked:login-kept";

const directoriesHere = (home: RemoteHome): readonly string[] => [
  home.serverDir,
  ...(home.namedDir === undefined ? [] : [home.namedDir]),
];

/** Lay out in `staged` what goes, and answer what was followed as it went. */
const layOut = async (
  implementation: HarnessImplementation,
  state: AwayState,
  home: RemoteHome,
  staged: string,
  there: string,
): Promise<{ readonly followed: Record<string, string>; readonly notCarried: readonly string[] }> => {
  const followed: Record<string, string> = {};
  const notCarried: string[] = [];
  for (const entry of state.carried) {
    const from = await fileHere(implementation.id, entry);
    const found = await stat(from).catch(() => undefined);
    if (found === undefined) {
      if (entry.keptApart === true)
        notCarried.push(
          "its login, which is not in a file here (sign in once there, and Corvi keeps that one)",
        );
      continue;
    }
    const stays = new Set(entry.except ?? []);
    await mkdir(dirname(join(staged, entry.as)), { recursive: true });
    // What a link names goes, not the link: its target is not on the other machine.
    // A link that leads nowhere is left out: one stale link must not keep an agent from opening.
    await cp(from, join(staged, entry.as), {
      recursive: true,
      dereference: true,
      filter: async (source) => !stays.has(relative(from, source)) && (await isThere(source)),
    });
    if (entry.rewrite !== undefined) {
      const path = join(staged, entry.as);
      const change = { from: directoriesHere(home), to: home.remoteDir };
      await writeFile(path, entry.rewrite(await readFile(path, "utf8"), change));
    }
    // What went, exactly: the file may be written again while it is read.
    if (entry.follows === true && found.isFile())
      followed[entry.as] = digest(await readFile(join(staged, entry.as)));
  }
  for (const name of state.made ?? []) await mkdir(join(staged, name), { recursive: true });
  const cliDir = remoteWorkerFacts(home.worker)?.cliDir;
  if (state.extension !== undefined && cliDir !== undefined) {
    const link = join(staged, state.extension.as);
    await rm(link, { recursive: true, force: true });
    await mkdir(dirname(link), { recursive: true });
    await symlink(join(checkoutThere(cliDir), state.extension.source), link);
  }
  for (const [name, script] of Object.entries(state.programs?.(there) ?? {})) {
    const path = join(staged, PROGRAMS, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, script);
    await chmod(path, 0o755);
  }
  if (state.sessions.kind === "files" && state.sessions.go !== undefined)
    await Effect.runPromise(
      state.sessions.go({
        from: { root: state.sessions.root, directories: directoriesHere(home) },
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
        repositoriesThere: home.clones.map((name) => join(home.remoteDir, name)),
      }),
    );
  return { followed, notCarried };
};

const PROGRAMS = "programs";

/** What a pane on the worker is opened with, for its agent to run on the state that was carried. */
export type CarriedAgentState = {
  readonly variables: Readonly<Record<string, string>>;
  /** Variables of the worker's own environment the pane does not get. */
  readonly unset: readonly string[];
  /** A directory that goes first on the pane's `PATH`. */
  readonly programs?: string;
  /** What of the user's setup is not there, as a person reads it. */
  readonly notCarried: readonly string[];
};

/** Have a harness's state on the worker the change is on, and answer what points the program at
 * it. The state goes the first time an agent of that harness is opened during a stay; later ones
 * find it as the earlier ones left it. A generated environment is made for each pane, as here.
 * **Called inside the change's turn.** */
export const carryAgentState = async (input: {
  readonly changeId: string;
  readonly home: RemoteHome;
  readonly harness: string;
  /** The pane's generated environment, here and there. */
  readonly generated?: {
    readonly from: string;
    readonly to: string;
    readonly delivered: (path: string) => string | undefined;
  };
}): Promise<CarriedAgentState> => {
  const implementation = HARNESSES.get(input.harness);
  const state = implementation === undefined ? undefined : await awayStateOf(implementation);
  if (implementation === undefined || state === undefined)
    throw new Error(`${input.harness} cannot be given its state on another machine`);
  const { home, changeId, generated } = input;
  const there = placeThere(home, changeId, input.harness);
  const peer = workerFiles(home.worker);
  const notCarried = [...state.notCarried];

  if (home.agents?.[input.harness] === undefined) {
    const staged = staging(changeId, input.harness, "out");
    await rm(staged, { recursive: true, force: true });
    await mkdir(staged, { recursive: true, mode: 0o700 });
    try {
      const laid = await layOut(implementation, state, home, staged, there);
      const { followed } = laid;
      notCarried.push(...laid.notCarried);
      await peer.call("fs.remove", { path: there });
      try {
        await peer.call(
          "archive.unpack",
          { dir: there, content: { kind: "files" } },
          { send: packedDirectory(staged, { kind: "files" }) },
        );
        if (state.sessions.kind === "asked") {
          const asked = state.sessions;
          const [ours, theirs] = [
            programHere(implementation.program),
            programThere(peer, implementation.program, state, there),
          ];
          const login = await Effect.runPromise(asked.readLogin(ours));
          if (login !== undefined) {
            await Effect.runPromise(asked.writeLogin(theirs, login));
            followed[asked.renews(login) ? ASKED_LOGIN : ASKED_LOGIN_KEPT] = digest(login);
          }
          // An agent without its earlier conversations is still one that can work.
          await Effect.runPromise(
            asked.copySessions({
              from: { program: ours, directories: directoriesHere(home) },
              to: { program: theirs, directory: home.remoteDir },
            }),
          ).catch((error: unknown) => {
            console.error(`${changeId}: ${input.harness}'s conversations did not go to the worker:`, error);
            notCarried.push("its earlier conversations of this change");
          });
        }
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
  }

  if (generated !== undefined && state.generatedEnvironment !== undefined) {
    const made = staging(changeId, input.harness, "generated");
    await rm(made, { recursive: true, force: true });
    await mkdir(made, { recursive: true, mode: 0o700 });
    try {
      notCarried.push(
        ...(await Effect.runPromise(
          state.generatedEnvironment({
            from: generated.from,
            to: made,
            state: there,
            delivered: generated.delivered,
          }),
        )),
      );
      await peer.call(
        "archive.unpack",
        { dir: generated.to, content: { kind: "files" } },
        { send: packedDirectory(made, { kind: "files" }) },
      );
    } finally {
      await rm(made, { recursive: true, force: true });
    }
  }
  return {
    ...environmentThere(state, there),
    ...(state.programs === undefined ? {} : { programs: join(there, PROGRAMS) }),
    notCarried,
  };
};

/** Keep the logins of a change that is away the same on both machines. **Called inside the
 * change's turn**, with a worker that is connected. */
export const followLogins = async (
  changeId: string,
  home: RemoteHome,
  options: { readonly returning?: boolean } = {},
): Promise<void> => {
  const peer = workerFiles(home.worker);
  for (const [harness, sent] of Object.entries(home.agents ?? {})) {
    const implementation = HARNESSES.get(harness);
    const state = implementation === undefined ? undefined : await awayStateOf(implementation);
    if (implementation === undefined || state === undefined) continue;
    const there = placeThere(home, changeId, harness);
    const followed: Record<string, string> = {};
    for (const entry of state.carried) {
      if (entry.follows !== true) continue;
      const now = await followOne(
        loginFileHere(await fileHere(harness, entry)),
        loginFileThere(peer, join(there, entry.as)),
        sent.followed[entry.as],
      );
      if (now !== undefined) followed[entry.as] = now;
    }
    const { sessions } = state;
    const place = sent.followed[ASKED_LOGIN] === undefined ? ASKED_LOGIN_KEPT : ASKED_LOGIN;
    if (sessions.kind !== "asked" || (place === ASKED_LOGIN_KEPT && options.returning !== true)) {
      const kept = sent.followed[place];
      if (kept !== undefined) followed[place] = kept;
    } else {
      const now = await followOne(
        askedLogin(sessions, programHere(implementation.program)),
        askedLogin(sessions, programThere(peer, implementation.program, state, there)),
        sent.followed[place],
      );
      if (now !== undefined) followed[place] = now;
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
  await followLogins(changeId, home, { returning: true });
  for (const harness of Object.keys(home.agents)) {
    const implementation = HARNESSES.get(harness);
    const state = implementation === undefined ? undefined : await awayStateOf(implementation);
    if (implementation === undefined || state === undefined) continue;
    const there = placeThere(home, changeId, harness);
    if (state.sessions.kind === "asked") {
      await Effect.runPromise(
        state.sessions.copySessions({
          from: {
            program: programThere(peer, implementation.program, state, there),
            directories: [home.remoteDir],
          },
          to: { program: programHere(implementation.program), directory: home.serverDir },
        }),
      );
      continue;
    }
    const sessionsThere = join(there, state.sessions.as);
    const found = (await peer.call("fs.stat", { path: sessionsThere })) as { exists: boolean };
    if (!found.exists) continue;
    const staged = staging(changeId, harness, "back");
    await rm(staged, { recursive: true, force: true });
    await mkdir(staged, { recursive: true, mode: 0o700 });
    try {
      await receiveDirectory(staged, { kind: "files" }, (take) =>
        peer.call("archive.pack", { dir: sessionsThere, content: { kind: "files" } }, { receive: take }),
      );
      await Effect.runPromise(
        state.sessions.back({
          from: { root: staged, directories: [home.remoteDir] },
          to: { root: state.sessions.root, directory: home.serverDir },
        }),
      );
    } finally {
      await rm(staged, { recursive: true, force: true });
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
