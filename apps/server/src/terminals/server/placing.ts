/**
 * Where a window's sessions run, and what a session in a container is given.
 *
 * The target is laid together from the settings of the change's workspace, the change's own
 * record and what the request asks (`mergeTargets`), and the scheduler (`@corvi/terminals/placement`)
 * answers it or refuses it by name. Nothing here falls back: a refusal is the caller's error.
 *
 * A container session's mounts, variables and command are built by `@corvi/terminals/container`;
 * this module finds what exists on this machine to put in them.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { env, stateDir } from "@corvi/configuration/node";
import {
  LOCAL_WORKER,
  mergeTargets,
  WorkerId,
  type PlacementDto,
  type PlacementRefusalDto,
  type RunnerChoicesDto,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import { containerCommand, containerMounts, containerVariables } from "@corvi/terminals/container";
import { poolLabel, poolsOpenTo, referenceTo } from "@corvi/terminals/machines";
import { backendOf, place } from "@corvi/terminals/placement";
import {
  apiAddress,
  livingSessions,
  listSessions,
  remoteWorkerFacts,
  workerConnected,
  workerFiles,
  workerRunning,
} from "@corvi/terminals/node/workers";
import { deliveredRoot, packedDirectory } from "@corvi/workers/node/remote";
import type { ContainerMount, SessionContainer, SessionEnvironment } from "@corvi/workers/protocol";

import { readChange } from "../../change/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { HARNESSES } from "../../harnesses/registry.ts";
import { runtimeConfig } from "../../capabilities/runtime.ts";
import { settingsOf, workspaceOf } from "../../workspace/server/workspaces.ts";
import {
  buildOf,
  containerProfileChoices,
  containerProfilesFor,
  containerProfilesOfChange,
  profileForTarget,
  versionsFor,
} from "./containerProfiles.ts";
import { workerInfos } from "./workerInfos.ts";
import type { TerminalOwner } from "./owner.ts";
import { ownerKey, sessionOwnerKey } from "./owner.ts";
import { cliBinDir, machineBase, paneEnvironment, paneVariables, shell } from "./window-env.ts";
import { inTurn, moveHome } from "../../workers/server/handover.ts";
import { carryAgentState, checkoutThere, type CarriedAgentState } from "../../workers/server/agentState.ts";
import { homeWorkerOf, onHomeWorker, remoteHomeOf, withDirectory } from "../../workers/server/homes.ts";

const LOCAL_HOST: PlacementDto = { worker: LOCAL_WORKER, backend: "host" };

/** A session that could not be placed where it was asked to run. The message is the refusal's own
 * sentence, so a caller that only prints an error says why. */
export class PlacementRefused extends Error {
  readonly refusal: PlacementRefusalDto;
  /** Where it would run, were that machine not away. */
  readonly away: Pick<PlacementDto, "worker" | "pool"> | undefined;
  constructor(refusal: PlacementRefusalDto, away?: Pick<PlacementDto, "worker" | "pool">) {
    super(`cannot run this there: ${refusal.message}`);
    this.name = "PlacementRefused";
    this.refusal = refusal;
    this.away = away;
  }
}

/** What a new window of this change can be asked to run on. A read: no worker is started for it. */
export const runnerChoices = async (change: Change): Promise<RunnerChoicesDto> => {
  const settings = settingsOf(workspaceOf(change));
  const workers = await workerInfos();
  const { machines } = runtimeConfig();
  const open = poolsOpenTo(settings.runsOn, workers, machines);
  const home = remoteHomeOf(change.id);
  const target = mergeTargets(settings.runner, change.runner);
  // Where one goes that names no pool: with the change's checkouts, else the workspace's first.
  const pool =
    target.pool ??
    (home === undefined
      ? undefined
      : (open.find(({ machine }) => machine.id === home.worker) ?? home.worker)) ??
    open[0];
  return {
    target: {
      ...target,
      ...(pool === undefined ? {} : { pool: typeof pool === "string" ? pool : referenceTo(pool) }),
    },
    containers: containerProfileChoices(await Effect.runPromise(containerProfilesFor(change))),
    pools: open.map((one) => ({
      reference: referenceTo(one),
      label: poolLabel(one, machines),
      local: one.machine.local,
      connected: one.machine.connected,
      // A container on another machine is not built yet.
      containers: one.machine.local && one.machine.backends.includes("container"),
    })),
  };
};

/** Whether something of the change runs on this machine, where its checkouts are: what names no pool then
 * runs beside it, rather than being refused for a machine the checkouts cannot move to now. */
