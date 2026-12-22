/**
 * The change's subagents on its dashboard: one row per instance, with the actions that would
 * otherwise need the command line — reopen a closed one, close a live one, continue an
 * interrupted turn.
 *
 * The card is the only place a subagent with no live window shows up, so it lists every instance
 * rather than only the attached ones, and it hides itself when the change has none. The server
 * owns the conversation (one directory per subagent); this card reads `client.subagents` and
 * re-reads when the server says a window or a change moved, which is also how a turn's activity
 * reaches it.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import { ChangeId } from "@corvi/contracts/changes";
import type { SubagentInstanceDto } from "@corvi/contracts/subagents";
import { useChangeClient, useSource, useSourceAvailability } from "../../app-root/sources/sources.ts";
import { gateFailureOf } from "../../app-root/sources/sourceOwner.ts";
import { useServerEvent } from "../../app-root/events.ts";
import { Dot } from "../../dashboard/client/WidgetRows.tsx";

/** What a created subagent got when the machine interrupted it mid-task. */
const CONTINUE_NOTE =
  "The machine was interrupted mid-task. Continue. If you were waiting for information, say so.";

/** What decides an unpinned instance's harness profile at each start. */
const UNPINNED_FROM = {
  profile: { short: "its profile", full: "its profile's own base" },
  change: { short: "change", full: "the change's selector" },
  default: { short: "default", full: "the settings-chain default" },
} as const;

/** The harness profile a row runs in, and why: a pin names the profile the profile's own base or
 * the change's selector chose, and an unpinned instance follows the settings default. */
const harnessOf = (instance: SubagentInstanceDto): { readonly short: string; readonly full: string } => {
  if (instance.harnessProfileKey === undefined) {
    if (instance.currentHarnessProfileProblem !== undefined) {
      return {
        short: `${instance.harness} · cannot start`,
        full: `Its next start will be refused: ${instance.currentHarnessProfileProblem}`,
      };
    }
    const current = instance.currentHarnessProfileKey ?? instance.harness;
    const from = UNPINNED_FROM[instance.currentHarnessProfileFrom ?? "default"];
    return {
      short: `${current} · ${from.short}`,
      full: `${current}: not pinned, so ${from.full} decides the harness profile at each start`,
    };
  }
  const from =
    instance.harnessProfileFrom === "profile"
      ? "chosen by its profile"
      : instance.harnessProfileFrom === "change"
        ? "chosen by the change's selector"
        : "pinned at creation";
  return { short: instance.harnessProfileKey, full: `${instance.harnessProfileKey} (${from})` };
};

/** The row's dot: interrupted, failed and awaiting a reply are what asks for you; a working subagent is
 * busy rather than fine; a detached one has nothing to say. */
const dotOf = (instance: SubagentInstanceDto): string | undefined =>
  instance.interrupted || instance.failed !== undefined
    ? "error"
    : instance.awaitingReply
      ? "warn"
      : instance.activity === "working"
        ? "ok"
        : undefined;

export function SubagentsCard({
  changeId,
  onOpenPage,
}: {
  changeId: string;
  /** Where to land after reopening a subagent: its recreated window is selected server-side, so
   * the terminal, with the panel hidden, is already showing it. */
  onOpenPage: (page: "terminals") => void;
}): JSX.Element | null {
  const client = useChangeClient();
  // The change's workspace: availability drives whether the card asks at all, and the reloads.
  // The transport gate is still the authority.
  const source = useSource();
  const availability = useSourceAvailability(source);
  const blocked = availability.status._tag !== "available";
  const generation = availability.generation;
  // null until the first answer, so the card does not appear before it has anything to say.
  const [instances, setInstances] = useState<SubagentInstanceDto[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The subagent whose row is waiting for its action, so only that row's buttons are held back.
  const [acting, setActing] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback((): void => {
    // A blocked source keeps the same-generation list; recovery re-runs this through the deps.
    // The sequence guard stops a late old-generation answer from republishing.
    if (blocked) return;
    const seq = ++loadSeq.current;
    client.subagents
      .list(ChangeId.make(changeId))
      .then((next) => {
        if (seq === loadSeq.current) setInstances(next);
      })
      .catch((e: unknown) => {
        if (seq !== loadSeq.current) return;
        if (gateFailureOf(e) !== undefined) return; // the banner explains, not this notice
        setNotice(e instanceof Error ? e.message : String(e));
      });
  }, [changeId, client, blocked, generation]);

  useEffect(load, [load]);
  // A retargeted target's instances were never the new target's: drop them and invalidate any
  // in-flight load. A same-generation outage is not this.
  useEffect(() => {
    loadSeq.current += 1;
    setInstances(null);
  }, [generation]);
  useServerEvent("changes", load);
  useServerEvent("windows", load);
  useServerEvent("pools", load);

  /** Run one row's action, keeping its buttons held until it settles and re-reading the list:
   * presence and interruption are the server's answer, not something to guess. */
  const act = async (id: string, work: () => Promise<unknown>): Promise<void> => {
    if (acting !== null) return;
    setActing(id);
    setNotice(null);
    try {
      await work();
      load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setActing(null);
    }
  };

  const open = (instance: SubagentInstanceDto): Promise<void> =>
    act(instance.id, async () => {
      await client.subagents.open(ChangeId.make(changeId), instance.id);
      onOpenPage("terminals");
    });

  const close = (instance: SubagentInstanceDto): Promise<void> =>
    act(instance.id, () => client.subagents.close(ChangeId.make(changeId), instance.id));

  /** Continue is a submitted orchestrator message, not a bare rescue: the note says what the
   * harness lost. The key makes a retried request the same message rather than two. */
  const resume = (instance: SubagentInstanceDto): Promise<void> =>
    act(instance.id, () =>
      client.subagents.send(
        ChangeId.make(changeId),
        instance.id,
        { text: CONTINUE_NOTE },
        crypto.randomUUID(),
      ),
    );

  // Nothing to show: no instances and nothing to report. A failed first read still says so.
  if (notice === null && (instances ?? []).length === 0) return null;

  return (
    <section className="widget subagents" data-testid="subagents">
      <h3>Subagents</h3>
      {notice && <div className="summary">{notice}</div>}
      {(instances ?? []).map((instance) => (
        <div className="item" key={instance.id}>
          <span className="toggle-spacer" />
          <Dot state={dotOf(instance)} />
          <span className="label" title={`${instance.profile} · ${harnessOf(instance).full}`}>
            {instance.label}
          </span>
          <span className="detail" title={harnessOf(instance).full}>
            {instance.presence} · {instance.activity} · {harnessOf(instance).short}
          </span>
          {instance.queuedAt !== undefined && (
            <span
              className="badge"
              title="its worker pool is full: it starts by itself when there is room, and Open starts it now"
            >
              queued
            </span>
          )}
          {instance.interrupted && <span className="badge warn">interrupted</span>}
          {instance.failed !== undefined && (
            <span className="badge warn" title={instance.failed}>
              failed
            </span>
          )}
          {instance.awaitingReply && <span className="badge warn">awaiting reply</span>}
          {/* Over an unknown window, Open answers why; Close would record one that may not have happened. */}
          {instance.presence !== "attached" ? (
            <button disabled={acting !== null} onClick={() => void open(instance)}>
              Open
            </button>
          ) : (
            <button disabled={acting !== null} onClick={() => void close(instance)}>
              Close
            </button>
          )}
          {instance.interrupted && (
            <button disabled={acting !== null} onClick={() => void resume(instance)}>
              Continue
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
