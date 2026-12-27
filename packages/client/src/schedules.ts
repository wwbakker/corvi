/** A project's schedules. Every operation names the project and its workspace, as the projects' own do;
 * the server that has the project runs them. */
import {
  ScheduleListSchema,
  ScheduleSchema,
  ScheduleTimesSchema,
  type ScheduleCreateDto,
  type ScheduleDto,
  type ScheduleListDto,
  type ScheduleTimesDto,
  type ScheduleUpdateDto,
} from "@corvi/contracts/schedules";

import { projectPath, type ProjectTarget } from "./projects.ts";
import { request, type RequestOptions, type Send } from "./transport.ts";

/** The project whose schedules, by its id. */
export type SchedulesOf = ProjectTarget & { readonly project: string };

const path = ({ project, ...target }: SchedulesOf, rest = ""): string =>
  projectPath(target, project, `/schedules${rest}`);
const named = (id: string): string => `/${encodeURIComponent(id)}`;

export interface SchedulesApi {
  readonly list: (of: SchedulesOf, options?: RequestOptions) => Promise<ScheduleListDto>;
  readonly create: (
    of: SchedulesOf,
    body: ScheduleCreateDto,
    options?: RequestOptions,
  ) => Promise<ScheduleDto>;
  /** Refused when the file is no longer the version `body.revision` names. */
  readonly update: (
    of: SchedulesOf,
    id: string,
    body: ScheduleUpdateDto,
    options?: RequestOptions,
  ) => Promise<ScheduleDto>;
  /** Run it now, whatever its times. Answers once its agent is started, or could not be: its newest
   * run says which. Refused while an earlier run is not finished. */
  readonly run: (of: SchedulesOf, id: string, options?: RequestOptions) => Promise<ScheduleDto>;
  /** The next times of an expression, or a refusal that says what is wrong with it. */
  readonly next: (
    timing: { readonly cron: string; readonly timezone?: string },
    options?: RequestOptions,
  ) => Promise<ScheduleTimesDto>;
}

export const makeSchedulesApi = (send: Send): SchedulesApi => ({
  list: (of, options) => request(send, "GET", path(of), ScheduleListSchema, options),
  create: (of, body, options) => request(send, "POST", path(of), ScheduleSchema, { ...options, body }),
  update: (of, id, body, options) =>
    request(send, "PATCH", path(of, named(id)), ScheduleSchema, { ...options, body }),
  run: (of, id, options) => request(send, "POST", path(of, `${named(id)}/run`), ScheduleSchema, options),
  next: ({ cron, timezone }, options) => {
    const query = new URLSearchParams({ cron, ...(timezone === undefined ? {} : { timezone }) });
    return request(send, "GET", `/schedules/next?${query.toString()}`, ScheduleTimesSchema, options);
  },
});
