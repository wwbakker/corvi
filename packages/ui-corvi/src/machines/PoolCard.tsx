/** One pool of a machine: its limits, edited in place, the sessions that hold its slots, and what waits. */
import { type JSX, useState } from "react";

import { ago } from "@corvi/contracts/display";
import type { MachinePoolDto } from "@corvi/contracts/machines";
import type { PoolSessionDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";

import { kindText, sessionState } from "./model.ts";

function SessionRow({
  session,
  now,
  onOpen,
}: {
  readonly session: PoolSessionDto;
  readonly now: number;
  readonly onOpen: () => void;
}): JSX.Element {
  return (
    <li>
      <button className="pool-row" title="open its terminal" onClick={onOpen}>
        <span className="pool-kind">{kindText(session.kind)}</span>
        <span className="pool-label">{session.label}</span>
        <span className="pool-change">{session.change}</span>
        <span className="pool-state" data-active={session.active}>
          {sessionState(session, now)}
        </span>
      </button>
    </li>
  );
}

export function QueuedRow({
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

/** How many hold a slot, and the most that may: a field when it can be edited. Empty is no limit. */
function Slots({
  word,
  label,
  held,
  limit,
  onLimit,
}: {
  readonly word: string;
  readonly label: string;
  readonly held: number;
  readonly limit: number | undefined;
  /** Absent where it cannot be changed. Answers whether it was. */
  readonly onLimit: ((limit: number | undefined) => Promise<boolean>) | undefined;
}): JSX.Element {
  const stored = limit === undefined ? "" : String(limit);
  const [typed, setTyped] = useState<string>();
  const full = limit !== undefined && held >= limit;
  const commit = async (): Promise<void> => {
    if (typed === undefined || onLimit === undefined) return;
    const next = typed.trim() === "" ? undefined : Number(typed);
    if (next !== limit && (next === undefined || (Number.isInteger(next) && next >= 1))) await onLimit(next);
    // What was typed meanwhile is kept.
    setTyped((now) => (now === typed ? undefined : now));
  };
  if (onLimit === undefined)
    return (
      <span className="pool-slots" data-full={full}>
        <strong>{held}</strong> {limit === undefined ? "" : `of ${limit} `}
        {word}
      </span>
    );
  return (
    <label className="pool-slots" data-full={full}>
      <strong>{held}</strong> {word}, at most{" "}
      <input
        type="number"
        min={1}
        aria-label={label}
        placeholder="any"
        value={typed ?? stored}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

export function PoolCard({
  pool,
  only,
  busy,
  now,
  onChange,
  onRemove,
  onAccess,
  onOpenWindow,
  onOpenChange,
  onStart,
  onDrop,
}: {
  readonly pool: PoolStatusDto;
  /** Who may use it, where that is not everyone who may use the machine. */
  readonly only: string | undefined;
  readonly busy: boolean;
  readonly now: number;
  /** Absent on another server's machine: its limits are changed there. */
  readonly onChange: ((change: (pool: MachinePoolDto) => MachinePoolDto) => Promise<boolean>) | undefined;
  /** Absent for the only pool a machine has. */
  readonly onRemove: (() => void) | undefined;
  readonly onAccess: () => void;
  readonly onOpenWindow: (session: PoolSessionDto) => void;
  readonly onOpenChange: (change: string) => void;
  readonly onStart: (item: QueuedWorkDto) => void;
  readonly onDrop: (item: QueuedWorkDto) => void;
}): JSX.Element {
  const limit = (key: "active" | "total"): ((value: number | undefined) => Promise<boolean>) | undefined =>
    onChange === undefined
      ? undefined
      : (value: number | undefined): Promise<boolean> =>
          onChange(({ [key]: _before, ...rest }) => ({
            ...rest,
            ...(value === undefined ? {} : { [key]: value }),
          }));
  return (
    <section className="pool" aria-label={`pool ${pool.name}`}>
      <header>
        <h4>{pool.name}</h4>
        <span className="hint">
          {pool.workspaces.length === 0 ? (
            <>
              No workspace may use it yet.{" "}
              {onChange !== undefined && (
                <button className="link" onClick={onAccess}>
                  Runs on
                </button>
              )}
            </>
          ) : (
            only
          )}
        </span>
        <span className="pool-counts">
          <Slots
            word="working"
            label={`most working at once in ${pool.name}`}
            held={pool.active}
            limit={pool.activeLimit}
            onLimit={limit("active")}
          />
          <Slots
            word="open"
            label={`most open at once in ${pool.name}`}
            held={pool.total}
            limit={pool.totalLimit}
            onLimit={limit("total")}
          />
          {onRemove !== undefined && (
            <button
              className="remove"
              aria-label={`Remove the pool ${pool.name}`}
              title="remove this pool: what runs in it goes on in the machine's first"
              disabled={busy}
              onClick={onRemove}
            >
              ×
            </button>
          )}
        </span>
      </header>
      {pool.elsewhere !== undefined && (
        <small className="hint">
          {pool.elsewhere.active} working and {pool.elsewhere.total} open of these are another Corvi&apos;s.
        </small>
      )}
      {pool.sessions.length > 0 && (
        <ul className="pool-rows" aria-label={`sessions of ${pool.name}`}>
          {pool.sessions.map((session) => (
            <SessionRow key={session.id} session={session} now={now} onOpen={() => onOpenWindow(session)} />
          ))}
        </ul>
      )}
      {pool.queue.length > 0 && (
        <>
          <h5>Waiting, next first</h5>
          {pool.stuck && (
            <p className="warning">
              It is full and nothing in it works: start something now, close a session, or raise its limit.
            </p>
          )}
          <ol className="pool-rows" aria-label={`queue of ${pool.name}`}>
            {pool.queue.map((item) => (
              <QueuedRow
                key={`${item.kind}-${item.change}-${item.id}`}
                item={item}
                busy={busy}
                onOpen={() => onOpenChange(item.change)}
                onStart={() => onStart(item)}
                onDrop={() => onDrop(item)}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
