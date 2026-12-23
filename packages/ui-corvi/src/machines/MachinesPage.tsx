/**
 * The Machines page: every machine this server runs sessions on, with its pools, what holds them and what
 * waits, and who may use it. The machines of a linked server are shown after its own, and are changed
 * there.
 */
import { type JSX, useState } from "react";

import type { QueuedWorkDto } from "@corvi/contracts/pools";

import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import type { Workspace } from "../workspace/client/workspaces.ts";
import { AddMachineDialog } from "./AddMachineDialog.tsx";
import { hereOf } from "./here.ts";
import { MachineCard } from "./MachineCard.tsx";
import { QueuedRow } from "./PoolCard.tsx";
import { useMachines } from "./useMachines.ts";
import type { NamedWorkspace } from "./WorkspaceChoice.tsx";

type Openers = {
  readonly onOpenWindow: (source: string, changeId: string, windowId: string) => void;
  readonly onOpenChange: (source: string, changeId: string) => void;
  /** Open Settings › Runs on. */
  readonly onSettings: () => void;
};

const sourceOf = (workspace: Workspace): string => (workspace.remote ? workspace.id : "");

/** The workspaces of a source's server, by their ids there. */
const workspacesAt = (source: string, workspaces: readonly Workspace[]): readonly NamedWorkspace[] =>
  workspaces
    .filter((workspace) => sourceOf(workspace) === source)
    .map(({ id, name, remote }) => ({ id: remote?.workspace ?? id, name }));

/** The machines of one server. */
function ServerMachines({
  source,
  title,
  workspaces,
  adding,
  onAdded,
  onOpenWindow,
  onOpenChange,
  onSettings,
}: Openers & {
  readonly source: string;
  /** Whose they are, where the page shows several servers'. */
  readonly title: string | undefined;
  readonly workspaces: readonly NamedWorkspace[];
  /** The dialog that adds one is open. */
  readonly adding: boolean;
  readonly onAdded: () => void;
}): JSX.Element {
  const machines = useMachines(source);
  const { read, error, blocked, act } = machines;
  const own = source === "";
  const local = read?.machines.find((machine) => machine.local);
  const here = own ? hereOf(local?.name ?? "") : { title: local?.name ?? "", name: local?.name ?? "" };
  const queued = (item: QueuedWorkDto): JSX.Element => (
    <QueuedRow
      key={`${item.kind}-${item.change}-${item.id}`}
      item={item}
      busy={blocked}
      onOpen={() => onOpenChange(source, item.change)}
      onStart={() => void act((client) => client.machines.startNow(item))}
      onDrop={() => void act((client) => client.machines.drop(item))}
    />
  );
  return (
    <section className="machines" aria-label={title ?? "machines"}>
      {title !== undefined && <h3 className="section">{title}</h3>}
      {error !== undefined && <div className="error-banner">{error}</div>}
      {read?.problem !== undefined && <div className="error-banner">{read.problem}</div>}
      {blocked && <p className="hint">This Corvi cannot be reached now.</p>}
      {!blocked && read === undefined && error === undefined && <p className="hint">loading…</p>}
      {read?.machines.map((machine) => (
        <MachineCard
          key={machine.id}
          machine={machine}
          here={here}
          own={own}
          workspaces={workspaces}
          machines={machines}
          onOpenWindow={(change, window) => onOpenWindow(source, change, window)}
          onOpenChange={(change) => onOpenChange(source, change)}
          onSettings={onSettings}
        />
      ))}
      {own && read?.worksFor !== undefined && (
        <p className="row">
          <span>
            {here.title} also runs sessions for <code>{read.worksFor}</code>
          </span>
          <button
            type="button"
            className="remove"
            onClick={() =>
              void act(async (client) => {
                await client.machines.stopServing();
                return client.machines.list();
              })
            }
          >
            Stop
          </button>
        </p>
      )}
      {read !== undefined && read.unplaced.length > 0 && (
        <section className="pool" aria-label="waiting for a machine">
          <h5>Waiting for a machine</h5>
          <ol className="pool-rows">{read.unplaced.map(queued)}</ol>
        </section>
      )}
      {adding && (
        <AddMachineDialog
          workspaces={workspaces}
          known={read?.machines ?? []}
          onClose={() => {
            onAdded();
            void machines.refresh();
          }}
        />
      )}
    </section>
  );
}

export function MachinesPage({
  workspaces,
  chosen,
  ...open
}: Openers & {
  /** Every workspace there is. */
  readonly workspaces: readonly Workspace[];
  /** The one in view, whose server's machines are shown; every server's without one. */
  readonly chosen: Workspace | undefined;
}): JSX.Element {
  const [adding, setAdding] = useState(false);
  const inView = chosen === undefined ? workspaces : [chosen];
  // This server's own first; each remote workspace is a server of its own.
  const sources = [...new Set(inView.map(sourceOf))].sort((a, b) => Number(b === "") - Number(a === ""));
  return (
    <div className="page machines-page" data-testid="machines-page">
      <PageChrome title="Machines">
        <span className="spacer" />
        {sources.includes("") && (
          <button className="create" onClick={() => setAdding(true)}>
            Add a machine
          </button>
        )}
      </PageChrome>
      {sources.map((source) => (
        <ServerMachines
          key={source}
          source={source}
          title={
            source === ""
              ? undefined
              : `Machines of ${workspaces.find((one) => one.id === source)?.name ?? source}`
          }
          workspaces={workspacesAt(source, workspaces)}
          adding={adding && source === ""}
          onAdded={() => setAdding(false)}
          {...open}
        />
      ))}
    </div>
  );
}
