/** One project with its history, read again whenever its server says a project changed, and its edits. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ClientError, type CorviClient } from "@corvi/client";
import type { EventNameDto } from "@corvi/contracts/events";
import type { ProjectDetailDto, ProjectUpdateDto } from "@corvi/contracts/projects";

import { useSourceEvents } from "../app-root/events.ts";

const PROJECT_EVENTS: readonly EventNameDto[] = ["projects"];

/** An edit made against the record as it is now, not as the page last drew it. */
export type ProjectEdit = (project: ProjectDetailDto) => Omit<ProjectUpdateDto, "revision">;

export type ProjectState = {
  readonly project: ProjectDetailDto | undefined;
  readonly error: string | null;
  readonly update: (edit: ProjectEdit) => Promise<ProjectDetailDto>;
};

const isConflict = (cause: unknown): boolean => cause instanceof ClientError && cause.status === 409;

/** Edit a project as it is now. */
export const editProject = async (
  client: CorviClient,
  { workspace, project: id }: { readonly workspace?: string | undefined; readonly project: string },
  edit: ProjectEdit,
): Promise<ProjectDetailDto> => {
  const target = workspace === undefined ? undefined : { workspace };
  const attempt = async (): Promise<ProjectDetailDto> => {
    const now = await client.projects.get(id, target);
    return client.projects.update(id, { revision: now.revision, ...edit(now) }, target);
  };
  // `PROJECT.md` may be saved between the two (its text is typed on the project's page): once more, on
  // the file as that left it.
  return attempt().catch((cause: unknown) => {
    if (isConflict(cause)) return attempt();
    throw cause;
  });
};

export const useProject = ({
  client,
  source,
  workspace,
  id,
  wanted,
}: {
  readonly client: CorviClient;
  readonly source: string;
  readonly workspace: string;
  readonly id: string;
  /** False while its server cannot be reached: what was read stays. */
  readonly wanted: boolean;
}): ProjectState => {
  const [project, setProject] = useState<ProjectDetailDto>();
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const reload = useCallback((): void => {
    if (!wanted) return;
    const mine = ++seq.current;
    client.projects.get(id, { workspace }).then(
      (read) => {
        if (mine !== seq.current) return;
        setProject(read);
        setError(null);
      },
      (cause: Error) => {
        if (mine === seq.current) setError(cause.message);
      },
    );
  }, [client, workspace, id, wanted]);
  useEffect(reload, [reload]);
  useSourceEvents(source, PROJECT_EVENTS, reload);

  const update = async (edit: ProjectEdit): Promise<ProjectDetailDto> => {
    const written = await editProject(client, { workspace, project: id }, edit);
    seq.current += 1;
    setProject(written);
    return written;
  };
  return { project, error, update };
};
