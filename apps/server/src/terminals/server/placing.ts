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
  type WorkerInfoDto,
} from "@corvi/contracts/runners";
import { containerCommand, containerMounts, containerVariables } from "@corvi/terminals/container";
import { backendOf, place } from "@corvi/terminals/placement";
import {
  apiAddress,
  livingSessions,
  listSessions,
  localWorkerOptions,
  remoteWorkerFacts,
  workerClient,
  workerConnected,
  workerFiles,
  workerRunning,
} from "@corvi/terminals/node/workers";
import { isDeviceActive } from "@corvi/configuration/devices";
import { packedDirectory, type RemoteExecResult } from "@corvi/workers/node/remote";
import { containerRuntimeHere } from "@corvi/workers/node/containers";
import type { ContainerMount, SessionContainer, SessionEnvironment } from "@corvi/workers/protocol";

import { runtimeConfig } from "../../capabilities/runtime.ts";
import { readChange } from "../../change/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { HARNESSES } from "../../harnesses/registry.ts";
import { availabilityOf, currentAvailabilityInputs } from "../../harnesses/server/availability.ts";
import { settingsOf, workspaceOf } from "../../workspace/server/workspaces.ts";
import {
  buildOf,
  containerProfileChoices,
  containerProfilesFor,
  containerProfilesOfChange,
  profileForTarget,
  versionsFor,
} from "./containerProfiles.ts";
import type { TerminalOwner } from "./owner.ts";
import { ownerKey, sessionOwnerKey } from "./owner.ts";
import { cliBinDir, machineBase, paneEnvironment, paneVariables, shell } from "./window-env.ts";
import { handoversNow, inTurn, moveHome } from "../../workers/server/handover.ts";
import { carryAgentState } from "../../workers/server/agentState.ts";
import {
  homeWorkerOf,
  onHomeWorker,
  readHomes,
  remoteHomeOf,
  withDirectory,
} from "../../workers/server/homes.ts";

const LOCAL_HOST: PlacementDto = { worker: LOCAL_WORKER, backend: "host" };

/** A session that could not be placed where it was asked to run. The message is the refusal's own
 * sentence, so a caller that only prints an error says why. */
export class PlacementRefused extends Error {
  readonly refusal: PlacementRefusalDto;
  constructor(refusal: PlacementRefusalDto) {
    super(`cannot run this there: ${refusal.message}`);
    this.name = "PlacementRefused";
    this.refusal = refusal;
  }
}

const RUNTIME_ASKED_FOR_MS = 30_000;
let runtimeAsked: { readonly at: number; readonly answer: Promise<string | undefined> } | undefined;
/** The container runtime of this machine, while its worker is not running to say so. Asked at most
 * every half minute, and not waited for long: a page that lists workers is not held up by a daemon
 * that is slow to answer, and reads the answer the next time. */
const runtimeHere = (): Promise<string | undefined> => {
  if (runtimeAsked === undefined || Date.now() - runtimeAsked.at > RUNTIME_ASKED_FOR_MS)
    runtimeAsked = {
      at: Date.now(),
      // The server's own environment, as the worker it would start gets it.
      answer: containerRuntimeHere(process.env).catch(() => undefined),
    };
  return Promise.race([
    runtimeAsked.answer,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2_000)),
  ]);
};

/** The local worker as the server knows it. It is asked only when it runs, or when `start` says
 * the caller is about to use it: a read must not start a pty owner to describe an empty one. */
const localWorker = async (start: boolean): Promise<WorkerInfoDto> => {
  const wanted = localWorkerOptions();
  const inputs = currentAvailabilityInputs();
  const harnesses = HARNESSES.all
    .filter((harness) => availabilityOf(harness, inputs).installed)
    .map((harness) => harness.id);
  const base = { id: LOCAL_WORKER, name: "local", local: true, connected: true, harnesses };
  if (!start && !workerRunning(LOCAL_WORKER)) {
    // Described as it will be once it runs: the runtime is asked for here, as it would ask.
    const runtime = await runtimeHere();
    return {
      ...base,
      // What it will say of itself: a pool of workers with a label counts its work before it runs.
      labels: { os: process.platform, arch: process.arch },
      backends: runtime === undefined ? ["host"] : ["host", "container"],
      ...(runtime === undefined ? {} : { runtime }),
      sessions: 0,
      differences: [],
    };
  }
  const client = await workerClient(LOCAL_WORKER);
  const [{ owner, worker }, sessions] = await Promise.all([client.describe(), client.list()]);
  const differences = [
    ...(owner.buildId !== undefined && wanted.buildId !== undefined && owner.buildId !== wanted.buildId
      ? ["It runs an older build than this server; restart it to run this one's."]
      : []),
  ];
  return {
    ...base,
    labels: { ...worker.labels },
    backends: [...worker.backends],
    ...(worker.runtime !== undefined ? { runtime: worker.runtime } : {}),
    sessions: sessions.filter((session) => session.alive).length,
    protocol: owner.protocol,
    ...(owner.buildId !== undefined ? { buildId: owner.buildId } : {}),
    differences,
  };
};

