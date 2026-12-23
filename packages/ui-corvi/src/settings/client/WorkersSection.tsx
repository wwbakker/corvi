import { type JSX, useCallback, useEffect, useState } from "react";
import type { PairingCodeResponseDto } from "@corvi/contracts/devices";
import {
  BackendKind,
  DEFAULT_CONTAINER_PROFILE,
  type BuiltImagesDto,
  type ContainerProfileChoiceDto,
  type RemovedImagesDto,
  type RunnerTargetDto,
} from "@corvi/contracts/runners";
import { apiClient } from "../../app-root/api.ts";
import { PoolsGroup } from "./PoolsGroup.tsx";
import { Group } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/**
 * Settings › Workers: how a change's terminals, scripts and subagents are given somewhere to run. What
 * runs now is the Workers page's (`workers/WorkersPage.tsx`).
 *
 * Pairing another machine, and the images this machine's worker built for profiles' Containerfiles,
 * are the whole server's, so they are on the global level only. The rest is per scope: the pools
 * that limit how many sessions run at once; where terminals run when nothing nearer says (a change, a
 * script, a subagent profile or the new-terminal dialog can each say), with the container profiles
 * there are, which are files (`.container.md`) made and edited in the Configuration view; and the
 * values of the variables those profiles name, which are secrets and so stay in the settings. These
 * ride the draft and are written by the page's Save.
 */

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** Where another machine reaches this server: the address this page is open at, unless only this
 * machine has that one (the app's own), and then the one published to the tailnet. That one is asked for
 * only while this server listens for it: another Corvi on this machine may hold the published port.
 * Undefined when there is none. */
const addressForOthers = async (): Promise<string | undefined> => {
  if (!LOOPBACK.test(window.location.hostname)) return window.location.origin;
  if (!(await apiClient.settings.read()).remoteAccessStatus.listening) return undefined;
  const { publishedUrl } = await apiClient.tailscale.status();
  return publishedUrl?.replace(/\/$/, "");
};

/** Pairing a worker: a code made now, and the two commands to run on the machine it is for. */
function AddWorker({ onError }: { onError: (message: string) => void }): JSX.Element {
  const [code, setCode] = useState<PairingCodeResponseDto>();
  const [address, setAddress] = useState<string>();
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
      // An address that cannot be told is said below, as none: the code is good all the same.
      setAddress(await addressForOthers().catch(() => undefined));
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
  const commands = `bun run worker pair ${address ?? "<address>"} ${code.code}\nbun run worker start`;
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
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}.{" "}
        {address === undefined
          ? "Put an address in that the other machine can reach this server at: this page is open at one that only this machine has. Settings › Remote access can publish one."
          : "The address must be one that machine can reach this server at."}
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

/** Another machine as a worker of this server. */
function Pairing(): JSX.Element {
  const [error, setError] = useState<string>();
  return (
    <Group label="Another machine as a worker">
      {error !== undefined && <div className="error-banner">{error}</div>}
      <AddWorker onError={setError} />
    </Group>
  );
}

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
  onWorkers,
}: {
  scope: SettingsScope;
  /** The workspace the scope is, as saved; undefined at the global level. */
  workspaceId: string | undefined;
  /** Go to the Configuration view, past the page's leave guard. */
  onConfiguration: () => void;
  /** Go to the Workers page, past the same guard. */
  onWorkers: () => void;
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
      <p className="hint">
        The workers there are, how busy each pool is and what waits are on the{" "}
        <button type="button" className="link" onClick={onWorkers}>
          Workers page
        </button>
        .
      </p>
      {scope.at === "global" && <Pairing />}
      <PoolsGroup scope={scope} profiles={profiles} />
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
      {scope.at === "global" && <BuiltImages />}
    </div>
  );
}
