/** The workers of one server: what each has, what it holds, and, for this server's own, taking one
 * out. A remote workspace's workers are its server's to manage, so they are only shown. */
import { type JSX, useCallback, useEffect, useState } from "react";

import type { WorkerInfoDto } from "@corvi/contracts/runners";

import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import { useSourceAvailability, useSourceClient } from "../app-root/sources/sources.ts";

/** How often the list is read again: a worker that is being paired appears without a reload. */
const EVERY_MS = 5000;

/** The workers of a source's server, read again every few seconds, and at once by `refresh`. */
export const useWorkers = (
  source: string,
): {
  readonly workers: readonly WorkerInfoDto[] | undefined;
  readonly error: string | undefined;
  readonly refresh: () => Promise<void>;
} => {
  const client = useSourceClient(source);
  const { status, generation } = useSourceAvailability(source);
  const blocked = status._tag !== "available";
  const [workers, setWorkers] = useState<readonly WorkerInfoDto[]>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async (): Promise<void> => {
    if (blocked) return;
    try {
      setWorkers(await client.terminals.workers());
      setError(undefined);
    } catch (e) {
      if (gateFailureOf(e) !== undefined) return; // the banner explains, not this one
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [client, blocked, generation]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), EVERY_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  return { workers, error, refresh };
};

const workerLine = (worker: WorkerInfoDto): string => {
  const labels = Object.entries(worker.labels).map(([label, value]) => `${label}=${value}`);
  return [
    worker.backends.length === 0 ? "no backends" : `backends: ${worker.backends.join(", ")}`,
    ...(worker.runtime === undefined ? [] : [`container runtime: ${worker.runtime}`]),
    ...(worker.harnesses.length === 0 ? [] : [`harnesses: ${worker.harnesses.join(", ")}`]),
    ...(labels.length === 0 ? [] : [`labels: ${labels.join(", ")}`]),
    `${worker.sessions} ${worker.sessions === 1 ? "session" : "sessions"}`,
  ].join(" · ");
};

/** What is asked before a worker is revoked or given up, and what each loses. */
type Asked = { readonly worker: WorkerInfoDto; readonly action: "revoke" | "give up" };

const changesOn = (worker: WorkerInfoDto): string => {
  const changes = worker.changes ?? [];
  return changes.length === 0 ? "" : changes.join(", ");
};

export function WorkerList({
  source,
  workers,
  readError,
  refresh,
}: {
  /** The server they are of: `""` is this one. */
  readonly source: string;
  readonly workers: readonly WorkerInfoDto[] | undefined;
  readonly readError: string | undefined;
  readonly refresh: () => Promise<void>;
}): JSX.Element {
  const client = useSourceClient(source);
  const local = source === "";
  const [failed, setFailed] = useState<string>();
  const [asked, setAsked] = useState<Asked>();
  const [busy, setBusy] = useState(false);
  const error = failed ?? readError;
  const act = async ({ worker, action }: Asked): Promise<void> => {
    setBusy(true);
    setFailed(undefined);
    try {
      if (action === "revoke") await client.devices.revoke(worker.id);
      else await client.terminals.giveUpWorker(worker.id);
      setAsked(undefined);
      await refresh();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error !== undefined && <div className="error-banner">{error}</div>}
      {workers === undefined && error === undefined && <p className="hint">Asking the workers…</p>}
      <ul className="worker-list" aria-label="worker list">
        {workers?.map((worker) => (
          <li key={worker.id} className="worker" data-connected={worker.connected}>
            <span className="worker-name">
              {worker.name}
              {worker.local && (
                <span className="hint"> — {local ? "this machine" : "that server's machine"}</span>
              )}
            </span>
            <span className={worker.connected ? "worker-state" : "worker-state unreachable"}>
              {worker.connected ? "connected" : "unreachable"}
            </span>
            <small>{worker.connected || worker.local ? workerLine(worker) : "not connected now"}</small>
            {changesOn(worker) !== "" && (
              <small>
                Holds the checkouts of: {changesOn(worker)}. They come back when the last session there ends.
              </small>
            )}
            {worker.moving?.map((move) => (
              <small key={move.change}>
                Copying the checkouts of {move.change}: {move.step}…
              </small>
            ))}
            {worker.local && !worker.backends.includes("container") && (
              <small className="hint">
                No container backend: neither docker nor podman answered here. A session asked to run in a
                container is refused, never run on the host instead.
              </small>
            )}
            {worker.differences.map((difference) => (
              <small key={difference} className="warning">
                {difference}
              </small>
            ))}
            {local && !worker.local && asked?.worker.id !== worker.id && (
              <span className="row">
                {!worker.connected && changesOn(worker) !== "" && (
                  <button
                    type="button"
                    className="choose"
                    onClick={() => setAsked({ worker, action: "give up" })}
                  >
                    Give up
                  </button>
                )}
                <button
                  type="button"
                  className="remove"
                  onClick={() => setAsked({ worker, action: "revoke" })}
                >
                  Revoke
                </button>
              </span>
            )}
            {asked?.worker.id === worker.id && (
              <span className="row" role="alert">
                <small className="warning">
                  {asked.action === "revoke"
                    ? "Revoke this worker? It is cut off now and cannot connect again. Sessions on it keep running there, out of reach."
                    : "Give up this worker for now? It stays paired."}
                  {changesOn(worker) !== "" &&
                    ` The changes ${changesOn(worker)} go on from the copy last handed over to this server: what was done on the worker since is not brought back.`}
                </small>
                <button type="button" className="remove" disabled={busy} onClick={() => void act(asked)}>
                  {asked.action === "revoke" ? "Revoke it" : "Give it up"}
                </button>
                <button type="button" className="choose" disabled={busy} onClick={() => setAsked(undefined)}>
                  Keep it
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