/** The harness programs a connected worker has on its `PATH`, asked once per connection. */
const harnessesAsked = new WeakMap<object, Promise<readonly string[]>>();
const harnessesOn = (worker: WorkerId): Promise<readonly string[]> => {
  let peer;
  try {
    peer = workerFiles(worker);
  } catch {
    return Promise.resolve([]);
  }
  const asked = harnessesAsked.get(peer);
  if (asked !== undefined) return asked;
  const root = remoteWorkerFacts(worker)?.root ?? "/";
  const programs = HARNESSES.all.map((harness) => ({ id: harness.id, program: harness.profile.program }));
  const answer = peer
    .call("exec", {
      file: "sh",
      // One line per program that is there, by its harness's id.
      args: [
        "-c",
        programs.map(({ id, program }) => `command -v ${program} >/dev/null 2>&1 && echo ${id}`).join("; "),
      ],
      cwd: root,
    })
    .then((ran) =>
      Buffer.from((ran as RemoteExecResult).stdout, "base64")
        .toString("utf8")
        .split("\n")
        .filter((id) => id !== ""),
    )
    .catch(() => []);
  harnessesAsked.set(peer, answer);
  return answer;
};

/** The labels each paired worker last gave. Its sessions can still be listed while it cannot be
 * described, and they are in the pools they were in. */
const lastLabels = new Map<string, WorkerInfoDto["labels"]>();

/** A paired worker that is not there to be asked. */
const awayWorker = (device: { readonly id: string; readonly name: string }): WorkerInfoDto => {
  const id = WorkerId.make(device.id);
  const facts = remoteWorkerFacts(id);
  return {
    id,
    name: facts?.name ?? device.name,
    local: false,
    connected: false,
    labels: { ...lastLabels.get(id), ...facts?.labels },
    backends: [],
    harnesses: [],
    sessions: 0,
    differences: [],
  };
};

/** A paired worker on another machine: what it said when it connected, or that it is not there. */
const remoteWorker = async (device: {
  readonly id: string;
  readonly name: string;
}): Promise<WorkerInfoDto> => {
  const id = WorkerId.make(device.id);
  const facts = remoteWorkerFacts(id);
  if (facts === undefined || !workerConnected(id)) return awayWorker(device);
  const wanted = localWorkerOptions();
  const client = await workerClient(id);
  const [{ worker }, sessions, harnesses] = await Promise.all([
    client.describe(),
    client.list(),
    harnessesOn(id),
  ]);
  // What the machine is, and what it was started with over that.
  const labels = { ...worker.labels, ...facts.labels };
  lastLabels.set(id, labels);
  return {
    id,
    name: facts.name,
    local: false,
    connected: true,
    labels,
    backends: [...worker.backends],
    ...(worker.runtime !== undefined ? { runtime: worker.runtime } : {}),
    harnesses: [...harnesses],
    sessions: sessions.filter((session) => session.alive).length,
    protocol: facts.protocol,
    ...(facts.buildId !== undefined ? { buildId: facts.buildId } : {}),
    differences:
      facts.buildId !== undefined && wanted.buildId !== undefined && facts.buildId !== wanted.buildId
        ? ["It runs another build of Corvi than this server: update its checkout and restart it."]
        : [],
  };
};

/** Every worker of this server: this machine's, then each paired one by name. One that cannot be
 * described now is listed as not connected. */
