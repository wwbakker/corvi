/**
 * Settings › Runs on: the machines and pools a workspace may use, in order, and whether its sessions run
 * directly on the machine or in a container. The machines themselves, and their limits, are the Machines
 * page's (`machines/MachinesPage.tsx`); container profiles are files, made in the Configuration view.
 */
import { type JSX, useEffect, useState } from "react";

import {
  DEFAULT_CONTAINER_PROFILE,
  type ContainerProfileChoiceDto,
  type SessionEnvironmentChoiceDto,
} from "@corvi/contracts/runners";
import { DEFAULT_RUNS_ON, type MachineStatusDto } from "@corvi/contracts/machines";
import { poolLabel, poolNamed, type PoolOnMachine } from "@corvi/terminals/machines";

import { apiClient } from "../../app-root/api.ts";
import { useHere } from "../../machines/here.ts";
import { settingsOfMachines } from "../../machines/model.ts";
import { wholeNumberSetting } from "./CoreSections.tsx";
import { Field, Group } from "./SettingsFields.tsx";
import type { SettingsScope } from "./settingsScope.ts";

/** Every pool there is, by the shortest reference to it: a machine's first is the machine. */
const poolsOf = (
  machines: readonly MachineStatusDto[],
): readonly (PoolOnMachine & { readonly reference: string })[] =>
  machines.flatMap((machine) =>
    machine.pools.map((pool, index) => ({
      machine,
      pool: { name: pool.name },
      reference: index === 0 ? machine.id : pool.reference,
    })),
  );

