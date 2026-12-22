/**
 * The Workers page: what runs now. For each workspace in view, its pools with the sessions that hold
 * their slots and the work that waits, which can be started now or dropped; and the workers of each
 * server those workspaces are on. The limits themselves are settings.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import type { PoolSessionDto, PoolsResponseDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";
import type { WorkerInfoDto } from "@corvi/contracts/runners";
import type { EventNameDto } from "@corvi/contracts/events";
import { ago } from "@corvi/contracts/display";

import { useSourceEvents } from "../app-root/events.ts";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import { useSourceAvailability, useSourceClient } from "../app-root/sources/sources.ts";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import type { Workspace } from "../workspace/client/workspaces.ts";
import { awayWorker, kindText, sessionState, targetText } from "./model.ts";
import { useWorkers, WorkerList } from "./WorkerList.tsx";

/** What makes the pools another answer: the queue, and a session that opens, ends, or changes state. */
const RELEVANT: readonly EventNameDto[] = ["pools", "windows", "changes"];
/** A cooldown ends, and a shell's command does, without an event. */
const EVERY_MS = 10_000;

const sourceOfWorkspace = (workspace: Workspace): string => (workspace.remote ? workspace.id : "");

type OpenWindow = (source: string, changeId: string, windowId: string) => void;
type OpenChange = (source: string, changeId: string) => void;

function Slots({ word, held, limit }: { word: string; held: number; limit: number }): JSX.Element {
  return (
    <span className="pool-slots" data-full={held >= limit}>
      <strong>{held}</strong> of {limit} {word}
    </span>
  );
}

function SessionRow({
  session,
  workers,
  now,
  onOpen,
}: {
  readonly session: PoolSessionDto;
  readonly workers: readonly WorkerInfoDto[] | undefined;
  readonly now: number;
  readonly onOpen: () => void;
}): JSX.Element {
  const away = awayWorker(session, workers);
  return (
    <li>
      <button className="pool-row" title="open its terminal" onClick={onOpen}>
        <span className="pool-kind">{kindText(session.kind)}</span>
        <span className="pool-label">
          {session.label}
          {away !== undefined && <span className="hint"> on {away}</span>}
        </span>
        <span className="pool-change">{session.change}</span>
        <span className="pool-state" data-active={session.active}>
          {sessionState(session, now)}
        </span>
      </button>
    </li>
  );
}

function QueuedRow({
  item,
  busy,
  onOpen,
  onStart,
  onDrop,
}: {
  readonly item: QueuedWorkDto;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onStart: () => void;
  readonly onDrop: () => void;
}): JSX.Element {
  return (
    <li className="pool-row queued">
      <span className="pool-kind">{kindText(item.kind)}</span>
      <span className="pool-label">
        {item.label}
        {item.problem !== undefined && <small className="warning">Cannot start: {item.problem}</small>}
      </span>
      <button className="link pool-change" onClick={onOpen}>
        {item.change}
      </button>
      <span className="pool-state">asked {ago(item.queuedAt)}</span>
      <span className="pool-actions">
        <button
          disabled={busy}
          aria-label={`Start ${item.label} now`}
          title="start it now, over the pool's limits"
          onClick={onStart}
        >
          Start now
        </button>
        <button
          disabled={busy}
          aria-label={`Drop ${item.label}`}
          title={
            item.kind === "subagent"
              ? "take it out of the queue: the subagent stays, closed, with its message"
              : "take it out of the queue"
          }
          onClick={onDrop}
        >
          Drop
        </button>
      </span>
    </li>
  );
}