const runsHere = async (owner: TerminalOwner): Promise<boolean> =>
  workerRunning(LOCAL_WORKER) &&
  (await livingSessions(LOCAL_WORKER, (session) => sessionOwnerKey(session) === ownerKey(owner))) > 0;

/** Where a window of this owner runs, given what the request asks over the change's and the
 * settings' own. Throws `PlacementRefused`. */
export const placementFor = async (
  owner: TerminalOwner,
  requested: RunnerTargetDto | undefined,
): Promise<PlacementDto> => {
  // The orchestrator's pane is nobody's change: it has no checkout to bring along.
  if (owner.role !== "change") return LOCAL_HOST;
  const change = await Effect.runPromise(readChange(owner.changeId).pipe(Effect.orElseSucceed(() => null)));
  if (change === null) return LOCAL_HOST;
  const settings = settingsOf(workspaceOf(change));
  const target = mergeTargets(settings.runner, change.runner, requested);
  const home = remoteHomeOf(change.id);
  const { runsOn } = settings;
  // Nothing asked anywhere is this machine itself, in its first pool: no worker is asked.
  if (Object.keys(target).length === 0 && home === undefined && runsOn[0] === LOCAL_WORKER) return LOCAL_HOST;
  const result = place({
    target,
    checkouts: (change.checkouts ?? []).map((spec) => ({
      name: spec.path,
      selfContained: spec.kind === "clone",
    })),
    workers: await workerInfos({ start: true }),
    containerProfiles: target.container === undefined ? [] : [target.container],
    machines: runtimeConfig().machines,
    runsOn,
    ...(home !== undefined
      ? { home: home.worker }
      : target.pool === undefined && (await runsHere(owner))
        ? { home: LOCAL_WORKER }
        : {}),
  });
  const at = result._tag === "Placed" ? result.placement.worker : result.away?.worker;
  if (at !== undefined && at !== LOCAL_WORKER && backendOf(target) === "container")
    throw new PlacementRefused({
      reason: "BackendUnavailable",
      message:
        "a container on another machine is not built yet: run it directly on that machine, or in a container on this one",
    });
  if (result._tag === "Refused") throw new PlacementRefused(result.refusal, result.away);
  if (result.placement.backend !== "container") return result.placement;
  // The profile is a file of the change's sources, asked about once the rest of the target holds:
  // one that no single usable file answers is refused by the file rules' own sentence. The
  // placement names the file's key.
  const profile = profileForTarget(await Effect.runPromise(containerProfilesOfChange(change)), target);
  if ("problem" in profile)
    throw new PlacementRefused({ reason: "UnknownContainerProfile", message: profile.problem });
  return { ...result.placement, container: profile.entry.key };
};

const refuse = (reason: PlacementRefusalDto["reason"], message: string): never => {
  throw new PlacementRefused({ reason, message });
};

const nameOf = (worker: WorkerId): string =>
  worker === LOCAL_WORKER ? "this machine" : `"${remoteWorkerFacts(worker)?.name ?? worker}"`;

/** Have the change's checkouts where a session placed on `placement` needs them: on its worker.
 * They are moved there when nothing runs where they are (a handover, through the server), and the
 * session is refused when something does. Called by what opens the session, never by a read. */
export const settleHome = async (owner: TerminalOwner, placement: PlacementDto): Promise<void> => {
  if (owner.role !== "change") return;
  // In the change's turn: after a move that was under way, and with none starting meanwhile.
  return inTurn(owner.changeId, () => settleInTurn(owner.changeId, ownerKey(owner), placement));
};

