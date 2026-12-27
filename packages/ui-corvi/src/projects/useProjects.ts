/** A workspace's projects, read from the server that has them and again whenever it says they changed. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CorviClient, ProjectTarget } from "@corvi/client";
import type { EventNameDto } from "@corvi/contracts/events";
import type { ProjectDto } from "@corvi/contracts/projects";

import { useSourceEvents } from "../app-root/events.ts";

const PROJECT_EVENTS: readonly EventNameDto[] = ["projects"];

export type ProjectsState = {
  /** Undefined until they have been read. */
  readonly projects: readonly ProjectDto[] | undefined;
  readonly error: string | null;
  readonly reload: () => void;
};

export const useProjects = ({
  client,
  source,
  target,
  wanted = true,
}: {
  readonly client: CorviClient;
  readonly source: string;
  /** Whose projects: a workspace's, or those of the workspace a change is in. */
  readonly target: ProjectTarget;
  /** Nothing is asked while false: the server cannot be reached, or nobody looks. */
  readonly wanted?: boolean;
}): ProjectsState => {
  const [projects, setProjects] = useState<readonly ProjectDto[]>();
  const [error, setError] = useState<string | null>(null);
  const { workspace, change } = target;
  // The newest read wins: one for another workspace, or an older one answering late, is dropped.
  const seq = useRef(0);
  useEffect(() => {
    seq.current += 1;
    setProjects(undefined);
    setError(null);
  }, [client, workspace, change]);
  const reload = useCallback((): void => {
    if (!wanted) return;
    const mine = ++seq.current;
    client.projects
      .list({
        ...(workspace === undefined ? {} : { workspace }),
        ...(change === undefined ? {} : { change }),
      })
      .then(
        (listed) => {
          if (mine !== seq.current) return;
          setProjects(listed.projects);
          setError(null);
        },
        (cause: Error) => {
          if (mine === seq.current) setError(cause.message);
        },
      );
  }, [client, workspace, change, wanted]);
  useEffect(reload, [reload]);
  useSourceEvents(source, PROJECT_EVENTS, reload);
  return { projects, error, reload };
};
