import { type JSX, useCallback, useState } from "react";
import { ChangeId } from "@corvi/contracts/changes";
import { type Change } from "./api.ts";
import { useSourceOwner } from "./sources/sources.ts";
import type { ChangeSummary } from "../domain/change.ts";
import { stateClass } from "./stateClass.ts";
import { moment } from "./moment.ts";
import { usePolled } from "./poll.ts";
import { StaleMarker } from "./sources/RemoteAvailability.tsx";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * One fact about a change, as a coloured dot and a phrase. Facts that say nothing are left out
 * by the card rather than shown as a zero: an overview is read at a glance, and a row of zeroes
 * is noise.
 */
function Fact({ state, children }: { state: string; children: React.ReactNode }): JSX.Element {
  return (
    // Nothing happening reads as grey: the eye should land on the cards that want attention.
    <span className={state === "none" ? "fact idle" : "fact"}>
      <span className={`dot ${state}`} />
      {children}
    </span>
  );
}

/**
 * A change you are still working on, as a card: room for what is happening to it — builds
 * running, things running in its terminal, review comments waiting — which is what you open the
 * overview to find out, and which a table row has no space for.
 *
 * The numbers come from their own request per card, because they cost CLI calls: a change whose
 * Azure DevOps is slow leaves the other cards alone.
 */
export function ChangeCard({
  change,
  stale,
  onOpen,
}: {
  change: Change;
  /** The card's remote source is unavailable: its numbers are the last known answer. */
  stale?: boolean;
  onOpen: () => void;
}): JSX.Element {
  const [summary, setSummary] = useState<ChangeSummary | null>(null);
  const owner = useSourceOwner();

  const load = useCallback(
    (signal: AbortSignal): Promise<void> =>
      owner
        .clientFor(change.source ?? "")
        .changes.summary(ChangeId.make(change.id), { signal })
        .then(setSummary)
        .catch(() => {}),
    [change.id, change.source, owner],
  );
  // Builds finish and comments arrive while the overview is open; a minute is soon enough for a
  // page you are not looking at closely, and the calls behind it are not free. Only the moment is
  // shown, not a mark: this card's top line wraps when the summary is long, so a mark that took a
  // line of its own would resize the card twice on every slow refresh.
  const { updated } = usePolled(load, 60_000);

  return (
    <article className="change-card" onClick={onOpen}>
      {/* What it is, on its own line: the id and the ticket's summary read as one sentence. */}
      <div className="top" title={updated}>
        <h3>{change.id}</h3>
        {stale === true && <StaleMarker>stale</StaleMarker>}
        {/* The branch stands in when there is no ticket, and reads as the identifier it is. */}
        <span className={change.title ? "story" : "branch"}>{change.title ?? change.branch}</span>
      </div>
      {/* How it is doing, underneath: state on the left, dates on the right. */}
      <div className="bottom">
        <p className="facts">
          {/* Until the summary arrives, one placeholder where the facts will read; the shape
           * itself says how many lines there are, so the count is not known before. */}
          {!summary ? (
            <Fact state="none">…</Fact>
          ) : (
            summary.facts.map((fact) => (
              <Fact key={fact.id} state={fact.state ?? "none"}>
                {fact.label}
              </Fact>
            ))
          )}
        </p>
        <span className={`badge ${stateClass(change.state)}`}>{change.state ?? "Implementation"}</span>
        <p className="meta">
          {plural((change.checkouts ?? []).length, "repository", "repositories")} · created{" "}
          {moment(change.createdAt)}
        </p>
      </div>
    </article>
  );
}