function Machines({
  scope,
  onMachines,
}: {
  readonly scope: SettingsScope;
  readonly onMachines: () => void;
}): JSX.Element {
  const here = useHere();
  const [machines, setMachines] = useState<readonly MachineStatusDto[]>();
  useEffect(() => {
    const asking = new AbortController();
    apiClient.machines
      .list({ signal: asking.signal })
      .then((found) => !asking.signal.aborted && setMachines(found.machines))
      // Without the list each row says what is stored.
      .catch(() => !asking.signal.aborted && setMachines([]));
    return () => asking.abort();
  }, []);
  const own = scope.value("runsOn");
  const shown = own ?? scope.inherited("runsOn") ?? DEFAULT_RUNS_ON;
  // The server's own machine reads as the page calls it.
  const named = (machines ?? []).map((machine) =>
    machine.local ? { ...machine, name: here.title } : machine,
  );
  const settings = settingsOfMachines(named);
  const same = (one: string, other: string): boolean => {
    const [a, b] = [poolNamed(one, named, settings), poolNamed(other, named, settings)];
    return (
      one === other || (a !== undefined && a.machine.id === b?.machine.id && a.pool.name === b.pool.name)
    );
  };
  const labelOf = (reference: string): string => {
    const found = poolNamed(reference, named, settings);
    if (found !== undefined) return poolLabel(found, settings);
    return machines === undefined ? reference : `${reference} (not there any more)`;
  };
  const write = (next: readonly string[]): void => scope.set("runsOn", [...next]);
  const left = poolsOf(named).filter((pool) => !shown.some((one) => same(one, pool.reference)));
  return (
    <Group label="Machines" hint="New work runs in the first. A script or a subagent can ask for another.">
      {scope.at !== "global" && (
        <small className="hint">
          {own === undefined ? (
            `inherited from ${here.name}`
          ) : (
            <button type="button" className="link" onClick={() => scope.drop("runsOn")}>
              use {here.name}&apos;s
            </button>
          )}
        </small>
      )}
      {shown.length === 0 && <p className="warning">No machine: nothing can start here.</p>}
      <ol className="runs-on" aria-label="machines it runs on">
        {shown.map((reference, index) => (
          <li key={reference} className="row">
            <span>{labelOf(reference)}</span>
            <button
              type="button"
              className="choose"
              aria-label={`Move ${labelOf(reference)} up`}
              disabled={index === 0}
              onClick={() =>
                write([...shown.slice(0, index - 1), reference, shown[index - 1]!, ...shown.slice(index + 1)])
              }
            >
              Move up
            </button>
            <button
              type="button"
              className="remove"
              aria-label={`Remove ${labelOf(reference)}`}
              onClick={() => write(shown.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </li>
        ))}
      </ol>
      <div className="row">
        {left.length > 0 && (
          <select
            aria-label="add a machine or pool"
            value=""
            onChange={(event) => write([...shown, event.target.value])}
          >
            <option value="">+ add…</option>
            {left.map((pool) => (
              <option key={pool.reference} value={pool.reference}>
                {poolLabel(pool, settings)}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="link" onClick={onMachines}>
          Machines
        </button>
      </div>
    </Group>
  );
}

/** Whether sessions run directly on the machine, or in a container, and which. */
function Environment({
  scope,
  profiles,
  onConfiguration,
}: {
  readonly scope: SettingsScope;
  /** The profile files there are, by label; undefined while they are asked for. */
  readonly profiles: readonly ContainerProfileChoiceDto[] | undefined;
  readonly onConfiguration: () => void;
}): JSX.Element {
  const here = useHere();
  const own: SessionEnvironmentChoiceDto = scope.value("runner") ?? {};
  const inherited: SessionEnvironmentChoiceDto =
    scope.at === "global" ? {} : (scope.inherited("runner") ?? {});
  const write = (next: SessionEnvironmentChoiceDto): void => {
    if (Object.keys(next).length === 0) scope.drop("runner");
    else scope.set("runner", next);
  };
  const kindOf = ({ backend, container }: SessionEnvironmentChoiceDto): "host" | "container" | undefined =>
    backend ?? (container !== undefined ? "container" : undefined);
  const chosen = kindOf(own);
  const fallback = kindOf(inherited) === "container" ? "in a container" : "directly on the machine";
  // A stored reference is shown as the file it names, in whichever form it is written. One no file
  // answers is still shown, as what it says, and the save keeps it.
  const { container } = own;
  const stored = container === undefined ? undefined : profiles?.find((one) => one.names.includes(container));
  const choices = [
    ...(profiles ?? []).map((one) =>
      one === stored ? { ...one, reference: container ?? one.reference } : one,
    ),
    ...(container === undefined || stored !== undefined
      ? []
      : [
          {
            reference: container,
            label: profiles === undefined ? container : `${container} (no such profile)`,
          },
        ]),
  ];
  return (
    <Group
      label="Directly or in a container"
      hint="In a container, every checkout of a change has to be a clone."
    >
      <div className="row">
        <select
          aria-label="directly or in a container"
          value={chosen ?? ""}
          onChange={(event) => {
            const next = event.target.value;
            write(next === "" ? {} : { backend: next === "container" ? "container" : "host" });
          }}
        >
          <option value="">
            {scope.at === "global" ? "Default" : `${here.title}'s`} ({fallback})
          </option>
          <option value="host">Directly on the machine</option>
          <option value="container">In a container</option>
        </select>
        {chosen === "container" && (
          <select
            aria-label="container profile"
            value={container ?? ""}
            onChange={(event) =>
              write({
                backend: "container",
                ...(event.target.value === "" ? {} : { container: event.target.value }),
              })
            }
          >
            <option value="">{inherited.container ?? `${DEFAULT_CONTAINER_PROFILE} (Corvi's own)`}</option>
            {choices.map((choice) => (
              <option key={choice.reference} value={choice.reference}>
                {choice.label}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="link" onClick={onConfiguration}>
          Container profiles
        </button>
      </div>
    </Group>
  );
}

export function RunsOnSection({
  scope,
  workspaceId,
  onConfiguration,
  onMachines,
}: {
  readonly scope: SettingsScope;
  /** The workspace the scope is, as saved; undefined at the global level. */
  readonly workspaceId: string | undefined;
  /** Go to the Configuration view, past the page's leave guard. */
  readonly onConfiguration: () => void;
  /** Go to the Machines page, past the same guard. */
  readonly onMachines: () => void;
}): JSX.Element {
  const [profiles, setProfiles] = useState<readonly ContainerProfileChoiceDto[]>();
  useEffect(() => {
    const asking = new AbortController();
    setProfiles(undefined);
    apiClient.terminals
      .containerProfiles(scope.at === "global" ? undefined : workspaceId, { signal: asking.signal })
      .then((found) => !asking.signal.aborted && setProfiles(found))
      .catch(() => !asking.signal.aborted && setProfiles([]));
    return () => asking.abort();
  }, [scope.at, workspaceId]);
  return (
    <div className="form" aria-label="runs on">
      <Machines scope={scope} onMachines={onMachines} />
      <Environment scope={scope} profiles={profiles} onConfiguration={onConfiguration} />
      <Field
        label="Keep an agent's place, in seconds"
        hint="For your answer, after it stops. 0 gives it up at once."
        value={scope.value("poolCooldownSeconds")?.toString()}
        placeholder={String(scope.inherited("poolCooldownSeconds") ?? 60)}
        locked={scope.lock("poolCooldownSeconds")}
        onChange={(raw) => wholeNumberSetting(scope, "poolCooldownSeconds", raw, 0)}
      />
    </div>
  );
}
