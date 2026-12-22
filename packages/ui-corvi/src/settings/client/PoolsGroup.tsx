import { type JSX, useEffect, useState } from "react";

import type { WorkerPoolDto } from "@corvi/contracts/pools";
import type { ContainerProfileChoiceDto, RunnerTargetDto, WorkerInfoDto } from "@corvi/contracts/runners";

import { apiClient } from "../../app-root/api.ts";
import { wholeNumberSetting } from "./CoreSections.tsx";
import { Field, Group } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/** A limit as it is typed: written while it is a whole number of at least one, and left as it was when
 * the field is left on anything else. */
function LimitInput({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
}): JSX.Element {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      type="number"
      min={1}
      aria-label={label}
      value={typed ?? value}
      onChange={(event) => {
        const text = event.target.value;
        const count = Number(text);
        if (text.trim() !== "" && Number.isInteger(count) && count >= 1) {
          setTyped(undefined);
          onChange(count);
        } else setTyped(text);
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

const labelsText = (selector: Readonly<Record<string, string>>): string =>
  Object.entries(selector)
    .map(([label, value]) => `${label}=${value}`)
    .join(", ");

const labelsOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(",")
      .map((pair) => pair.split("=").map((part) => part.trim()))
      .flatMap(([label, value]) => (label && value ? [[label, value]] : [])),
  );

/** The labels a pool's workers have, as `os=darwin, gpu=yes`: kept as typed until the field is left. */
function LabelsInput({
  label,
  selector,
  onChange,
}: {
  readonly label: string;
  readonly selector: Readonly<Record<string, string>>;
  readonly onChange: (selector: Record<string, string>) => void;
}): JSX.Element {
  const [typed, setTyped] = useState<string>();
  return (
    <input
      aria-label={label}
      placeholder="os=darwin, gpu=yes"
      value={typed ?? labelsText(selector)}
      onChange={(event) => {
        setTyped(event.target.value);
        onChange(labelsOf(event.target.value));
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

/** The choices of a pool's worker that are not one worker's name. */
const THIS_MACHINE = "";
const BY_LABELS = "\u0000labels";

const withoutWhere = ({ worker: _worker, selector: _selector, ...how }: RunnerTargetDto): RunnerTargetDto =>
  how;
const withoutHow = ({
  backend: _backend,
  container: _container,
  ...where
}: RunnerTargetDto): RunnerTargetDto => where;

function PoolRow({
  pool,
  workers,
  profiles,
  first,
  onChange,
  onUp,
  onRemove,
}: {
  readonly pool: WorkerPoolDto;
  readonly workers: readonly WorkerInfoDto[];
  readonly profiles: readonly ContainerProfileChoiceDto[];
  readonly first: boolean;
  readonly onChange: (pool: WorkerPoolDto) => void;
  readonly onUp: () => void;
  readonly onRemove: () => void;
}): JSX.Element {
  const { target } = pool;
  const named = pool.name === "" ? "the new pool" : pool.name;
  const away = workers.filter((worker) => !worker.local);
  const where =
    target.selector !== undefined
      ? BY_LABELS
      : target.worker === undefined || target.worker === "local"
        ? THIS_MACHINE
        : target.worker;
  const known =
    where === THIS_MACHINE ||
    where === BY_LABELS ||
    away.some((worker) => worker.name === where || worker.id === where);
  const how = target.container !== undefined ? "container" : (target.backend ?? "");
  const shown = profiles.find(
    (one) => target.container !== undefined && one.names.includes(target.container),
  );
  return (
    <li className="pool-setting" aria-label={`pool ${named}`}>
      <label>
        <span>Name</span>
        <input
          aria-label={`name of ${named}`}
          value={pool.name}
          placeholder="heavy"
          onChange={(event) => onChange({ ...pool, name: event.target.value })}
        />
      </label>
      <label>
        <span>Working at once</span>
        <LimitInput
          label={`working at once in ${named}`}
          value={pool.active}
          onChange={(active) => onChange({ ...pool, active, total: Math.max(active, pool.total) })}
        />
      </label>
      <label>
        <span>Open at once</span>
        <LimitInput
          label={`open at once in ${named}`}
          value={pool.total}
          onChange={(total) => onChange({ ...pool, total, active: Math.min(pool.active, total) })}
        />
      </label>
      <label>
        <span>On</span>
        <select
          aria-label={`worker of ${named}`}
          value={where}
          onChange={(event) => {
            const chosen = event.target.value;
            const rest = withoutWhere(target);
            onChange({
              ...pool,
              target:
                chosen === THIS_MACHINE
                  ? rest
                  : chosen === BY_LABELS
                    ? { ...rest, selector: {} }
                    : { ...rest, worker: chosen },
            });
          }}
        >
          <option value={THIS_MACHINE}>This machine</option>
          {away.map((worker) => (
            <option key={worker.id} value={target.worker === worker.id ? worker.id : worker.name}>
              {worker.name}
            </option>
          ))}
          {!known && <option value={where}>{where} (no such worker)</option>}
          <option value={BY_LABELS}>Workers with labels…</option>
        </select>
      </label>
      {target.selector !== undefined && (
        <label>
          <span>Labels</span>
          <LabelsInput
            label={`labels of ${named}`}
            selector={target.selector}
            onChange={(selector) => onChange({ ...pool, target: { ...withoutWhere(target), selector } })}
          />
        </label>
      )}
      <label>
        <span>What runs there</span>
        <select
          aria-label={`backend of ${named}`}
          value={how}
          onChange={(event) => {
            const chosen = event.target.value;
            const rest = withoutHow(target);
            onChange({
              ...pool,
              target:
                chosen === ""
                  ? rest
                  : { ...rest, backend: chosen === "container" ? ("container" as const) : ("host" as const) },
            });
          }}
        >
          <option value="">Everything</option>
          <option value="host">On the worker itself (host)</option>
          <option value="container">In a container</option>
        </select>
      </label>
      {how === "container" && (
        <label>
          <span>Container profile</span>
          <select
            aria-label={`container profile of ${named}`}
            value={shown?.reference ?? target.container ?? ""}
            onChange={(event) =>
              onChange({
                ...pool,
                target: {
                  ...withoutHow(target),
                  backend: "container",
                  ...(event.target.value === "" ? {} : { container: event.target.value }),
                },
              })
            }
          >
            <option value="">Any profile</option>
            {profiles.map((profile) => (
              <option key={profile.reference} value={profile.reference}>
                {profile.label}
              </option>
            ))}
            {target.container !== undefined && shown === undefined && (
              <option value={target.container}>{target.container} (no such profile)</option>
            )}
          </select>
        </label>
      )}
      <span className="row">
        <button type="button" className="choose" disabled={first} onClick={onUp}>
          Move up
        </button>
        <button type="button" className="remove" aria-label={`remove ${named}`} onClick={onRemove}>
          Remove
        </button>
      </span>
    </li>
  );
}

/** The worker pools of this scope: its own list, or the global one it inherits whole. */
export function PoolsGroup({
  scope,
  profiles,
}: {
  readonly scope: SettingsScope;
  readonly profiles: readonly ContainerProfileChoiceDto[] | undefined;
}): JSX.Element {
  const [workers, setWorkers] = useState<readonly WorkerInfoDto[]>([]);
  useEffect(() => {
    let shown = true;
    apiClient.terminals
      .workers()
      .then((found) => shown && setWorkers(found))
      // Without the list a pool still shows the worker it names.
      .catch(() => undefined);
    return () => {
      shown = false;
    };
  }, []);
  const own = scope.value("pools");
  const inherited = scope.at === "global" ? [] : (scope.inherited("pools") ?? []);
  const write = (pools: readonly WorkerPoolDto[]): void => {
    // At the global level no pools is what the default says; in a workspace it is a decision.
    if (pools.length === 0 && scope.at === "global") scope.drop("pools");
    else scope.set("pools", [...pools]);
  };
  const add = (): void => write([...(own ?? []), { name: "", target: {}, active: 2, total: 6 }]);
  return (
    <div role="group" aria-label="Pools">
      <Group
        label="Pools"
        hint={
          "How many sessions of a workspace may work, and be open, at once in one place. A script or a subagent an agent asks for waits when its pool is full, and starts by itself, oldest first; what you open yourself never waits, but counts. A session is in the first pool of the list it fits, and one that fits none has no limit." +
          (scope.at === "global"
            ? " Every workspace gets these limits for its own sessions, unless it has a list of its own."
            : "")
        }
      >
        {own === undefined && scope.at !== "global" && (
          <p className="hint">
            {inherited.length === 0
              ? "Global has no pools: nothing is limited."
              : `Global's: ${inherited.map((pool) => `${pool.name} (${pool.active} working, ${pool.total} open)`).join(", ")}.`}
          </p>
        )}
        {own?.length === 0 && <p className="hint">No pools here: nothing of this workspace is limited.</p>}
        {own !== undefined && own.length > 0 && (
          <ul className="pool-settings">
            {own.map((pool, index) => (
              <PoolRow
                key={index}
                pool={pool}
                workers={workers}
                profiles={profiles ?? []}
                first={index === 0}
                onChange={(next) => write(own.map((one, i) => (i === index ? next : one)))}
                onUp={() =>
                  write(own.map((one, i) => (i === index - 1 ? pool : i === index ? own[index - 1]! : one)))
                }
                onRemove={() => write(own.filter((_, i) => i !== index))}
              />
            ))}
          </ul>
        )}
        <div className="row">
          <button type="button" className="add" onClick={add}>
            + add a pool
          </button>
          {scope.at !== "global" && own === undefined && inherited.length > 0 && (
            <>
              <button type="button" className="choose" onClick={() => write(inherited)}>
                Start from Global&apos;s
              </button>
              <button type="button" className="choose" onClick={() => write([])}>
                No limits here
              </button>
            </>
          )}
          {scope.at !== "global" && own !== undefined && (
            <button type="button" className="choose" onClick={() => scope.drop("pools")}>
              Use Global&apos;s
            </button>
          )}
        </div>
      </Group>
      <Field
        label="Pools: cooldown, in seconds"
        hint="How long an agent keeps its working slot after it stops, so an answer you type straight away does not find another started in between. 0 frees the slot at once."
        value={scope.value("poolCooldownSeconds")?.toString()}
        placeholder={String(scope.inherited("poolCooldownSeconds") ?? 60)}
        locked={scope.lock("poolCooldownSeconds")}
        onChange={(raw) => wholeNumberSetting(scope, "poolCooldownSeconds", raw, 0)}
      />
    </div>
  );
}