export const workerInfos = async (options: { readonly start?: boolean } = {}): Promise<WorkerInfoDto[]> => {
  const paired = runtimeConfig().devices.filter(
    (device) => device.role === "worker" && isDeviceActive(device),
  );
  const remote = await Promise.all(
    paired.map((device) => remoteWorker(device).catch(() => awayWorker(device))),
  );
  const away = Object.entries(readHomes());
  return [
    await localWorker(options.start === true),
    ...remote
      .map((worker) => ({
        ...worker,
        changes: away.filter(([, home]) => home.worker === worker.id).map(([change]) => change),
        moving: handoversNow()
          .filter((move) => move.from === worker.id || move.to === worker.id)
          .map(({ change, step }) => ({ change, step })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
};

/** What a new window of this change can be asked to run on. A read: no worker is started for it. */
export const runnerChoices = async (change: Change): Promise<RunnerChoicesDto> => {
  const settings = settingsOf(workspaceOf(change));
  return {
    target: mergeTargets(settings.runner, change.runner),
    containers: containerProfileChoices(await Effect.runPromise(containerProfilesFor(change))),
    workers: await workerInfos(),
  };
};

/** Where a window of this owner runs, given what the request asks over the change's and the
 * settings' own. Throws `PlacementRefused`. */
export const placementFor = async (
  owner: TerminalOwner,
  requested: RunnerTargetDto | undefined,
  /** What a selector that several workers match goes by. */
  prefer: {
    /** Whether a session placed there would find a free slot. */
    readonly roomAt?: (placement: PlacementDto) => boolean;
    /** Something of the change runs where its checkouts are, so they cannot move now. */
    readonly staysHome?: boolean;
    /** Whether it can run on another machine at all; an agent of some harnesses cannot. */
    readonly runsAway?: boolean;
  } = {},
): Promise<PlacementDto> => {
  const { roomAt } = prefer;
  // The orchestrator's pane is nobody's change: it has no checkout to bring along.
  if (owner.role !== "change") return LOCAL_HOST;
  const change = await Effect.runPromise(readChange(owner.changeId).pipe(Effect.orElseSucceed(() => null)));
  if (change === null) return LOCAL_HOST;
  const settings = settingsOf(workspaceOf(change));
  const target = mergeTargets(settings.runner, change.runner, requested);
  const home = remoteHomeOf(change.id);
  // Nothing asked anywhere is this machine's host, as it always was: no worker is asked.
  if (Object.keys(target).length === 0 && home === undefined) return LOCAL_HOST;
  const result = place({
    // Where nobody names a worker, a session runs where the change's checkouts are.
    target:
      home === undefined || target.worker !== undefined || target.selector !== undefined
        ? target
        : { ...target, worker: home.worker },
    checkouts: (change.checkouts ?? []).map((spec) => ({
      name: spec.path,
      selfContained: spec.kind === "clone",
    })),
    workers: await workerInfos({ start: true }),
    containerProfiles: target.container === undefined ? [] : [target.container],
    ...(home !== undefined ? { home: home.worker } : prefer.staysHome === true ? { home: LOCAL_WORKER } : {}),
    // Containers on another machine are not built yet, so a selector does not go there for one.
    runsOn: (worker) => worker.local || (backendOf(target) === "host" && prefer.runsAway !== false),
    ...(roomAt === undefined
      ? {}
      : {
          roomOn: (worker) =>
            roomAt({
              worker: worker.id,
              backend: backendOf(target),
              ...(target.container === undefined ? {} : { container: target.container }),
            }),
        }),
  });
  if (result._tag === "Refused") throw new PlacementRefused(result.refusal);
  if (result.placement.worker !== LOCAL_WORKER && result.placement.backend === "container")
    throw new PlacementRefused({
      reason: "BackendUnavailable",
      message:
        "a container on a worker of another machine is not built yet: ask for its host, or for a container on this machine",
    });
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
      `the change's checkouts are on ${nameOf(home)}, which cannot be reached now: start it, or give it up on Settings › Workers to go on from the copy last handed over`,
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

/** The directories of this server's state that a pane's variables name, as a worker on another
 * machine gets them: copied under its root, links as links. A harness's generated directory is
 * links into the user's own agent directory here, which is not there: an agent's own state goes
 * as its harness says (`carryAgentState`). */
const DELIVERED = ".delivered";

/** What a session on a worker of another machine is opened with: the pane's variables with every
 * path the worker's own, and the command with that machine's `corvi` first on its `PATH`. */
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
  const delivered = join(facts.root, DELIVERED);
  await peer.call("fs.mkdir", { path: delivered });
  for (const path of namedStatePaths(environment.set)) {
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
      dirname(dirname(dirname(facts.cliDir))),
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
  const { agentOn } = input;
  const changeId = input.owner.role === "change" ? input.owner.changeId : undefined;
  const agentState =
    agentOn === undefined || changeId === undefined
      ? {}
      : await inTurn(changeId, async () => {
          const now = remoteHomeOf(changeId);
          if (now === undefined || now.worker !== input.worker)
            throw new Error("the change's checkouts are not on that worker any more");
          return carryAgentState({ changeId, home: now, harness: agentOn });
        });
  return {
    cwd,
    environment: {
      inherit: true,
      set: {
        ...Object.fromEntries(Object.entries(environment.set).map(([name, value]) => [name, there(value)])),
        ...agentState,
      },
      ...(environment.unset === undefined ? {} : { unset: environment.unset }),
    },
    command: containerCommand({
      cliDir: facts.cliDir,
      shell: shell(),
      command: input.command.map((word) => there(word)),
    }),
  };
};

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