const settleInTurn = async (changeId: string, key: string, placement: PlacementDto): Promise<void> => {
  if (homeWorkerOf(changeId) === placement.worker) return;
  const change = await Effect.runPromise(readChange(changeId).pipe(Effect.orElseSucceed(() => null)));
  if (change === null) return;
  await refuseBusyHome(changeId, key, placement);
  await moveHome(change, placement.worker).catch((error: unknown) =>
    refuse(
      "NoMatchingWorker",
      `the change's checkouts could not be moved to ${nameOf(placement.worker)}: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );
};

/** Refuse a placement the change's checkouts cannot follow now: something runs where they are, or
 * that worker is away. Moves nothing. Throws `PlacementRefused`. */
export const refuseBusyHome = async (
  changeId: string,
  key: string,
  placement: PlacementDto,
): Promise<void> => {
  const home = homeWorkerOf(changeId);
  if (home === placement.worker) return;
  if (home !== LOCAL_WORKER && !workerConnected(home))
    refuse(
      "NoMatchingWorker",
      `the change's checkouts are on ${nameOf(home)}, which cannot be reached now: start it, or give it up on the Machines page to go on from the copy last handed over`,
    );
  // Asked of the home itself: a home that does not answer is not one with no sessions.
  const running =
    home === LOCAL_WORKER && !workerRunning(home)
      ? 0
      : await livingSessions(home, (session) => sessionOwnerKey(session) === key).catch(() =>
          refuse("NoMatchingWorker", `${nameOf(home)}, where the change's checkouts are, did not answer`),
        );
  if (running > 0)
    refuse(
      "CheckoutBusyOnWorker",
      `the change's checkouts are on ${nameOf(home)}, where ${running === 1 ? "a session still runs" : `${running} sessions still run`}: end ${running === 1 ? "it" : "them"} first, or run this there`,
    );
};

/** What a session on a worker of another machine is opened with: the pane's variables with every
 * path the worker's own, and the command with that machine's `corvi` first on its `PATH`. The
 * directories of this server's state those variables name are copied under the worker's root; an
 * agent's own state goes as its harness says (`carryAgentState`). */
export const remoteSession = async (input: {
  readonly owner: TerminalOwner;
  readonly worker: WorkerId;
  readonly dir: string;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly own: Readonly<Record<string, string>>;
  /** The harness the pane's agent runs on, when it is an agent's: its state goes with it. */
  readonly agentOn?: string;
}): Promise<{
  readonly cwd: string;
  readonly environment: SessionEnvironment;
  readonly command: string[];
}> => {
  const facts = remoteWorkerFacts(input.worker);
  const home = input.owner.role === "change" ? remoteHomeOf(input.owner.changeId) : undefined;
  if (facts === undefined || home === undefined || home.worker !== input.worker)
    throw new Error("the change's checkouts are not on that worker");
  const peer = workerFiles(input.worker);
  const environment = paneEnvironment(input.worker, input.owner, input.dir, {
    ...input.own,
    [env("URL")]: `unix:${facts.api}`,
  });
  const delivered = deliveredRoot(facts.root);
  await peer.call("fs.mkdir", { path: delivered });
  // An agent's generated environment is made for that machine rather than copied as it is.
  const { agentOn } = input;
  const generatedAt = agentOn === undefined ? undefined : generatedDirectory(agentOn, environment.set);
  // One of a program that is not this pane's agent does not go: it leads into state that is not
  // there, and a running agent may be reading the one that was made for it.
  const set = withoutGenerated(environment.set, agentOn);
  for (const path of namedStatePaths(set)) {
    if (path === generatedAt) continue;
    // A file among them (Corvi's log) is the worker's own to write there.
    if (!statSync(path).isDirectory()) continue;
    await peer.call(
      "archive.unpack",
      { dir: join(delivered, relative(stateDir(), path)), content: { kind: "files" } },
      { send: packedDirectory(path, { kind: "files" }) },
    );
  }
  const there = (value: string): string =>
    withDirectory(
      withDirectory(onHomeWorker(home, value), stateDir(), delivered),
      checkoutRoot(),
      checkoutThere(facts.cliDir),
    );
  // Inside the change however its directory is spelled: as the pane names it, as it really is,
  // and as the settings name it.
  const inside = [input.dir, home.serverDir, ...(home.namedDir === undefined ? [] : [home.namedDir])].some(
    (base) => {
      const within = relative(base, input.cwd);
      return !within.startsWith("..") && !isAbsolute(within);
    },
  );
  const cwd = inside ? there(input.cwd) : home.remoteDir;
  // A directory of the change's own that is not a checkout's (a subagent's) is made there.
  await peer.call("fs.mkdir", { path: cwd });
  const changeId = input.owner.role === "change" ? input.owner.changeId : undefined;
  const agentState: CarriedAgentState =
    agentOn === undefined || changeId === undefined
      ? { variables: {}, unset: [], notCarried: [] }
      : await inTurn(changeId, async () => {
          const now = remoteHomeOf(changeId);
          if (now === undefined || now.worker !== input.worker)
            throw new Error("the change's checkouts are not on that machine any more");
          return carryAgentState({
            changeId,
            home: now,
            harness: agentOn,
            ...(generatedAt === undefined
              ? {}
              : {
                  generated: {
                    from: generatedAt,
                    to: there(generatedAt),
                    delivered: (path) => (there(path) === path ? undefined : there(path)),
                  },
                }),
          });
        });
  const command = containerCommand({
    cliDir: agentState.programs === undefined ? facts.cliDir : `${agentState.programs}:${facts.cliDir}`,
    shell: shell(),
    command: input.command.map((word) => there(word)),
  });
  return {
    cwd,
    environment: {
      inherit: true,
      set: {
        ...Object.fromEntries(Object.entries(set).map(([name, value]) => [name, there(value)])),
        ...agentState.variables,
      },
      unset: [...(environment.unset ?? []), ...agentState.unset],
    },
    command:
      agentState.notCarried.length === 0
        ? command
        : sayingFirst(`not on this machine: ${agentState.notCarried.join(", ")}`, command),
  };
};

/** The generated environment a pane's variables point its agent at, when its harness has one. */
const generatedDirectory = (agentOn: string, set: Readonly<Record<string, string>>): string | undefined => {
  const support = HARNESSES.get(agentOn)?.generatedEnvironment;
  const [name] = support === undefined ? [] : Object.keys(support.variables(""));
  const dir = name === undefined ? undefined : set[name];
  return dir !== undefined && namedStatePaths({ dir }).includes(dir) ? dir : undefined;
};

/** The variables without those that point a program other than `agentOn` at a generated environment. */
const withoutGenerated = (
  set: Readonly<Record<string, string>>,
  agentOn: string | undefined,
): Readonly<Record<string, string>> => {
  const others = new Set(
    HARNESSES.all.flatMap((harness) =>
      harness.id === agentOn || harness.generatedEnvironment === undefined
        ? []
        : Object.keys(harness.generatedEnvironment.variables("")),
    ),
  );
  return Object.fromEntries(Object.entries(set).filter(([name]) => !others.has(name)));
};

/** The command, with a line printed in the pane before it. */
const sayingFirst = (line: string, command: readonly string[]): string[] => [
  "/bin/sh",
  "-c",
  'printf "%s\\n" "$1"; shift; exec "$@"',
  "corvi-session",
  line,
  ...command,
];

const checkoutRoot = (): string =>
  fileURLToPath(new URL("../../../../../", import.meta.url)).replace(/\/$/, "");

const expand = (path: string): string =>
  path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;

const containersDir = (): string => join(stateDir(), "containers");

/** Remove the directories of container sessions no worker lists any more. Best effort: one that
 * will not go is tried again when the next container session opens. */
const pruneSessionDirectories = async (keep: string): Promise<void> => {
  let names: string[];
  try {
    names = readdirSync(containersDir());
  } catch {
    return;
  }
  const listed = new Set((await listSessions().catch(() => [])).map((session) => session.id));
  for (const name of names) {
    if (name === keep || listed.has(name)) continue;
    try {
      rmSync(join(containersDir(), name), { recursive: true, force: true });
    } catch {
      // next time
    }
  }
};

/** The user's name and address for commits, as git has them for this user. A container's home is
 * empty, so git there would have neither; a repository's own setting still wins over these. */
const gitIdentity = (): Promise<string> =>
  new Promise((resolve) => {
    const read = (key: string): Promise<string> =>
      new Promise((done) =>
        execFile("git", ["config", "--global", "--get", key], { timeout: 5000 }, (error, stdout) =>
          done(error === null ? stdout.trim() : ""),
        ),
      );
    void Promise.all([read("user.name"), read("user.email")]).then(([name, email]) => {
      const lines = [
        ...(name !== "" ? [`\tname = ${name}`] : []),
        ...(email !== "" ? [`\temail = ${email}`] : []),
      ];
      resolve(lines.length === 0 ? "" : `[user]\n${lines.join("\n")}\n`);
    });
  });

/** The directories Corvi made that the pane's variables name (a generated harness environment, the
 * pane's skills): each existing path under Corvi's state directory, in any variable, alone or in a
 * `:`-separated list. */
const namedStatePaths = (set: Readonly<Record<string, string>>): string[] => {
  const root = stateDir();
  const found = new Set<string>();
  for (const value of Object.values(set)) {
    for (const piece of value.split(":")) {
      if (!isAbsolute(piece) || piece === root) continue;
      const rel = relative(root, piece);
      if (rel.startsWith("..") || isAbsolute(rel)) continue;
      if (existsSync(piece)) found.add(piece);
    }
  }
  return [...found];
};

/** Make, as this user, the place inside the session's home where a mount under the home lands. A
 * runtime that made it would make it root's, and the directory could not be removed afterwards. */
const prepareMountPoints = (home: string, sessionHome: string, mounts: readonly ContainerMount[]): void => {
  for (const mount of mounts) {
    const rel = relative(home, mount.target);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
    const at = join(sessionHome, rel);
    try {
      if (statSync(mount.source).isDirectory()) mkdirSync(at, { recursive: true });
      else {
        mkdirSync(dirname(at), { recursive: true });
        if (!existsSync(at)) writeFileSync(at, "");
      }
    } catch {
      // The runtime says what is wrong with a source it cannot mount.
    }
  }
};

export type ContainerSession = {
  /** Where the session starts: where it was asked to, when the container has that directory. */
  readonly cwd: string;
  readonly container: SessionContainer;
  readonly environment: SessionEnvironment;
  readonly command: string[];
};

/** What a session in a container is opened with: the profile's image, the mounts, the variables
 * and the command. Throws when the profile it was placed with is gone. */
export const containerSession = async (input: {
  readonly owner: TerminalOwner;
  readonly paneId: string;
  readonly profile: string | undefined;
  /** The change's directory, and where the session starts. */
  readonly dir: string;
  readonly cwd: string;
  readonly command: readonly string[];
  readonly own: Readonly<Record<string, string>>;
}): Promise<ContainerSession> => {
  const change =
    input.owner.role === "change"
      ? await Effect.runPromise(readChange(input.owner.changeId).pipe(Effect.orElseSucceed(() => null)))
      : null;
  const resolved = profileForTarget(
    await Effect.runPromise(containerProfilesFor(change)),
    input.profile === undefined ? {} : { container: input.profile },
  );
  if ("problem" in resolved) throw new Error(`cannot run this there: ${resolved.problem}`);
  const profile = resolved.entry.value;
  const variablesSet = settingsOf(change === null ? undefined : workspaceOf(change)).containerVariables;
  const versions = await Effect.runPromise(versionsFor(resolved.entry, workspaceOf(change ?? {})));

  const home = homedir();
  const sessionDir = join(containersDir(), input.paneId);
  const sessionHome = join(sessionDir, "home");
  await pruneSessionDirectories(input.paneId);
  mkdirSync(sessionHome, { recursive: true });
  const identity = await gitIdentity();
  if (identity !== "") writeFileSync(join(sessionHome, ".gitconfig"), identity);

  const socket = join(sessionDir, "api.sock");
  const target = apiAddress();
  const api = target === undefined ? undefined : { variable: env("URL"), address: `unix:${socket}` };
  // The API's address inside is among the pane's own variables from the start, so what a harness
  // derives from them (its MCP server's environment) names the socket too.
  const { set, whole } = paneVariables(input.owner, input.dir, {
    ...input.own,
    ...(api === undefined ? {} : { [api.variable]: api.address }),
  });
  // Each program's state as this machine has it, before Corvi points a pane anywhere: a generated
  // agent directory is links into it.
  const machine = HARNESSES.all.map((harness) => harness.stateOnMachine(machineBase(), home));
  const state = machine.flatMap((one) => one.paths);
  const stateVariables: Record<string, string> = Object.assign({}, ...machine.map((one) => one.variables));
  const log = set[env("LOG")];
  const writable = [input.dir, ...state, ...(log === undefined ? [] : [log])].filter((path) =>
    existsSync(path),
  );
  // A shell opened "here" beside one that sits outside the change starts in the change: where that
  // one is, is not in the container.
  const within = relative(input.dir, input.cwd);
  const cwd = within.startsWith("..") || isAbsolute(within) ? input.dir : input.cwd;
  const mounts = containerMounts({
    home,
    sessionHome,
    sessionDir,
    writable,
    readOnly: [checkoutRoot(), ...namedStatePaths(set)],
    declared: profile.mounts.map((mount) => ({
      source: expand(mount.source),
      target: mount.target ?? expand(mount.source),
      ...(mount.readOnly === true ? { readOnly: true } : {}),
    })),
  });
  prepareMountPoints(home, sessionHome, mounts);

  const variables = containerVariables({
    set: { ...stateVariables, ...set },
    // Each variable the profile names, with its value from the settings; one with none is not set.
    profile: Object.fromEntries(
      profile.env.flatMap((name) =>
        Object.hasOwn(variablesSet, name) ? [[name, variablesSet[name] ?? ""]] : [],
      ),
    ),
    home,
    ...(api === undefined ? {} : { api }),
    terminal: whole.TERM,
  });
  return {
    cwd,
    container: {
      ...("image" in profile.from ? { image: profile.from.image } : buildOf(resolved.entry, versions)),
      mounts,
      ...(profile.ports.length > 0 ? { ports: [...profile.ports] } : {}),
      ...(target === undefined ? {} : { api: { socket, target } }),
    },
    environment: { inherit: false, set: variables },
    command: containerCommand({ cliDir: cliBinDir(), shell: shell(), command: input.command }),
  };
};
