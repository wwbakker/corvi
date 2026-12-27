/** A project's schedules, read again whenever its server says a project changed: a run says so too. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CorviClient } from "@corvi/client";
import type { EventNameDto } from "@corvi/contracts/events";
import type { ScheduleDto } from "@corvi/contracts/schedules";

import { useSourceEvents } from "../app-root/events.ts";

const PROJECT_EVENTS: readonly EventNameDto[] = ["projects"];

export type SchedulesState = {
  /** Undefined until they have been read. */
  readonly schedules: readonly ScheduleDto[] | undefined;
  readonly error: string | null;
  readonly reload: () => void;
};

export const useSchedules = ({
  client,
  source,
  workspace,
  project,
  wanted,
}: {
  readonly client: CorviClient;
  readonly source: string;
  readonly workspace: string;
  readonly project: string;
  /** False while its server cannot be reached: what was read stays. */
  readonly wanted: boolean;
}): SchedulesState => {
  const [schedules, setSchedules] = useState<readonly ScheduleDto[]>();
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const reload = useCallback((): void => {
    if (!wanted) return;
    const mine = ++seq.current;
    client.schedules.list({ workspace, project }).then(
      (read) => {
        if (mine !== seq.current) return;
        setSchedules(read.schedules);
        setError(null);
      },
      (cause: Error) => {
        if (mine === seq.current) setError(cause.message);
      },
    );
  }, [client, workspace, project, wanted]);
  useEffect(reload, [reload]);
  useSourceEvents(source, PROJECT_EVENTS, reload);
  return { schedules, error, reload };
};
