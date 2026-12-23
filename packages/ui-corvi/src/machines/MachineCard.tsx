/** One machine: its state, who may use it, its pools, and the changes whose files it holds. */
import { type JSX, useRef, useState } from "react";

import type { MachinePoolDto, MachineStatusDto } from "@corvi/contracts/machines";
import type { PoolSessionDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";

import type { Here } from "./here.ts";
import { abilities, settingOf, workspacesOf } from "./model.ts";
import { PoolCard } from "./PoolCard.tsx";
import type { MachinesNow } from "./useMachines.ts";
import { WorkspaceChoice, type NamedWorkspace } from "./WorkspaceChoice.tsx";

/** What is asked before a machine is removed or given up. */
type Asked = "remove" | "give up";

/** Who may use the machine, and choosing that. */
function Access({
  machine,
  workspaces,
  onSave,
}: {
  readonly machine: MachineStatusDto;
  readonly workspaces: readonly NamedWorkspace[];
  /** Absent on another server's machine. */
  readonly onSave: ((workspaces: readonly string[]) => Promise<boolean>) | undefined;
}): JSX.Element {
  const now = workspacesOf(machine);
  const [chosen, setChosen] = useState<readonly string[]>();
  const named = now.map((id) => workspaces.find((one) => one.id === id)?.name ?? id);
  if (chosen !== undefined && onSave !== undefined)
    return (
      <div className="row machine-access">
        <span>Used by</span>
        <WorkspaceChoice workspaces={workspaces} chosen={chosen} onChange={setChosen} />
        <button
          type="button"
          className="choose"
          onClick={() => void onSave(chosen).then((done) => done && setChosen(undefined))}
        >
          Save
        </button>
        <button type="button" className="choose" onClick={() => setChosen(undefined)}>
          Cancel
        </button>
      </div>
    );
  return (
    <div className="row machine-access">
      <span className={named.length === 0 ? "warning" : undefined}>
        {named.length === 0 ? "No workspace may use it" : `Used by ${named.join(", ")}`}
      </span>
      {onSave !== undefined && (
        <button
          type="button"
          className="choose"
          aria-label={`Change who uses ${machine.name}`}
          onClick={() => setChosen(now)}
        >
          Change
        </button>
      )}
    </div>
  );
}

function NewPool({
  taken,
  onAdd,
}: {
  readonly taken: readonly string[];
  readonly onAdd: (name: string) => Promise<boolean>;
}): JSX.Element {
  const [name, setName] = useState<string>();
  if (name === undefined)
    return (
      <button type="button" className="add" onClick={() => setName("")}>
        + add a pool
      </button>
    );
  const clean = name.trim();
  const problem = clean.includes("/")
    ? "A name has no /."
    : taken.includes(clean)
      ? "There is one of that name."
      : undefined;
  return (
    <form
      className="row"
      onSubmit={(event) => {
        event.preventDefault();
        if (clean !== "" && problem === undefined)
          void onAdd(clean).then((done) => done && setName(undefined));
      }}
    >
      <input
        aria-label="name of the new pool"
        placeholder="heavy"
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" className="choose" disabled={clean === "" || problem !== undefined}>
        Add
      </button>
      <button type="button" className="choose" onClick={() => setName(undefined)}>
        Cancel
      </button>
      {problem !== undefined && <small className="warning">{problem}</small>}
    </form>
  );
}

export function MachineCard({
  machine,
  here,
  own,
  workspaces,
  machines,
  onOpenWindow,
  onOpenChange,
  onSettings,
}: {
  readonly machine: MachineStatusDto;
  /** What the server's own machine is called here. */
  readonly here: Here;
  /** It is one of this server's, to change here. */
  readonly own: boolean;
  readonly workspaces: readonly NamedWorkspace[];
  readonly machines: MachinesNow;
  readonly onOpenWindow: (change: string, window: string) => void;
  readonly onOpenChange: (change: string) => void;
  readonly onSettings: () => void;
}): JSX.Element {
  const [asked, setAsked] = useState<Asked>();
  const [busy, setBusy] = useState(false);
  const name = machine.local ? here.title : machine.name;
  const holds = machine.changes ?? [];
  const everyone = workspacesOf(machine);
  const act = async (ask: Parameters<MachinesNow["act"]>[0]): Promise<boolean> => {
    setBusy(true);
    const done = await machines.act(ask);
    setBusy(false);
    return done;
  };
  // One edit after the other, each of the pools as they are then: the whole list is what is written, and
  // an edit made from what is shown would undo the one that is still on its way.
  const editing = useRef<Promise<unknown>>(Promise.resolve());
  const setPools = (
    change: (pools: readonly MachinePoolDto[]) => readonly MachinePoolDto[],
  ): Promise<boolean> => {
    const edit = editing.current.then(() =>
      act(async (client) => {
        const now = (await client.machines.list()).machines.find(({ id }) => id === machine.id);
        return client.machines.setPools(machine.id, change((now ?? machine).pools.map(settingOf)));
      }),
    );
    editing.current = edit;
    return edit;
  };
  const pools = machine.pools.map(settingOf);
  const leave = async (what: Asked): Promise<void> => {
    const done = await act(async (client) => {
      if (what === "remove") await client.devices.revoke(machine.id);
      else await client.machines.giveUp(machine.id);
      return client.machines.list();
    });
    if (done) setAsked(undefined);
  };
  /** Who may use a pool, when that is not everyone who may use the machine. */
  const only = (pool: PoolStatusDto): string | undefined =>
    pool.workspaces.length === everyone.length
      ? undefined
      : `Only ${pool.workspaces.map((id) => workspaces.find((one) => one.id === id)?.name ?? id).join(", ")}`;
  return (
    <section className="machine" aria-label={`machine ${name}`} data-connected={machine.connected}>
      <header>
        <h3>{name}</h3>
        <span className={machine.connected ? "machine-state" : "machine-state away"}>
          {machine.connected ? "connected" : "cannot be reached"}
        </span>
      </header>
      {(machine.connected || machine.local) && <small className="hint">{abilities(machine)}</small>}
      {machine.differences.map((difference) => (
        <small key={difference} className="warning">
          {difference}
        </small>
      ))}
      <Access
        machine={machine}
        workspaces={workspaces}
        onSave={
          own ? (chosen) => act((client) => client.machines.setWorkspaces(machine.id, chosen)) : undefined
        }
      />
      {machine.pools.map((pool) => (
        <PoolCard
          key={pool.name}
          pool={pool}
          only={only(pool)}
          busy={busy || machines.blocked}
          now={machines.now}
          onChange={
            own
              ? (change) => setPools((all) => all.map((one) => (one.name === pool.name ? change(one) : one)))
              : undefined
          }
          onRemove={
            own && pools.length > 1
              ? () => void setPools((all) => all.filter((one) => one.name !== pool.name))
              : undefined
          }
          onAccess={onSettings}
          onOpenWindow={({ change, window }: PoolSessionDto) => onOpenWindow(change, window)}
          onOpenChange={onOpenChange}
          onStart={(item: QueuedWorkDto) => void act((client) => client.machines.startNow(item))}
          onDrop={(item: QueuedWorkDto) => void act((client) => client.machines.drop(item))}
        />
      ))}
      {holds.length > 0 && (
        <small className="hint">
          Holds the files of {holds.join(", ")}. They come back when the last session there ends.
        </small>
      )}
      {machine.moving?.map((move) => (
        <small key={move.change} className="hint">
          Copying the files of {move.change}: {move.step}…
        </small>
      ))}
      {own && (
        <div className="machine-foot">
          <NewPool
            taken={pools.map((pool) => pool.name)}
            onAdd={(added) => setPools((all) => [...all, { name: added }])}
          />
          {!machine.local && asked === undefined && (
            <div className="row">
              {!machine.connected && holds.length > 0 && (
                <button type="button" className="choose" onClick={() => setAsked("give up")}>
                  Give up
                </button>
              )}
              <button type="button" className="remove" onClick={() => setAsked("remove")}>
                Remove
              </button>
            </div>
          )}
        </div>
      )}
      {asked !== undefined && (
        <div className="row machine-actions" role="alert">
          <small className="warning">
            {asked === "remove"
              ? `Remove ${name}? What runs there goes on without Corvi, out of reach.`
              : `Give up ${name} for now? It can still come back.`}
            {holds.length > 0 &&
              ` ${holds.join(", ")} goes on from the last copy here: what was done there since is lost.`}
          </small>
          <button type="button" className="remove" disabled={busy} onClick={() => void leave(asked)}>
            {asked === "remove" ? "Remove it" : "Give it up"}
          </button>
          <button type="button" className="choose" disabled={busy} onClick={() => setAsked(undefined)}>
            Keep it
          </button>
        </div>
      )}
    </section>
  );
}
