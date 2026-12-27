/** A project's Schedules view: what Corvi starts by itself in this project, when each runs next and how
 * its last run went. */
import { Fragment, type JSX, useRef, useState } from "react";
import type { ProjectDto } from "@corvi/contracts/projects";
import type { ScheduleDto, ScheduleRunDto } from "@corvi/contracts/schedules";

import { useLeaderGroup } from "../app-root/keyboard/leader.tsx";
import { useChangeClient, useSource } from "../app-root/sources/sources.ts";
import { ago } from "../domain/time.ts";
import { ScheduleDialog } from "./ScheduleDialog.tsx";
import { momentText, timingText } from "./timing.ts";
import { useSchedules } from "./useSchedules.ts";

const OUTCOMES: Readonly<Record<ScheduleRunDto["outcome"], string>> = {
  started: "started",
  skipped: "was skipped",
  failed: "failed",
};

function LastRun({
  run,
  open,
  onOpenWindow,
  onOpenChange,
}: {
  readonly run: ScheduleRunDto | undefined;
  /** The project's open terminal windows. */
  readonly open: ReadonlySet<string>;
  readonly onOpenWindow: (window: string) => void;
  readonly onOpenChange: (change: string) => void;
}): JSX.Element {
  if (run === undefined) return <span>has not run yet</span>;
  const { outcome, at, window, changes = [], detail } = run;
  return (
    <span className={outcome === "failed" ? "project-problem" : ""}>
      last run {OUTCOMES[outcome]} {ago(at)}
      {detail === undefined ? "" : `: ${detail}`}
      {window !== undefined && open.has(window) && (
        <>
          {" · "}
          <button type="button" className="link" onClick={() => onOpenWindow(window)}>
            open its agent
          </button>
        </>
      )}
      {changes.map((change) => (
        <Fragment key={change}>
          {" · "}
          <button type="button" className="link" onClick={() => onOpenChange(change)}>
            {change}
          </button>
        </Fragment>
      ))}
    </span>
  );
}

export function ProjectSchedules({
  project,
  blocked,
  openWindows,
  onOpenWindow,
  onOpenChange,
}: {
  readonly project: ProjectDto;
  /** Its server cannot be reached: it is read, not changed. */
  readonly blocked: boolean;
  /** The project's open terminal windows, by id: an agent of a run is one of them until it is closed. */
  readonly openWindows: ReadonlySet<string>;
  readonly onOpenWindow: (window: string) => void;
  readonly onOpenChange: (change: string) => void;
}): JSX.Element {
  const client = useChangeClient();
  const source = useSource();
  const { workspace, id, archived } = project;
  const { schedules, error, reload } = useSchedules({
    client,
    source,
    workspace,
    project: id,
    wanted: !blocked,
  });
  const [dialog, setDialog] = useState<{ readonly schedule?: ScheduleDto } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const locked = blocked || archived;
  const of = { workspace, project: id };

  const turn = (schedule: ScheduleDto, enabled: boolean): void => {
    setFailure(null);
    client.schedules
      .update(of, schedule.id, { revision: schedule.revision, enabled })
      .catch((cause: Error) => setFailure(cause.message))
      .finally(reload);
  };
  const runNow = (schedule: ScheduleDto): void => {
    setFailure(null);
    setStarting(schedule.id);
    client.schedules
      .run(of, schedule.id)
      .catch((cause: Error) => setFailure(cause.message))
      .finally(() => {
        setStarting(null);
        reload();
      });
  };

  const newRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // The letters the page's own row leaves free.
  useLeaderGroup("project-schedules", "hj", () => [
    { kind: "target", element: newRef.current },
    {
      kind: "selector",
      align: "start",
      items: () =>
        [...(listRef.current?.querySelectorAll<HTMLElement>("[data-schedule-edit]") ?? [])].map(
          (element) => ({
            element,
          }),
        ),
      outline: () => listRef.current,
    },
  ]);

  const row = (schedule: ScheduleDto): JSX.Element => {
    const { title, cron, timezone, enabled, problem, waiting, next, runs, file } = schedule;
    return (
      <li key={schedule.id} className={`schedule-row${enabled ? "" : " off"}`} data-schedule={schedule.id}>
        <div className="schedule-row-top">
          <span className="project-row-title">{title}</span>
          <span className="spacer" />
          {problem === undefined && (
            <>
              <label className="schedule-switch">
                <input
                  type="checkbox"
                  aria-label={`${title} is on`}
                  checked={enabled}
                  disabled={locked}
                  onChange={(event) => turn(schedule, event.target.checked)}
                />
                <span>On</span>
              </label>
              <button
                type="button"
                aria-label={`Run ${title} now`}
                disabled={locked || starting !== null}
                onClick={() => runNow(schedule)}
              >
                {starting === schedule.id ? "Starting…" : "Run now"}
              </button>
              <button
                type="button"
                data-schedule-edit
                aria-label={`Edit ${title}`}
                disabled={locked}
                onClick={() => setDialog({ schedule })}
              >
                Edit…
              </button>
            </>
          )}
        </div>
        {problem === undefined ? (
          <div className="schedule-row-second">
            <span title={cron}>
              {timingText(cron)}
              {timezone === undefined ? "" : ` (${timezone})`}
            </span>
            <span>
              {waiting !== undefined
                ? waiting === "agent"
                  ? "due, waits for the standing agent"
                  : "due, waits for a free slot"
                : next !== undefined
                  ? `next ${momentText(next)}`
                  : archived
                    ? "does not run in an archived project"
                    : "turned off"}
            </span>
          </div>
        ) : (
          <div className="schedule-row-second project-problem">
            {file} does not run: {problem}.{/* A file that reads has its times: the problem is elsewhere. */}
            {cron === "" ? " Correct it in the Files view." : ""}
          </div>
        )}
        <div className="schedule-row-second">
          <LastRun run={runs[0]} open={openWindows} onOpenWindow={onOpenWindow} onOpenChange={onOpenChange} />
        </div>
      </li>
    );
  };

  return (
    <section className="project-schedules">
      {(failure ?? error) && <div className="error-banner">{failure ?? error}</div>}
      <div className="project-actions">
        <button ref={newRef} className="create" disabled={locked} onClick={() => setDialog({})}>
          New schedule
        </button>
      </div>
      {schedules === undefined && error === null && <p className="hint">loading…</p>}
      {schedules?.length === 0 && (
        <p className="hint">
          No schedules yet. A schedule gives an agent of this project work at set times, such as updating the
          dependencies every Monday. It runs while Corvi does: a time that passed meanwhile is made up for
          once Corvi is back.
        </p>
      )}
      <ul className="project-list" ref={listRef}>
        {schedules?.map(row)}
      </ul>
      {dialog !== null && (
        <ScheduleDialog
          client={client}
          project={project}
          {...dialog}
          onSaved={() => {
            setDialog(null);
            reload();
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
