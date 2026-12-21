import { type JSX, useCallback, useEffect, useState } from "react";
import type { PairingCodeResponseDto } from "@corvi/contracts/devices";
import {
  BackendKind,
  DEFAULT_CONTAINER_PROFILE,
  type BuiltImagesDto,
  type ContainerProfileChoiceDto,
  type RemovedImagesDto,
  type RunnerTargetDto,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";
import { apiClient } from "../../app-root/api.ts";
import { Group } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/**
 * Workers: where a change's terminals, scripts and subagents run. A worker holds the sessions; the
 * one on this machine is always there. Each says which backends it has: `host` runs a session on
 * the worker itself, `container` in a container there, which needs a container runtime.
 *
 * Four things are on this page. The workers, read from the server on each visit, and the images
 * this machine's worker built for profiles' Containerfiles, the unused of which it can remove. Where this
 * scope's terminals run when nothing nearer says (a change, a script, a subagent profile or the
 * new-terminal dialog can each say), with the container profiles there are: those are files
 * (`.container.md`), made and edited in the Configuration view. And the values of the variables
 * those profiles name, which are secrets and so stay in the settings. The last two ride the draft
 * and are written by the page's Save.
 */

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

/** Pairing a worker: a code made now, and the two commands to run on the machine it is for. */
function AddWorker({ onError }: { onError: (message: string) => void }): JSX.Element {
  const [code, setCode] = useState<PairingCodeResponseDto>();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (code === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [code]);
  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      setCode(await apiClient.devices.createWorkerPairingCode());
      setCopied(false);
      setNow(Date.now());
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const seconds = code === undefined ? 0 : Math.max(0, Math.floor((Date.parse(code.expiresAt) - now) / 1000));
  if (code === undefined || seconds === 0)
    return (
      <div className="row">
        <button type="button" className="create" onClick={() => void create()} disabled={busy}>
          {busy ? "Creating…" : "Add a worker"}
        </button>
        <small>
          {code === undefined
            ? "Makes a code for one other machine, which then runs sessions for this server."
            : "That code has expired. Make another."}
        </small>
      </div>
    );
  const commands = `bun run worker pair ${window.location.origin} ${code.code}\nbun run worker start`;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(commands);
      setCopied(true);
    } catch {
      onError("could not copy the commands");
    }
  };
  return (
    <div className="field" aria-label="add a worker">
      <small>
        On the other machine, in a checkout of Corvi, run these. The code works once and expires in{" "}
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}. The address must be one that
        machine can reach this server at.
      </small>
      <pre className="pairing-code">{commands}</pre>
      <div className="row">
        <button type="button" className="choose" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="choose" onClick={() => setCode(undefined)}>
          Done
        </button>
      </div>
    </div>
  );
}

/** What is asked before a worker is revoked or given up, and what each loses. */
type Asked = { readonly worker: WorkerInfoDto; readonly action: "revoke" | "give up" };

const changesOn = (worker: WorkerInfoDto): string => {
  const changes = worker.changes ?? [];
  return changes.length === 0 ? "" : changes.join(", ");
};

/** What is being removed when no one image is: no tag reads so. */
const ALL_UNUSED = "unused";

/** The images this machine's worker built for profiles' Containerfiles: which profile files build
 * each now, and removing one, or all that none does and no container uses. */
