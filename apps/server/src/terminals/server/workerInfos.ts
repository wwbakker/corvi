/** What the server's workers are and have: this machine's, and each paired one. */
import { LOCAL_WORKER, WorkerId, type WorkerInfoDto } from "@corvi/contracts/runners";
import {
  localWorkerOptions,
  remoteWorkerFacts,
  workerClient,
  workerConnected,
  workerFiles,
  workerRunning,
} from "@corvi/terminals/node/workers";
import { isDeviceActive } from "@corvi/configuration/devices";
import type { RemoteExecResult } from "@corvi/workers/node/remote";
import { containerRuntimeHere } from "@corvi/workers/node/containers";

import { runtimeConfig } from "../../capabilities/runtime.ts";
import { HARNESSES } from "../../harnesses/registry.ts";
import { availabilityOf, currentAvailabilityInputs } from "../../harnesses/server/availability.ts";
import { handoversNow } from "../../workers/server/handover.ts";
import { readHomes } from "../../workers/server/homes.ts";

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
