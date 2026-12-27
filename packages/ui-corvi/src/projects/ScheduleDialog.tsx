/** Making and editing a schedule: when, and what the agent is asked. */
import { type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { ProjectDto } from "@corvi/contracts/projects";
import type { ScheduleAgent, ScheduleDto } from "@corvi/contracts/schedules";

import { useConfirmShortcut } from "../app-root/keyboard/confirmShortcut.ts";
import { useDialog } from "../app-root/ui/useDialog.ts";
import {
  cronOf,
  momentText,
  NEW_TIMING,
  REPEAT_LABELS,
  REPEATS,
  type Repeat,
  type Timing,
  timingOf,
  WEEKDAYS,
} from "./timing.ts";

/** How long typing in the expression rests before the server is asked what it means. */
const PREVIEW_DELAY_MS = 250;

/** The next times of the expression, or what is wrong with it. */
const usePreview = (
  client: CorviClient,
  cron: string,
  timezone: string,
): { next?: readonly string[]; problem?: string } => {
  const [preview, setPreview] = useState<{ next?: readonly string[]; problem?: string }>({});
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      client.schedules.next({ cron, ...(timezone === "" ? {} : { timezone }) }).then(
        ({ next }) => alive && setPreview({ next }),
        (cause: Error) => alive && setPreview({ problem: cause.message }),
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, cron, timezone]);
  return preview;
};

/** Mounted while it is open. Escape and Cancel close it unsaved. */
export function ScheduleDialog({
  client,
  project,
  schedule,
  onSaved,
  onClose,
}: {
  readonly client: CorviClient;
  readonly project: ProjectDto;
  /** The one that is edited; absent for a new one. */
  readonly schedule?: ScheduleDto;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const { workspace, id: projectId } = project;
  const titleRef = useRef<HTMLInputElement>(null);
  const ref = useDialog(true, titleRef);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );

  const [title, setTitle] = useState(schedule?.title ?? "");
  const [text, setText] = useState(schedule?.text ?? "");
  const [timing, setTiming] = useState<Timing>(() =>
    schedule === undefined ? NEW_TIMING : timingOf(schedule.cron),
  );
  const [timezone, setTimezone] = useState(schedule?.timezone ?? "");
  const [waitForSlot, setWaitForSlot] = useState(schedule?.waitForSlot ?? false);
  const [agent, setAgent] = useState<ScheduleAgent>(schedule?.agent ?? "new");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cron = cronOf(timing);
  const { next, problem } = usePreview(client, cron, timezone.trim());
  const patchTiming = (patch: Partial<Timing>): void => setTiming((now) => ({ ...now, ...patch }));
  const chooseRepeat = (repeat: Repeat): void =>
    // The expression starts as what the pickers said.
    patchTiming({ repeat, ...(repeat === "cron" ? { cron } : {}) });

  const complete = title.trim() !== "" && text.trim() !== "";

  const save = (): void => {
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    const of = { workspace, project: projectId };
    const fields = { title: title.trim(), cron, text, waitForSlot, agent };
    const saved =
      schedule === undefined
        ? client.schedules.create(of, { ...fields, timezone: timezone.trim() })
        : client.schedules.update(of, schedule.id, {
            revision: schedule.revision,
            ...fields,
            timezone: timezone.trim() || null,
          });
    saved.then(onSaved).catch((cause: Error) => {
      setError(cause.message);
      setBusy(false);
    });
  };
  useConfirmShortcut(ref, true, save);

  const name = schedule === undefined ? "New schedule" : "Edit schedule";
  return (
    <dialog ref={ref} className="schedule-dialog" aria-label={name} onClose={onClose}>
      <h3>{name}</h3>
      <p className="hint">
        Each time, an agent of this project gets the text below, in the background. It makes a change when the
        work belongs in one. A run is skipped until the one before it is finished: its agent, and the changes
        it made.
      </p>
      {error && <div className="error-banner">{error}</div>}
      <form
        className="form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save();
        }}
      >
        <label>
          Title
          <input
            ref={titleRef}
            value={title}
            placeholder="Update dependencies"
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <div className="schedule-when">
          <label>
            Repeat
            <select value={timing.repeat} onChange={(event) => chooseRepeat(event.target.value as Repeat)}>
              {REPEATS.map((repeat) => (
                <option key={repeat} value={repeat}>
                  {REPEAT_LABELS[repeat]}
                </option>
              ))}
            </select>
          </label>
          {timing.repeat === "week" && (
            <label>
              Day
              <select
                value={timing.weekday}
                onChange={(event) => patchTiming({ weekday: Number(event.target.value) })}
              >
                {WEEKDAYS.map((day, index) => (
                  <option key={day} value={index}>
                    {day}
                  </option>
                ))}
              </select>
            </label>
          )}
          {timing.repeat === "month" && (
            <label>
              Day of the month
              <input
                type="number"
                min={1}
                max={31}
                // Not a number while it is empty.
                value={Number.isNaN(timing.monthDay) ? "" : timing.monthDay}
                required
                onChange={(event) => patchTiming({ monthDay: event.target.valueAsNumber })}
              />
            </label>
          )}
          {timing.repeat === "cron" ? (
            <label>
              Expression
              <input
                className="mono"
                value={timing.cron}
                placeholder="minute hour day month weekday"
                onChange={(event) => patchTiming({ cron: event.target.value })}
              />
            </label>
          ) : (
            <label>
              Time
              <input
                type="time"
                value={timing.time}
                onChange={(event) => patchTiming({ time: event.target.value || "00:00" })}
              />
            </label>
          )}
          <label>
            Time zone
            <input
              value={timezone}
              placeholder="this computer's"
              onChange={(event) => setTimezone(event.target.value)}
            />
          </label>
        </div>
        <p className={problem === undefined ? "hint schedule-next" : "schedule-next project-problem"}>
          {problem ?? (next === undefined ? "Next: …" : `Next: ${next.map(momentText).join(" · ")}`)}
        </p>
        <label>
          What the agent is asked
          <textarea
            rows={8}
            value={text}
            placeholder="Update every dependency to its latest version…"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <label>
          Agent
          <select value={agent} onChange={(event) => setAgent(event.target.value as ScheduleAgent)}>
            <option value="new">A new agent each time</option>
            <option value="standing">The project's standing agent</option>
          </select>
        </label>
        <p className="hint">
          {agent === "new"
            ? "It starts without what earlier runs knew, and its terminal is closed as the next run starts."
            : "The one agent that also picks up feedback. It remembers earlier runs, and is started when it is not running. While it is busy, the run waits."}
        </p>
        <label className="wizard-check">
          <input
            type="checkbox"
            checked={waitForSlot}
            onChange={(event) => setWaitForSlot(event.target.checked)}
          />
          <span>
            Wait while the workspace has its maximum of changes working (<code>orchestratorMaxActive</code>).
            Otherwise it starts on time.
          </span>
        </label>
      </form>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!complete || busy} onClick={save}>
          {busy ? "Saving…" : schedule === undefined ? "Create schedule" : "Save"}
          <kbd className="key-hint" aria-hidden="true">
            Ctrl+Enter
          </kbd>
        </button>
      </div>
    </dialog>
  );
}
