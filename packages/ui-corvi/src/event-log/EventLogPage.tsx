/** The Events page: what happened in the selected workspace, newest first, as its server recorded
 * it. It follows the log while it is open. An event opens the terminal window it is about, or its
 * change once that window is gone. */
import { type JSX, useCallback, useEffect, useRef, useState } from "react";

import {
  EVENT_GROUPS,
  EVENT_KIND_INFO,
  kindsOfGroup,
  type EventGroup,
  type EventLogPageDto,
  type LoggedEventDto,
} from "@corvi/contracts/event-log";

import { projectOfWindowsKey, projectWindowsKey } from "@corvi/contracts/projects";
import { gateFailureOf } from "../app-root/sources/sourceOwner.ts";
import {
  changeKey,
  useSourceAvailability,
  useWorkspaceClient,
  useWorkspaceSource,
} from "../app-root/sources/sources.ts";
import { PageChrome } from "../app-root/ui/PageChrome.tsx";
import type { TerminalWindow } from "../domain/terminal.ts";
import { byDay, timeOfDay, withNewest, withOlder } from "./model.ts";
import { useEventLogNews } from "./useEventLogNews.ts";

export type EventLogPageProps = {
  /** The workspace id on the server that hosts it (for a remote workspace, its remote id). */
  readonly workspace?: string;
  /** Every change's terminal windows, by `changeKey`: which windows can still be opened. */
  readonly windows: Readonly<Record<string, readonly TerminalWindow[]>>;
  readonly onOpenChange: (source: string, changeId: string) => void;
  /** Open the project an event is about, by its workspace on its own server. */
  readonly onOpenProject: (source: string, workspace: string, project: string) => void;
  /** Open a window, by the change or the project (its windows key) it is of. */
  readonly onOpenWindow: (source: string, owner: string, windowId: string) => void;
  /** Open the settings that say which events notify. */
  readonly onNotificationSettings: () => void;
};

const groupLabel = (group: EventGroup): string =>
  EVENT_GROUPS.find((one) => one.id === group)?.label ?? group;

/** Whose event it is, as its windows are listed: a change's id, or a project's key. */
const ownerOf = ({ change, project, workspace }: LoggedEventDto): string | undefined =>
  change ??
  (project === undefined || workspace === undefined ? undefined : projectWindowsKey(workspace, project));