function BuiltImages(): JSX.Element {
  const [listed, setListed] = useState<BuiltImagesDto>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RemovedImagesDto>();
  const refresh = useCallback(async (signal?: AbortSignal): Promise<void> => {
    try {
      const found = await apiClient.terminals.builtImages(signal === undefined ? undefined : { signal });
      if (signal?.aborted === true) return;
      setListed(found);
      setError(undefined);
    } catch (e) {
      if (signal?.aborted !== true) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const asking = new AbortController();
    void refresh(asking.signal);
    return () => asking.abort();
  }, [refresh]);
  const unused = (listed?.images ?? []).filter((image) => !image.inUse && image.profiles.length === 0);
  const start = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      setListed(await apiClient.terminals.startAndListImages());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const [removing, setRemoving] = useState<string>();
  /** Remove one image by its tag, or with none given every unused one. */
  const remove = async (tag?: string): Promise<void> => {
    setBusy(true);
    setRemoving(tag ?? ALL_UNUSED);
    setError(undefined);
    setResult(undefined);
    try {
      setResult(
        tag === undefined
          ? await apiClient.terminals.removeUnusedImages()
          : await apiClient.terminals.removeImage(tag),
      );
      await refresh();
    } catch (e) {
      // What was refused is not as the page had it: show how it is, and then why.
      await refresh();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(undefined);
      setBusy(false);
    }
  };
  return (
    <Group
      label="Built images"
      hint="Each profile whose body is a Containerfile is built into an image named by its text, so an edited profile leaves its old image behind. One no profile file builds now and no container uses can go: it is built again if that text is asked for. Remove one a profile builds to have the next container build it from the start, for example when a program could not be installed."
    >
      {error !== undefined && <div className="error-banner">{error}</div>}
      {listed === undefined && error === undefined && <p className="hint">Asking the worker…</p>}
      {listed?.problem !== undefined && <p className="hint">{listed.problem}</p>}
      {listed?.stopped === true && (
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void start()}>
            {busy ? "Starting…" : "Start the worker"}
          </button>
        </div>
      )}
      {listed !== undefined && listed.problem === undefined && listed.images.length === 0 && (
        <p className="hint">None built yet.</p>
      )}
      {listed !== undefined && listed.images.length > 0 && (
        <ul className="worker-list" aria-label="built images">
          {listed.images.map((image) => (
            <li key={image.tag} className="worker">
              <span className="worker-name">
                {image.profiles.length > 0 ? (
                  image.profiles.map((profile) => profile.label).join(", ")
                ) : (
                  <span className="hint">no profile builds it now</span>
                )}
              </span>
              <span className="worker-state">{image.size}</span>
              <small>
                {image.tag} · built {image.created}
                {image.inUse ? " · a container was made from it" : ""}
              </small>
              {!image.inUse && (
                <span className="row">
                  <button
                    type="button"
                    className="remove"
                    aria-label={`Remove ${image.tag}`}
                    disabled={busy}
                    onClick={() => void remove(image.tag)}
                  >
                    {removing === image.tag ? "Removing…" : "Remove"}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {listed !== undefined && listed.images.length > 0 && (
        <div className="row">
          <button type="button" disabled={busy || unused.length === 0} onClick={() => void remove()}>
            {removing === ALL_UNUSED ? "Removing…" : `Remove unused (${unused.length})`}
          </button>
        </div>
      )}
      {result !== undefined && (
        <p className="hint" role="status">
          {result.removed.length === 1 ? "Removed 1 image." : `Removed ${result.removed.length} images.`}
          {result.failed.map((one) => ` ${one.tag}: ${one.reason}.`).join("")}
        </p>
      )}
    </Group>
  );
}

function WorkerList(): JSX.Element {
  const [workers, setWorkers] = useState<readonly WorkerInfoDto[]>();
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<Asked>();
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setWorkers(await apiClient.terminals.workers());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    // A worker that is being paired appears without a reload.
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const act = async ({ worker, action }: Asked): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      if (action === "revoke") await apiClient.devices.revoke(worker.id);
      else await apiClient.terminals.giveUpWorker(worker.id);
      setAsked(undefined);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group label="Workers">
      {error !== undefined && <div className="error-banner">{error}</div>}
      {workers === undefined && error === undefined && <p className="hint">Asking the workers…</p>}
      <ul className="worker-list" aria-label="worker list">
        {workers?.map((worker) => (
          <li key={worker.id} className="worker" data-connected={worker.connected}>
            <span className="worker-name">
              {worker.name}
              {worker.local && <span className="hint"> — this machine</span>}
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
            {!worker.local && asked?.worker.id !== worker.id && (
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
      <AddWorker onError={setError} />
    </Group>
  );
}

/** Where this scope's terminals run: the backend, and the container profile with it. */
function DefaultRunner({
  scope,
  profiles,
}: {
  scope: SettingsScope;
  /** The profile files there are, by label; undefined while they are asked for. */
  profiles: readonly ContainerProfileChoiceDto[] | undefined;
}): JSX.Element {
  const own: RunnerTargetDto = scope.value("runner") ?? {};
  const inherited: RunnerTargetDto = scope.at === "global" ? {} : (scope.inherited("runner") ?? {});
  const write = (next: RunnerTargetDto): void => {
    if (Object.keys(next).length === 0) scope.drop("runner");
    else scope.set("runner", next);
  };
  const fallback = inherited.backend ?? (inherited.container !== undefined ? "container" : "host");
  const backend = own.backend ?? (own.container !== undefined ? "container" : undefined);
  // A stored reference is shown as the file it names, in whichever form it is written: the server
  // says which names name each file. One no file answers is still shown, as what it says, and the
  // save keeps it; while the files are asked for, it is shown as it is written.
  const container = own.container;
  const stored = container === undefined ? undefined : profiles?.find((one) => one.names.includes(container));
  const choices = [
    ...(profiles ?? []).map((one) =>
      one === stored ? { ...one, reference: own.container ?? one.reference } : one,
    ),
    ...(own.container === undefined || stored !== undefined
      ? []
      : [
          {
            reference: own.container,
            label: profiles === undefined ? own.container : `${own.container} (no such profile)`,
          },
        ]),
  ];
  return (
    <Group
      label="Where terminals run"
      hint="For every terminal, script window and subagent of a change here, unless the change, the script, the subagent profile or the new-terminal dialog says otherwise. A container needs every checkout of the change to be a clone."
    >
      <div className="row">
        <select
          aria-label="backend"
          value={backend ?? ""}
          onChange={(event) => {
            const { backend: _backend, container: _container, ...rest } = own;
            const chosen = event.target.value;
            write(chosen === "" ? rest : { ...rest, backend: chosen === "container" ? "container" : "host" });
          }}
        >
          <option value="">
            {scope.at === "global" ? "Default" : "Global's"} ({fallback})
          </option>
          {BackendKind.literals.map((kind) => (
            <option key={kind} value={kind}>
              {kind === "host" ? "On the worker itself (host)" : "In a container"}
            </option>
          ))}
        </select>
        {backend === "container" && (
          <select
            aria-label="container profile"
            value={own.container ?? ""}
            onChange={(event) => {
              const { container: _container, ...rest } = own;
              write(event.target.value === "" ? rest : { ...rest, container: event.target.value });
            }}
          >
            <option value="">{inherited.container ?? `${DEFAULT_CONTAINER_PROFILE} (Corvi's own)`}</option>
            {choices.map((choice) => (
              <option key={choice.reference} value={choice.reference}>
                {choice.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </Group>
  );
}

/** A name that is a key of a record: a variable's. What is typed is the input's own
 * until it is a name no other row has, so typing through a name that exists ("node" on the way to
 * "node-20") never lays two rows on one key. A name that is taken is said, and not written. */
function NameInput({
  label,
  name,
  placeholder,
  taken,
  onRename,
}: {
  label: string;
  name: string;
  placeholder: string;
  taken: readonly string[];
  onRename: (name: string) => void;
}): JSX.Element {
  const [typed, setTyped] = useState<string>();
  const shown = typed ?? name;
  const clash = typed !== undefined && typed !== name && taken.includes(typed);
  return (
    <>
      <input
        aria-label={label}
        aria-invalid={clash}
        value={shown}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          if (taken.includes(next)) return setTyped(next);
          setTyped(undefined);
          onRename(next);
        }}
        // Left on a name that is taken: the row keeps the name it had.
        onBlur={() => setTyped(undefined)}
      />
      {clash && <small className="warning">Another one is called {typed}.</small>}
    </>
  );
}

/** The values of the variables container profiles name (`env:`), for this scope. Each is a
 * secret: the page is given a mask, and saving the mask keeps what is stored. */
function ContainerVariables({ scope }: { scope: SettingsScope }): JSX.Element {
  const own = Object.entries(scope.value("containerVariables") ?? {});
  const inherited =
    scope.at === "global"
      ? []
      : Object.keys(scope.inherited("containerVariables") ?? {}).filter(
          (name) => !own.some(([key]) => key === name),
        );
  const write = (pairs: [string, string][]): void => {
    if (pairs.length === 0) scope.drop("containerVariables");
    else scope.set("containerVariables", Object.fromEntries(pairs));
  };
  return (
    <div role="group" aria-label="Container variables">
      <Group
        label="Container variables"
        hint={
          scope.at === "global"
            ? "The values of the variables a container profile names in its env list, for every workspace. Each is stored in the settings file and never shown again: it reads as a mask here, and saving the mask keeps what is stored."
            : "This workspace's values; one Global also has is replaced here. Each is stored in the settings file and never shown again."
        }
      >
        {own.map(([key, value], index) => (
          <div className="row" key={index}>
            <NameInput
              label="variable name"
              name={key}
              placeholder="NPM_TOKEN"
              taken={own.filter((_, i) => i !== index).map((pair) => pair[0])}
              onRename={(next) => write(own.map((pair, i) => (i === index ? [next, pair[1]] : pair)))}
            />
            <input
              aria-label={`${key} value`}
              type="password"
              value={value}
              onChange={(event) =>
                write(own.map((pair, i) => (i === index ? [pair[0], event.target.value] : pair)))
              }
            />
            <button
              className="remove"
              title="remove"
              onClick={() => write(own.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        ))}
        {inherited.map((name) => (
          <div className="row" key={`inherited-${name}`}>
            <input value={name} disabled aria-label={`${name} (inherited)`} />
            <span className="hint">— inherited from Global</span>
          </div>
        ))}
        <button className="add" onClick={() => write([...own, ["", ""]])}>
          + add a variable
        </button>
      </Group>
    </div>
  );
}

export function WorkersSection({
  scope,
  workspaceId,
  onConfiguration,
}: {
  scope: SettingsScope;
  /** The workspace the scope is, as saved; undefined at the global level. */
  workspaceId: string | undefined;
  /** Go to the Configuration view, past the page's leave guard. */
  onConfiguration: () => void;
}): JSX.Element {
  const [profiles, setProfiles] = useState<readonly ContainerProfileChoiceDto[]>();
  useEffect(() => {
    const asking = new AbortController();
    apiClient.terminals
      .containerProfiles(scope.at === "global" ? undefined : workspaceId, { signal: asking.signal })
      .then((found) => !asking.signal.aborted && setProfiles(found))
      .catch(() => !asking.signal.aborted && setProfiles([]));
    return () => asking.abort();
  }, [scope.at, workspaceId]);
  return (
    <div className="form" aria-label="workers">
      <p className="hint">
        A container here is an environment, not a boundary: the agent in it works on the change&apos;s own
        files with your own login for its program, and can reach Corvi as any pane can. It keeps the rest of
        your home directory and this machine&apos;s programs out of the way; it does not confine an agent.
      </p>
      <WorkerList />
      <BuiltImages />
      <DefaultRunner scope={scope} profiles={profiles} />
      <p className="hint">
        Container profiles are files (<code>node.container.md</code>, the Containerfile as its body): make and
        edit them in the{" "}
        <button type="button" className="link" onClick={onConfiguration}>
          Configuration view
        </button>
        , in a workspace or in a repository&apos;s <code>.corvi/</code>.
      </p>
      <ContainerVariables scope={scope} />
    </div>
  );
}
