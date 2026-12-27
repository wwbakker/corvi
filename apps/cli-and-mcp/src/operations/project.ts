/** A workspace's projects: the long-lived folders beside its changes. Listing, looking at and making one;
 * their files are read and written as files, and `PROJECT.md` is the record. */
import { resolve } from "node:path";
import { Schema } from "effect";

import type { ProjectTarget, SchedulesOf } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import type { ProjectDetailDto, ProjectDto } from "@corvi/contracts/projects";
import {
  SCHEDULE_EXTENSION,
  ScheduleAgentSchema,
  type ScheduleDto,
  type ScheduleRunDto,
} from "@corvi/contracts/schedules";

import { CliFailure, EXIT } from "../errors.ts";
import { done, ownProjectIn, ownWorkspace } from "./shared.ts";
import { operation, type OperationContext } from "./types.ts";

const WorkspaceParameter = Schema.optionalKey(Schema.String).annotate({
  description: "the workspace's id (default: this pane's own, else the default workspace)",
});

/** Whose projects: the workspace named, else the pane's own, by its change when it has one. */
const targetOf = (
  { role }: Pick<OperationContext, "role">,
  named: string | undefined,
): ProjectTarget | undefined => {
  if (named !== undefined && named !== "") return { workspace: named };
  if (role.role === "change") return { change: role.changeId };
  const workspace = ownWorkspace(role);
  return workspace === undefined ? undefined : { workspace };
};

/** The project a pane is about: its own, or its change's. None in another `workspace` than the pane's,
 * which has other projects. */
const paneProject = async (
  { role, client }: Pick<OperationContext, "role" | "client">,
  workspace: string | undefined,
): Promise<string | undefined> => {
  if (role.role !== "change") return ownProjectIn(role, workspace || ownWorkspace(role));
  const change = await client.changes.read(ChangeId.make(role.changeId));
  // A change that names no workspace is in the first one, whose id is not known here.
  const elsewhere = change.workspace !== undefined && workspace && workspace !== change.workspace;
  return elsewhere ? undefined : change.project;
};

const line = (project: ProjectDto): string => {
  const notes = [
    ...(project.archived ? ["archived"] : []),
    ...(project.problem === undefined ? [] : [project.problem]),
  ];
  return `${project.id}\t${project.title}${notes.length === 0 ? "" : ` (${notes.join("; ")})`}\t${project.path}`;
};

const describe = ({ history, ...project }: ProjectDetailDto): string => {
  const waiting = history.uncommitted === 0 ? "" : `; ${history.uncommitted} changed since`;
  return [
    `id:           ${project.id}`,
    `title:        ${project.title}`,
    `workspace:    ${project.workspace}`,
    `folder:       ${project.path}`,
    `repositories: ${project.repositories.join(", ") || "-"}`,
    ...(project.archived ? ["archived:     yes"] : []),
    `last commit:  ${history.latest === undefined ? "none yet" : `${history.latest.hash} ${history.latest.at} ${history.latest.subject}`}${waiting}`,
    ...(history.problem === undefined ? [] : [`not committed: ${history.problem}`]),
    ...(project.problem === undefined ? [] : [`problem:      ${project.problem}`]),
  ].join("\n");
};

export const projectList = operation({
  name: "project.list",
  cliPath: ["project", "list"],
  audience: { agent: "project" },
  summary: "the workspace's projects, each with its folder",
  scope: "global",
  parameters: Schema.Struct({
    archived: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true to list the archived ones too",
    }),
    workspace: WorkspaceParameter,
  }),
  run: async (context, params) => {
    const { projects } = await context.client.projects.list(targetOf(context, params.workspace));
    const listed = projects.filter((project) => params.archived === true || !project.archived);
    return done(listed, listed.length === 0 ? "no projects" : listed.map(line).join("\n"));
  },
});

export const projectShow = operation({
  name: "project.show",
  cliPath: ["project", "show"],
  audience: { agent: "project" },
  summary: "a project's folder, repositories and last commit; its files are read as files",
  scope: "global",
  parameters: Schema.Struct({
    id: Schema.optionalKey(Schema.String).annotate({
      description: "the project's id (default: this pane's own project, or its change's)",
    }),
    workspace: WorkspaceParameter,
  }),
  cli: { positionals: ["id"] },
  run: async (context, params) => {
    const id = params.id || (await paneProject(context, params.workspace));
    if (id === undefined)
      throw new CliFailure("project show needs the project's id: project list prints them", EXIT.usage);
    const project = await context.client.projects.get(id, targetOf(context, params.workspace));
    return done(project, describe(project));
  },
});

export const projectCreate = operation({
  name: "project.create",
  cliPath: ["project", "create"],
  audience: { agent: "project" },
  summary: "make a project: a folder with a PROJECT.md and a history of its own",
  scope: "global",
  parameters: Schema.Struct({
    title: Schema.NonEmptyString.annotate({ description: "the project's title, which names its folder too" }),
    repositories: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "the paths of the repositories it is about (relative to the working directory)",
    }),
    about: Schema.optionalKey(Schema.String).annotate({
      description: "what it is about, as Markdown: the text of its PROJECT.md",
    }),
    workspace: WorkspaceParameter,
  }),
  cli: { positionals: ["title"], aliases: { repository: "repositories" } },
  run: async (context, params) => {
    const project = await context.client.projects.create(
      {
        title: params.title,
        ...(params.repositories === undefined
          ? {}
          : {
              // `~` is the server's to write out: the shell has already done it for a person.
              repositories: params.repositories.map((path) =>
                path.startsWith("~") ? path : resolve(context.cwd, path),
              ),
            }),
        ...(params.about === undefined ? {} : { about: params.about }),
      },
      targetOf(context, params.workspace),
    );
    return done(project, `created project ${project.id}\n${describe(project)}`);
  },
});

