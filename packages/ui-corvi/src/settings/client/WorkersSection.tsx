import { type JSX, useCallback, useEffect, useState } from "react";
import type { PairingCodeResponseDto } from "@corvi/contracts/devices";
import {
  BackendKind,
  DEFAULT_CONTAINER_PROFILE,
  type ContainerProfileDto,
  type ContainerProfilesDto,
  type RunnerTargetDto,
  type WorkerInfoDto,
} from "@corvi/contracts/runners";
import { apiClient } from "../../app-root/api.ts";
import {
  mountLine,
  mountOf,
  portsOf,
  sourceOf,
  withSource,
  type ProfileSource,
} from "../containerProfiles.ts";
import { Group, ListEditor } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/**
 * Workers: where a change's terminals, scripts and subagents run. A worker holds the sessions; the
 * one on this machine is always there. Each says which backends it has: `host` runs a session on
 * the worker itself, `container` in a container there, which needs a container runtime.
 *
 * Three things are on this page. The workers, read from the server on each visit. Where this
 * scope's terminals run when nothing nearer says (a change, a script, a subagent profile or the
 * new-terminal dialog can each say). And the container profiles a container backend can be asked
 * for, by name. The last two ride the draft and are written by the page's Save.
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
  profiles: readonly string[];
}): JSX.Element {
  const own: RunnerTargetDto = scope.value("runner") ?? {};
  const inherited: RunnerTargetDto = scope.at === "global" ? {} : (scope.inherited("runner") ?? {});
  const write = (next: RunnerTargetDto): void => {
    if (Object.keys(next).length === 0) scope.drop("runner");
    else scope.set("runner", next);
  };
  const fallback = inherited.backend ?? (inherited.container !== undefined ? "container" : "host");
  const backend = own.backend ?? (own.container !== undefined ? "container" : undefined);
  const names = [...new Set([DEFAULT_CONTAINER_PROFILE, ...profiles])];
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
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
      </div>
    </Group>
  );
}

const SOURCE_LABELS: Readonly<Record<ProfileSource, string>> = {
  corvi: "Corvi's own Containerfile",
  image: "An image",
  containerfile: "A Containerfile",
};

/** A name that is a key of a record: a profile's, a variable's. What is typed is the input's own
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

function ProfileEditor({
  name,
  taken,
  profile,
  onRename,
  onChange,
  onRemove,
}: {
  name: string;
  /** The names the other profiles of this scope have. */
  taken: readonly string[];
  profile: ContainerProfileDto;
  onRename: (name: string) => void;
  onChange: (profile: ContainerProfileDto) => void;
  onRemove: () => void;
}): JSX.Element {
  const source = sourceOf(profile);
  const env = Object.entries(profile.env ?? {});
  const writeEnv = (pairs: [string, string][]): void => {
    const { env: _env, ...rest } = profile;
    onChange(pairs.length === 0 ? rest : { ...rest, env: Object.fromEntries(pairs) });
  };
  return (
    <fieldset className="container-profile" aria-label={`container profile ${name}`}>
      <div className="row">
        <NameInput label="profile name" name={name} placeholder="node" taken={taken} onRename={onRename} />
        <button className="remove" title="remove this profile" onClick={onRemove}>
          ×
        </button>
      </div>
      <div className="row">
        <select
          aria-label="made from"
          value={source}
          onChange={(event) => onChange(withSource(profile, event.target.value as ProfileSource, ""))}
        >
          {(Object.keys(SOURCE_LABELS) as ProfileSource[]).map((one) => (
            <option key={one} value={one}>
              {SOURCE_LABELS[one]}
            </option>
          ))}
        </select>
        {source !== "corvi" && (
          <input
            aria-label={source === "image" ? "image" : "Containerfile"}
            value={(source === "image" ? profile.image : profile.containerfile) ?? ""}
            placeholder={source === "image" ? "node:24" : "~/containers/project/Containerfile"}
            onChange={(event) => onChange(withSource(profile, source, event.target.value))}
          />
        )}
      </div>
      <ListEditor
        label="Mounts"
        hint="Beside what every container of a change gets (the change's directory, the agent programs' own state, Corvi's command line). One per row: a directory, directory:where-inside, and :ro after either for read only."
        values={(profile.mounts ?? []).map(mountLine)}
        placeholder="~/.cache/npm:/cache:ro"
        onChange={(lines) => {
          const { mounts: _mounts, ...rest } = profile;
          onChange(lines.length === 0 ? rest : { ...rest, mounts: lines.map(mountOf) });
        }}
      />
      <ListEditor
        label="Ports"
        hint="Published on the worker's own loopback, under the same number."
        values={(profile.ports ?? []).map(String)}
        placeholder="3000"
        onChange={(values) => {
          const { ports: _ports, ...rest } = profile;
          const ports = portsOf(values);
          onChange(ports.length === 0 ? rest : { ...rest, ports });
        }}
      />
      <Group
        label="Variables"
        hint="Set inside the container. A value is stored in the settings file and never shown again: it reads as a mask here, and saving the mask keeps what is stored."
      >
        {env.map(([key, value], index) => (
          <div className="row" key={index}>
            <NameInput
              label="variable name"
              name={key}
              placeholder="NPM_TOKEN"
              taken={env.filter((_, i) => i !== index).map((p) => p[0])}
              onRename={(next) => writeEnv(env.map((p, i) => (i === index ? [next, p[1]] : p)))}
            />
            <input
              aria-label={`${key} value`}
              type="password"
              value={value}
              onChange={(e) => writeEnv(env.map((p, i) => (i === index ? [p[0], e.target.value] : p)))}
            />
            <button
              className="remove"
              title="remove"
              onClick={() => writeEnv(env.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        ))}
        <button className="add" onClick={() => writeEnv([...env, ["", ""]])}>
          + add
        </button>
      </Group>
    </fieldset>
  );
}

export function WorkersSection({ scope }: { scope: SettingsScope }): JSX.Element {
  const own: ContainerProfilesDto = scope.value("containers") ?? {};
  const inherited: ContainerProfilesDto = scope.at === "global" ? {} : (scope.inherited("containers") ?? {});
  const entries = Object.entries(own);
  const write = (pairs: [string, ContainerProfileDto][]): void => {
    if (pairs.length === 0) scope.drop("containers");
    else scope.set("containers", Object.fromEntries(pairs));
  };
  const inheritedNames = Object.keys(inherited).filter((name) => !Object.hasOwn(own, name));
  const freshName = (): string => {
    const taken = new Set([...Object.keys(own), ...Object.keys(inherited)]);
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? "profile" : `profile-${n}`;
      if (!taken.has(name)) return name;
    }
  };
  return (
    <div className="form" aria-label="workers">
      <p className="hint">
        A container here is an environment, not a boundary: the agent in it works on the change&apos;s own
        files with your own login for its program, and can reach Corvi as any pane can. It keeps the rest of
        your home directory and this machine&apos;s programs out of the way; it does not confine an agent.
      </p>
      <WorkerList />
      <DefaultRunner scope={scope} profiles={[...Object.keys(own), ...inheritedNames]} />
      <Group
        label="Container profiles"
        hint={
          scope.at === "global"
            ? "What a container backend can be asked for, by name. A profile called default replaces Corvi's own."
            : "This workspace's own profiles; one with a name Global also has replaces Global's here."
        }
      >
        {entries.map(([name, profile], index) => (
          <ProfileEditor
            key={index}
            name={name}
            taken={entries.filter((_, i) => i !== index).map((pair) => pair[0])}
            profile={profile}
            onRename={(next) => write(entries.map((pair, i) => (i === index ? [next, pair[1]] : pair)))}
            onChange={(next) => write(entries.map((pair, i) => (i === index ? [pair[0], next] : pair)))}
            onRemove={() => write(entries.filter((_, i) => i !== index))}
          />
        ))}
        {inheritedNames.map((name) => (
          <div className="row" key={`inherited-${name}`}>
            <input value={name} disabled aria-label={`${name} (inherited)`} />
            <span className="hint">— inherited from Global</span>
          </div>
        ))}
        <button className="add" onClick={() => write([...entries, [freshName(), {}]])}>
          + add a profile
        </button>
      </Group>
    </div>
  );
}