function WorkspacePools({
  workspace,
  titled,
  workers,
  onOpenWindow,
  onOpenChange,
  onSettings,
}: {
  readonly workspace: Workspace;
  /** Whether to name the workspace: several are on the page. */
  readonly titled: boolean;
  readonly workers: readonly WorkerInfoDto[] | undefined;
  readonly onOpenWindow: OpenWindow;
  readonly onOpenChange: OpenChange;
  readonly onSettings: () => void;
}): JSX.Element {
  const source = sourceOfWorkspace(workspace);
  const client = useSourceClient(source);
  const { status, generation } = useSourceAvailability(source);
  const blocked = status._tag !== "available";
  const id = workspace.remote ? workspace.remote.workspace : workspace.id;
  const [read, setRead] = useState<PoolsResponseDto>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The newest answer wins: an older one that comes late would show what was started as waiting.
  const seq = useRef(0);
  const take = useCallback(async (ask: () => Promise<PoolsResponseDto>): Promise<void> => {
    const mine = ++seq.current;
    try {
      const answer = await ask();
      if (mine !== seq.current) return;
      setRead(answer);
      setError(undefined);
      setNow(Date.now());
    } catch (cause) {
      if (mine !== seq.current || gateFailureOf(cause) !== undefined) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  const load = useCallback((): void => {
    if (!blocked) void take(() => client.pools.read(id));
  }, [client, id, blocked, generation, take]);
  useEffect(() => {
    load();
    const timer = setInterval(load, EVERY_MS);
    return () => clearInterval(timer);
  }, [load]);
  useSourceEvents(source, RELEVANT, load);
  const cooling = read?.pools.some((pool) => pool.sessions.some((one) => one.coolingUntil !== undefined));
  useEffect(() => {
    if (cooling !== true) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cooling]);

  const act = async (item: QueuedWorkDto, action: "startNow" | "drop"): Promise<void> => {
    setBusy(true);
    await take(() => client.pools[action](item, id));
    setBusy(false);
  };
  const queued = (item: QueuedWorkDto): JSX.Element => (
    <QueuedRow
      key={`${item.kind}-${item.change}-${item.id}`}
      item={item}
      busy={busy || blocked}
      onOpen={() => onOpenChange(source, item.change)}
      onStart={() => void act(item, "startNow")}
      onDrop={() => void act(item, "drop")}
    />
  );
  const poolSection = (pool: PoolStatusDto): JSX.Element => (
    <section key={pool.name} className="pool" aria-label={`pool ${pool.name}`}>
      <header>
        <h4>{pool.name}</h4>
        <span className="hint">{targetText(pool.target)}</span>
        <span className="pool-counts">
          <Slots word="working" held={pool.active} limit={pool.activeLimit} />
          <Slots word="open" held={pool.total} limit={pool.totalLimit} />
        </span>
      </header>
      {pool.sessions.length === 0 && pool.queue.length === 0 && <p className="hint">Nothing runs in it.</p>}
      {pool.sessions.length > 0 && (
        <ul className="pool-rows" aria-label={`sessions of ${pool.name}`}>
          {pool.sessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              workers={workers}
              now={now}
              onOpen={() => onOpenWindow(source, session.change, session.window)}
            />
          ))}
        </ul>
      )}
      {pool.queue.length > 0 && (
        <>
          <h5>Waiting, next first</h5>
          {pool.stuck && (
            <p className="warning">
              Every place is taken and nothing in this pool works, so it cannot move by itself. Start
              something now, close a session, or{" "}
              {source === "" ? (
                <button className="link" onClick={onSettings}>
                  raise its limit
                </button>
              ) : (
                "raise its limit on its own server"
              )}
              .
            </p>
          )}
          <ol className="pool-rows" aria-label={`queue of ${pool.name}`}>
            {pool.queue.map(queued)}
          </ol>
        </>
      )}
    </section>
  );
  return (
    <section className="workspace-pools" aria-label={`pools of ${workspace.name}`}>
      {titled && <h3 className="section">{workspace.name}</h3>}
      {error !== undefined && <div className="error-banner">{error}</div>}
      {blocked && <p className="hint">Its server cannot be reached now.</p>}
      {!blocked && read === undefined && error === undefined && <p className="hint">loading…</p>}
      {read !== undefined && read.pools.length === 0 && (
        <p className="hint">
          No pools: nothing limits how many sessions work or are open at once.{" "}
          {source === "" ? (
            <button className="link" onClick={onSettings}>
              Make one in Settings
            </button>
          ) : (
            "They are made in the settings of its own server."
          )}
        </p>
      )}
      {read?.pools.map(poolSection)}
      {read !== undefined && read.unplaced.length > 0 && (
        <section className="pool" aria-label="waiting in no pool">
          <header>
            <h4>In no pool</h4>
            <span className="hint">Starts at the next look, or says why it cannot.</span>
          </header>
          <ol className="pool-rows">{read.unplaced.map(queued)}</ol>
        </section>
      )}
    </section>
  );
}

/** One server: the pools of its workspaces in view, and its workers. */
function ServerSection({
  source,
  workspaces,
  titled,
  ...open
}: {
  readonly source: string;
  readonly workspaces: readonly Workspace[];
  readonly titled: boolean;
  readonly onOpenWindow: OpenWindow;
  readonly onOpenChange: OpenChange;
  readonly onSettings: () => void;
}): JSX.Element {
  const { workers, error, refresh } = useWorkers(source);
  const { status } = useSourceAvailability(source);
  const name = source === "" ? "Workers" : `Workers of ${workspaces[0]?.name ?? source}'s server`;
  return (
    <>
      {workspaces.map((workspace) => (
        <WorkspacePools
          key={workspace.id}
          workspace={workspace}
          titled={titled}
          workers={workers}
          {...open}
        />
      ))}
      {status._tag === "available" && (
        <section className="workers-section" aria-label={name}>
          <h3 className="section">{name}</h3>
          <WorkerList source={source} workers={workers} readError={error} refresh={refresh} />
          {source === "" && (
            <p className="hint">
              <button className="link" onClick={open.onSettings}>
                Pair another machine, or change the pools
              </button>
            </p>
          )}
        </section>
      )}
    </>
  );
}

export function WorkersPage({
  workspaces,
  ...open
}: {
  /** The workspaces in view: the chosen one, or every one. */
  readonly workspaces: readonly Workspace[];
  readonly onOpenWindow: OpenWindow;
  readonly onOpenChange: OpenChange;
  /** Open Settings › Workers. */
  readonly onSettings: () => void;
}): JSX.Element {
  // This server's own first; each remote workspace is a server of its own.
  const sources = [...new Set(workspaces.map(sourceOfWorkspace))].sort(
    (a, b) => Number(b === "") - Number(a === ""),
  );
  return (
    <div className="page workers-page" data-testid="workers-page">
      <PageChrome title="Workers" />
      {sources.map((source) => (
        <ServerSection
          key={source}
          source={source}
          workspaces={workspaces.filter((workspace) => sourceOfWorkspace(workspace) === source)}
          titled={workspaces.length > 1}
          {...open}
        />
      ))}
    </div>
  );
}
