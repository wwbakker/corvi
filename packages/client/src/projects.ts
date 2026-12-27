/** Projects: the long-lived folders of a workspace.
 *
 * Every operation names its workspace, by id (the page) or by a change in it (an agent in a change);
 * the server that hosts the workspace answers. */
import {
  ProjectDetailSchema,
  ProjectListSchema,
  type ProjectCreateDto,
  type ProjectDetailDto,
  type ProjectListDto,
  type ProjectUpdateDto,
} from "@corvi/contracts/projects";

import { request, type RequestOptions, type Send } from "./transport.ts";

/** Whose projects: a workspace's, or those of the workspace a change is in. */
export type ProjectTarget = {
  readonly workspace?: string;
  readonly change?: string;
};

/** The path of the workspace's projects, of one of them, or of something of that one. */
export const projectPath = (target: ProjectTarget | undefined, id?: string, rest = ""): string => {
  const params = new URLSearchParams();
  if (target?.workspace) params.set("workspace", target.workspace);
  if (target?.change) params.set("change", target.change);
  const query = params.toString();
  return `/projects${id === undefined ? "" : `/${encodeURIComponent(id)}${rest}`}${query ? `?${query}` : ""}`;
};

export interface ProjectsApi {
  /** Every project of the workspace, archived ones included. */
  readonly list: (target?: ProjectTarget, options?: RequestOptions) => Promise<ProjectListDto>;
  readonly get: (id: string, target?: ProjectTarget, options?: RequestOptions) => Promise<ProjectDetailDto>;
  readonly create: (
    body: ProjectCreateDto,
    target?: ProjectTarget,
    options?: RequestOptions,
  ) => Promise<ProjectDetailDto>;
  /** Refused when `PROJECT.md` is no longer the version `body.revision` names. */
  readonly update: (
    id: string,
    body: ProjectUpdateDto,
    target?: ProjectTarget,
    options?: RequestOptions,
  ) => Promise<ProjectDetailDto>;
}

export const makeProjectsApi = (send: Send): ProjectsApi => ({
  list: (target, options) => request(send, "GET", projectPath(target), ProjectListSchema, options),
  get: (id, target, options) => request(send, "GET", projectPath(target, id), ProjectDetailSchema, options),
  create: (body, target, options) =>
    request(send, "POST", projectPath(target), ProjectDetailSchema, { ...options, body }),
  update: (id, body, target, options) =>
    request(send, "PATCH", projectPath(target, id), ProjectDetailSchema, { ...options, body }),
});