const ProjectParameter = Schema.optionalKey(Schema.String).annotate({
  description: "the project's id (default: this pane's own project, or its change's)",
});

/** The project whose schedules an operation is about. */
const schedulesOf = async (
  context: OperationContext,
  params: { readonly project?: string; readonly workspace?: string },
): Promise<SchedulesOf> => {
  const project = params.project || (await paneProject(context, params.workspace));
  if (project === undefined)
    throw new CliFailure("a schedule needs its project's id: project list prints them", EXIT.usage);
  return { ...targetOf(context, params.workspace), project };
};

const runText = ({ at, outcome, changes, detail }: ScheduleRunDto): string =>
  `${outcome} ${at}${changes === undefined ? "" : ` (${changes.join(", ")})`}${detail === undefined ? "" : `: ${detail}`}`;

const scheduleLine = (schedule: ScheduleDto): string => {
  const [last] = schedule.runs;
  const when =
    schedule.problem !== undefined
      ? `does not run: ${schedule.problem}`
      : schedule.enabled
        ? schedule.waiting !== undefined
          ? schedule.waiting === "agent"
            ? "due, waits for the standing agent"
            : "due, waits for a free slot"
          : `next ${schedule.next ?? "-"}`
        : "off";
  return `${schedule.id}\t${schedule.cron || "-"}\t${when}\t${last === undefined ? "never ran" : `last ${runText(last)}`}`;
};

export const projectScheduleList = operation({
  name: "project.schedule.list",
  cliPath: ["project", "schedule", "list"],
  audience: { agent: "project" },
  summary: "a project's schedules: when each runs next and how its last run went",
  scope: "global",
  parameters: Schema.Struct({ project: ProjectParameter, workspace: WorkspaceParameter }),
  cli: { positionals: ["project"] },
  run: async (context, params) => {
    const { schedules } = await context.client.schedules.list(await schedulesOf(context, params));
    return done(schedules, schedules.length === 0 ? "no schedules" : schedules.map(scheduleLine).join("\n"));
  },
});

export const projectScheduleCreate = operation({
  name: "project.schedule.create",
  cliPath: ["project", "schedule", "create"],
  audience: { agent: "project" },
  summary: `make a schedule: at its times an agent of the project gets its text. It is a file, <name>${SCHEDULE_EXTENSION} in the project's folder: edit or delete that to change it`,
  scope: "global",
  parameters: Schema.Struct({
    title: Schema.NonEmptyString.annotate({
      description: "what it is called: it names the file",
    }),
    cron: Schema.NonEmptyString.annotate({
      description:
        "when: minute, hour, day of the month, month, day of the week (0 9 * * 1 is Mondays at nine)",
    }),
    text: Schema.NonEmptyString.annotate({
      description: "what the agent is asked, as Markdown. It can make a change for it",
    }),
    timezone: Schema.optionalKey(Schema.String).annotate({
      description: "the time zone of the times, such as Europe/Amsterdam (default: the computer's)",
    }),
    waitForSlot: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "true to wait while the workspace has as many changes working as orchestratorMaxActive allows (default: start on time)",
    }),
    agent: Schema.optionalKey(ScheduleAgentSchema).annotate({
      description:
        "new for a new agent each time, standing for the project's standing agent, which remembers earlier runs and takes the text once it is free (default: new)",
    }),
    project: ProjectParameter,
    workspace: WorkspaceParameter,
  }),
  cli: { positionals: ["title"] },
  run: async (context, params) => {
    const schedule = await context.client.schedules.create(await schedulesOf(context, params), {
      title: params.title,
      cron: params.cron,
      text: params.text,
      ...(params.timezone === undefined ? {} : { timezone: params.timezone }),
      ...(params.waitForSlot === undefined ? {} : { waitForSlot: params.waitForSlot }),
      ...(params.agent === undefined ? {} : { agent: params.agent }),
    });
    return done(schedule, `created ${schedule.file}\n${scheduleLine(schedule)}`);
  },
});

export const projectScheduleRun = operation({
  name: "project.schedule.run",
  cliPath: ["project", "schedule", "run"],
  audience: { agent: "project" },
  summary:
    "run a schedule now, whatever its times: refused while an earlier run is not finished (its agent, or a change it made)",
  scope: "global",
  parameters: Schema.Struct({
    schedule: Schema.NonEmptyString.annotate({
      description: "the schedule's id, as project schedule list prints it",
    }),
    project: ProjectParameter,
    workspace: WorkspaceParameter,
  }),
  cli: { positionals: ["schedule"] },
  run: async (context, params) => {
    const schedule = await context.client.schedules.run(await schedulesOf(context, params), params.schedule);
    const [run] = schedule.runs;
    if (run?.outcome === "failed") throw new CliFailure(`${schedule.id} ${runText(run)}`, EXIT.failure);
    return done(schedule, run === undefined ? schedule.id : `${schedule.id} ${runText(run)}`);
  },
});

export const PROJECT_OPERATIONS = [
  projectList,
  projectShow,
  projectCreate,
  projectScheduleList,
  projectScheduleCreate,
  projectScheduleRun,
] as const;
