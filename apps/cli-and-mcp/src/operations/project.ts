/** A workspace's projects: the long-lived folders beside its changes. Listing, looking at and making one;
 * their files are read and written as files, and `PROJECT.md` is the record. */
import { resolve } from "node:path";
import { Schema } from "effect";

import type { ProjectTarget } from "@corvi/client";
import { ChangeId } from "@corvi/contracts/changes";
import type { ProjectDetailDto, ProjectDto } from "@corvi/contracts/projects";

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

export const PROJECT_OPERATIONS = [projectList, projectShow, projectCreate] as const;
