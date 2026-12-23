/** Adding a machine: one whose Corvi is linked already is set up from here; for any other there is a
 * command to run on it. Which workspaces may use it is asked first, and nothing is chosen for you: the
 * machine gets their code, and the logins of their agents. */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import type {
  AddableMachinesDto,
  MachineCommandResponseDto,
  MachineStatusDto,
} from "@corvi/contracts/machines";

import { apiClient } from "../app-root/api.ts";
import { isOpenHere } from "./here.ts";
import { WorkspaceChoice, type NamedWorkspace } from "./WorkspaceChoice.tsx";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Where the page is open, when another machine can reach that. */
const openAt = (): string | undefined => (isOpenHere() ? undefined : window.location.origin);
const withAddress = (): { readonly address?: string } => {
  const address = openAt();
  return address === undefined ? {} : { address };
};

/** Let other machines reach this Corvi: the listener for them, published to the tailnet. */
const turnOnRemoteAccess = async (): Promise<void> => {
  const { file, effective } = await apiClient.settings.read();
  await apiClient.settings.write({
    ...file,
    remoteAccess: { enabled: true, port: effective.remoteAccess.port },
  });
  await apiClient.tailscale.publish();
};

/** The command for another machine, and how long its code is good for. */
function Command({ made }: { readonly made: MachineCommandResponseDto }): JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((Date.parse(made.expiresAt) - now) / 1000));
  if (seconds === 0) return <p className="hint">That command has expired: make another.</p>;
  return (
    <>
      <pre className="pairing-code">{made.command}</pre>
      <div className="row">
        <button
          type="button"
          className="choose"
          onClick={() =>
            void navigator.clipboard.writeText(made.command).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <small className="hint">
          Run it in a Corvi terminal there. It works once, for {Math.floor(seconds / 60)}:
          {String(seconds % 60).padStart(2, "0")}.
        </small>
      </div>
    </>
  );
}

export function AddMachineDialog({
  workspaces,
  known,
  onClose,
}: {
  readonly workspaces: readonly NamedWorkspace[];
  /** The machines there are: one that is new ends the dialog. */
  readonly known: readonly MachineStatusDto[];
  readonly onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const [found, setFound] = useState<AddableMachinesDto>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<readonly string[]>([]);
  /** What is being done now: a linked workspace's id, or another word for the rest. */
  const [busy, setBusy] = useState<string>();
  const [made, setMade] = useState<MachineCommandResponseDto>();
  const before = useRef(new Set<string>(known.map((machine) => machine.id)));

  const look = useCallback(async (): Promise<void> => {
    try {
      setFound(await apiClient.machines.addable(openAt()));
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, []);
  useEffect(() => void look(), [look]);
  // The command was run there: the machine is in the list.
  const arrived = made !== undefined && known.some((machine) => !before.current.has(machine.id));
  useEffect(() => {
    if (arrived) onClose();
  }, [arrived]);

  const doing = async (what: string, act: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setProblem(undefined);
    try {
      await act();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };
  const none = chosen.length === 0;
  const reachable = found?.address !== undefined;
  return (
    <dialog
      ref={ref}
      className="add-machine-dialog"
      aria-label="Add a machine"
      // Escape while the other Corvi sets itself up would leave that unanswered.
      onCancel={(event) => {
        if (busy !== undefined) event.preventDefault();
      }}
      onClose={onClose}
    >
      <h3>Add a machine</h3>
      <div className="field">
        <span className="label">Workspaces that may use it</span>
        <WorkspaceChoice
          workspaces={workspaces}
          chosen={chosen}
          disabled={busy !== undefined}
          onChange={(next) => {
            setChosen(next);
            // The command carries the choice it was made with.
            setMade(undefined);
          }}
        />
        <small>It gets their code, and the logins of their agents.</small>
      </div>
      {found === undefined && problem === undefined && <p className="hint">Looking for machines…</p>}
      {found !== undefined && !reachable && (
        <div className="row" role="alert">
          <span className="warning">Other machines cannot reach this Corvi: remote access is off.</span>
          <button
            type="button"
            className="create"
            disabled={busy !== undefined}
            onClick={() =>
              void doing("access", async () => {
                await turnOnRemoteAccess();
                await look();
              })
            }
          >
            {busy === "access" ? "Turning on…" : "Turn on"}
          </button>
        </div>
      )}
      {found !== undefined && (
        <ul className="addable-machines" aria-label="machines to add">
          {found.linked.map((machine) => (
            <li key={machine.workspace} className="row">
              <span className="addable-name">
                {machine.name}
                <small className={machine.problem === undefined ? "hint" : "warning"}>
                  {machine.added ? "Added already." : (machine.problem ?? machine.url)}
                </small>
              </span>
              {!machine.added && machine.problem === undefined && (
                <button
                  type="button"
                  className="create"
                  aria-label={`Use ${machine.name}`}
                  disabled={none || !reachable || busy !== undefined}
                  onClick={() =>
                    void doing(machine.workspace, async () => {
                      await apiClient.machines.addLinked({
                        linked: machine.workspace,
                        workspaces: chosen,
                        ...withAddress(),
                      });
                      onClose();
                    })
                  }
                >
                  {busy === machine.workspace ? "Setting it up…" : "Use this machine"}
                </button>
              )}
            </li>
          ))}
          <li className="row">
            <span className="addable-name">
              Another machine
              <small className="hint">Install Corvi on it first.</small>
            </span>
            <button
              type="button"
              className="choose"
              disabled={none || !reachable || busy !== undefined}
              onClick={() =>
                void doing("command", async () => {
                  before.current = new Set(known.map((machine) => machine.id));
                  setMade(await apiClient.machines.addCommand({ workspaces: chosen, ...withAddress() }));
                })
              }
            >
              Show the command
            </button>
          </li>
        </ul>
      )}
      {made !== undefined && <Command key={made.command} made={made} />}
      {none && reachable && <p className="hint">Choose a workspace first.</p>}
      {problem !== undefined && <p className="error">{problem}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy !== undefined}>
          Close
        </button>
      </div>
    </dialog>
  );
}