export function EventLogPage({
  workspace,
  windows,
  onOpenChange,
  onOpenProject,
  onOpenWindow,
  onNotificationSettings,
}: EventLogPageProps): JSX.Element {
  const client = useWorkspaceClient();
  const source = useWorkspaceSource();
  const blocked = useSourceAvailability(source).status._tag !== "available";
  const [group, setGroup] = useState<EventGroup | "">("");
  const [change, setChange] = useState("");
  const [page, setPage] = useState<EventLogPageDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The changes seen while the page is open: the filter's choices, which must not shrink to the one
  // chosen.
  const [changes, setChanges] = useState<readonly string[]>([]);
  // The newest read wins: an older one answering late, or one for other filters, is dropped.
  const loadSeq = useRef(0);

  const read = useCallback(
    (before?: string): Promise<EventLogPageDto> =>
      client.eventLog.list({
        ...(workspace === undefined ? {} : { workspace }),
        ...(group === "" ? {} : { kinds: kindsOfGroup(group) }),
        ...(change === "" ? {} : { change }),
        ...(before === undefined ? {} : { before }),
      }),
    [client, workspace, group, change],
  );
  const failed = (cause: unknown): void => {
    if (gateFailureOf(cause) !== undefined) return; // the banner explains, not this one
    setError(cause instanceof Error ? cause.message : String(cause));
  };
  const noteChanges = (events: readonly LoggedEventDto[]): void =>
    setChanges((known) => {
      const all = new Set([...known, ...events.flatMap((event) => event.change ?? [])]);
      return all.size === known.length ? known : [...all].sort();
    });

  const load = useCallback((): void => {
    if (blocked) return;
    const seq = ++loadSeq.current;
    read().then(
      (newest) => {
        if (seq !== loadSeq.current) return;
        setPage((shown) => withNewest(shown, newest));
        noteChanges(newest.events);
        setError(null);
      },
      (cause: unknown) => {
        if (seq === loadSeq.current) failed(cause);
      },
    );
  }, [read, blocked]);
  // Other filters are another list: drop this one before the load below, in the same commit.
  useEffect(() => {
    loadSeq.current += 1;
    setPage(null);
  }, [read]);
  useEffect(load, [load]);
  useEventLogNews(source, load);

  // Which list an older page was asked for: one answering after the filters moved is dropped.
  const currentRead = useRef(read);
  currentRead.current = read;
  const showOlder = (): void => {
    if (page?.older === undefined) return;
    setLoadingOlder(true);
    read(page.older)
      .then((older) => {
        if (currentRead.current !== read) return;
        setPage((shown) => (shown === null ? shown : withOlder(shown, older)));
        noteChanges(older.events);
      })
      .catch(failed)
      .finally(() => setLoadingOlder(false));
  };

  const open = (event: LoggedEventDto, owner: string): void => {
    const live = windows[changeKey(source, owner)]?.some((window) => window.id === event.window);
    const project = projectOfWindowsKey(owner);
    if (event.window !== undefined && live === true) onOpenWindow(source, owner, event.window);
    else if (project === undefined) onOpenChange(source, owner);
    else onOpenProject(source, project.workspace, project.project);
  };

  const filtered = group !== "" || change !== "";
  return (
    <div className="page event-log-page" data-testid="event-log-page">
      <PageChrome title="Events" />
      <div className="event-log-filters">
        <select
          aria-label="Kind of event"
          value={group}
          onChange={(event) => setGroup(event.target.value as EventGroup | "")}
        >
          <option value="">All events</option>
          {EVENT_GROUPS.map((one) => (
            <option key={one.id} value={one.id}>
              {one.label}
            </option>
          ))}
        </select>
        <select aria-label="Change" value={change} onChange={(event) => setChange(event.target.value)}>
          <option value="">All changes</option>
          {changes.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <span className="hint">
          Kept for 30 days.{" "}
          {source === "" ? (
            <button className="link" onClick={onNotificationSettings}>
              Choose which events notify you
            </button>
          ) : (
            "This workspace's own server decides which of them notify you."
          )}
        </span>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {page === null && error === null && <p className="hint">loading…</p>}
      {page !== null && page.events.length === 0 && (
        <p className="hint">{filtered ? "No events match these filters." : "Nothing has happened yet."}</p>
      )}
      {byDay(page?.events ?? []).map(({ day, events }) => (
        <section key={`${day}-${events[0]?.id ?? ""}`}>
          <h3 className="section">{day}</h3>
          <ol className="event-log-list">
            {events.map((event) => {
              const { label, group: of } = EVENT_KIND_INFO[event.kind];
              const about = ownerOf(event);
              const row = (
                <>
                  <time dateTime={event.at}>{timeOfDay(event.at)}</time>
                  <span className="event-log-group" title={label}>
                    {groupLabel(of)}
                  </span>
                  <span className="event-log-text">
                    <span className="event-log-title">{event.title}</span>
                    {event.detail !== undefined && <span className="event-log-detail">{event.detail}</span>}
                  </span>
                  <span className="event-log-change">{event.change ?? event.project}</span>
                </>
              );
              return (
                <li key={event.id}>
                  {about === undefined ? (
                    <div className="event-log-row">{row}</div>
                  ) : (
                    <button className="event-log-row" onClick={() => open(event, about)}>
                      {row}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      {page?.older !== undefined && (
        <button className="event-log-older" disabled={loadingOlder || blocked} onClick={showOlder}>
          Show older
        </button>
      )}
    </div>
  );
}
