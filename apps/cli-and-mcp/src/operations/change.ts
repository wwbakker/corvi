/** The change's record and lifecycle: list, create, show, complete, cancel, phase, repository. */
import { resolve } from "node:path";
import { Schema } from "effect";

import { ClientError } from "@corvi/client";
import type { ChangeWireDto, CheckoutSpecDto, RepoStateDto } from "@corvi/contracts/api";

import { CliFailure, EXIT } from "../errors.ts";
import { done, forceRefusal, inChange, ownProjectIn, ownWorkspace } from "./shared.ts";
import { operation, type OperationContext, type Outcome } from "./types.ts";

const NoParameters = Schema.Struct({});
const Force = Schema.optionalKey(Schema.Boolean).annotate({
  description: "true to go ahead and discard work nobody else has, when the refusal asked for it",
});

/** The phases a change can be moved to by hand; the terminal ones have their own operations. */
export const MANUAL_PHASES = ["Ideation", "Implementation", "Verification", "Blocked"] as const;

export const changeList = operation({
  name: "change.list",
  cliPath: ["change", "list"],
  audience: { agent: "change", project: true },
  summary: "every change",
  scope: "global",
  parameters: NoParameters,
  run: async ({ client }) => {
    const changes = await client.changes.list();
    return done(
      changes,
      changes.map((change) => `${change.id}\t${change.state ?? "-"}\t${change.title ?? ""}`).join("\n"),
    );
  },
});

/** What it means that a part of a new change failed, by who did it; another names itself. */
const PROVISION_FAILED: Readonly<Record<string, string>> = {
  git: "repository not checked out",
  workflow: "workflow not attached",
};

export const changeCreate = operation({
  name: "change.create",
  cliPath: ["change", "create"],
  audience: { agent: "change", project: true },
  summary: "make a new idea, then print the next steps",
  scope: "global",
  parameters: Schema.Struct({
    id: Schema.NonEmptyString.annotate({ description: "the new change's id, e.g. PROJ-123" }),
    title: Schema.NonEmptyString.annotate({ description: "the change's title" }),
    branch: Schema.optionalKey(Schema.String).annotate({
      description: "the branch its checkouts use (default: the id)",
    }),
    workspace: Schema.optionalKey(Schema.String).annotate({
      description:
        "the workspace it belongs to (default: a project's own in its pane, else the default workspace)",
    }),
    project: Schema.optionalKey(Schema.String).annotate({
      description:
        'the project of that workspace it belongs to, by its id; "" for none (default: a project\'s own in its pane)',
    }),
    workflow: Schema.optionalKey(Schema.String).annotate({
      description:
        'the workflow template it starts with, by id or key; "" for none (default: the defaultWorkflow setting)',
    }),
    plan: Schema.optionalKey(Schema.String).annotate({
      description: "its PLAN.md, as Markdown: what the change is to do",
    }),
    repositories: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
      description: "the absolute paths of the repositories it gets, each as a new worktree on its own branch",
    }),
    startAgent: Schema.optionalKey(Schema.Boolean).annotate({
      description: "true to start an agent in the new change on its workflow, once it is set up",
    }),
  }),
  cli: { positionals: ["id"] },
  run: async ({ client, surface, role, env }, params) => {
    const workspace = params.workspace || ownWorkspace(role);
    const project = params.project ?? ownProjectIn(role, workspace);
    const created = await client.changes.create({
      id: params.id,
      title: params.title,
      state: "Ideation",
      ...(params.branch === undefined || params.branch === "" ? {} : { branch: params.branch }),
      ...(workspace === undefined ? {} : { workspace }),
      ...(project === undefined || project === "" ? {} : { project }),
      ...(params.workflow === undefined ? {} : { workflow: params.workflow }),
      ...(params.plan === undefined || params.plan === "" ? {} : { plan: params.plan }),
      ...(params.repositories === undefined
        ? {}
        : {
            checkouts: params.repositories.map((path) => ({
              path,
              location: "new" as const,
              branch: { kind: "change" as const },
            })),
          }),
      ...(params.startAgent === true ? { startAgent: true } : {}),
      ...(env.CORVI_SESSION_ID ? { session: env.CORVI_SESSION_ID } : {}),
    });
    const dir = created.changeDir ?? "the change's directory";
    const id = created.change.id;
    const failed = created.provision.filter((entry) => !entry.ok);
    const checkoutFailed = failed.some((entry) => entry.integration === "git");
    const next = [
      ...(params.plan ? [] : [`write ${dir}/PLAN.md — the change's plan document`]),
      // Named with the new change: the creating caller usually belongs to another one.
      ...(params.repositories?.length && !checkoutFailed
        ? []
        : [surface.invocation(changeRepositoryAdd, { path: "<path>", change: id })]),
      surface.invocation(changePhase, { phase: "Implementation", change: id }),
    ];
    return done(
      { ...created, next },
      [
        `created ${id} (Ideation)`,
        ...failed
          .filter((entry) => entry.integration !== "agent")
          .map(
            (entry) =>
              `${PROVISION_FAILED[entry.integration] ?? entry.integration}: ${entry.error ?? "unknown problem"}`,
          ),
        ...created.provision
          .filter((entry) => entry.integration === "agent")
          .map((entry) =>
            entry.ok
              ? "an agent starts on the workflow once the change is set up"
              : `agent not started: ${entry.error ?? "unknown problem"}`,
          ),
        "next:",
        ...next.map((line) => `  ${line}`),
      ].join("\n"),
    );
  },
});

/** The change's project and where its files are; the change is shown without them if it is gone. */
const projectLine = async (
  client: OperationContext["client"],
  change: ChangeWireDto,
): Promise<string | undefined> => {
  if (change.project === undefined) return undefined;
  const { project } = change;
  const found = await client.projects.get(project, { change: change.id }).catch((error: unknown) => {
    if (error instanceof ClientError && error.status === 404) return undefined;
    throw error;
  });
  return found === undefined ? `${project} (gone)` : `${project} — its lasting files are in ${found.path}`;
};

export const changeShow = operation({
  name: "change.show",
  cliPath: ["change", "show"],
  audience: { agent: "change", project: true },
  summary: "this change's record",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const change = await context.client.changes.read(inChange(context));
    // Where its workflow stands, so an agent that never looked at the workflow tool still sees
    // there is one to follow.
    const workflow = (await context.client.workflow.read(inChange(context))).workflow;
    const current = workflow?.steps.find((step) => step.id === workflow.current);
    const project = await projectLine(context.client, change);
    return done(
      change,
      [
        `id:      ${change.id}`,
        `title:   ${change.title ?? ""}`,
        `state:   ${change.state ?? "-"}`,
        `branch:  ${change.branch}`,
        `created: ${change.createdAt}`,
        ...(project === undefined ? [] : [`project: ${project}`]),
        ...(workflow === null || workflow === undefined
          ? []
          : [
              workflow.active
                ? `workflow: ${current?.label ?? workflow.current} (${workflow.current}, ${workflow.status}) — see workflow show`
                : `workflow: off (at ${current?.label ?? workflow.current}) — the user works without it`,
            ]),
      ].join("\n"),
    );
  },
});

export const changeComplete = operation({
  name: "change.complete",
  cliPath: ["change", "complete"],
  audience: { agent: "change", project: false },
  summary: "merge and close it",
  scope: "change",
  parameters: Schema.Struct({ force: Force }),
  run: async (context, params) => {
    const id = inChange(context);
    const completed = await context.client.changes.complete(id, params.force ? { force: true } : undefined);
    return done(completed, `completed ${id}`);
  },
});

export const changeCancel = operation({
  name: "change.cancel",
  cliPath: ["change", "cancel"],
  audience: { agent: "change", project: false },
  summary: "abandon it, keeping what others can see",
  scope: "change",
  parameters: Schema.Struct({ force: Force }),
  run: async (context, params) => {
    const id = inChange(context);
    const cancelled = await context.client.changes
      .cancel(id, params.force ? { force: true } : undefined)
      .catch((error: unknown) => {
        throw forceRefusal(error, context.surface) ?? error;
      });
    return done(cancelled, [`cancelled ${id}`, ...(cancelled.notes ?? [])].join("\n"));
  },
});

export const changePhase = operation({
  name: "change.phase",
  cliPath: ["change", "phase"],
  audience: { agent: "change", project: false },
  summary: "move it to Ideation, Implementation, Verification or Blocked",
  scope: "change",
  parameters: Schema.Struct({
    phase: Schema.Literals(MANUAL_PHASES).annotate({
      description: `the phase to move to: ${MANUAL_PHASES.join(", ")}`,
    }),
  }),
  cli: { positionals: ["phase"] },
  run: async (context, params) => {
    const id = inChange(context);
    const updated = await context.client.changes.rename(id, { state: params.phase });
    return done(updated, `${id} is now ${updated.state ?? params.phase}`);
  },
});

const repositoryLine = (state: RepoStateDto): string => {
  const branch = state.branch.kind === "existing" ? `existing:${state.branch.name}` : state.branch.kind;
  // A new checkout says which kind it is; one that names none is a worktree.
  const checkout = state.location === "new" ? (state.kind ?? "worktree") : state.location;
  return [state.name, checkout, branch, state.base ?? "-", state.target ?? "-"].join("\t");
};

export const changeRepositoryList = operation({
  name: "change.repository.list",
  cliPath: ["change", "repository", "list"],
  audience: { agent: "change", project: false },
  summary: "the change's repositories, with the names remove takes",
  scope: "change",
  parameters: NoParameters,
  run: async (context) => {
    const states = await context.client.changes.repoStates(inChange(context));
    return done(states, states.map(repositoryLine).join("\n"));
  },
});

/** The checkouts a change has now, as the specs `setRepositories` takes back. */
const currentSpecs = (states: readonly RepoStateDto[]): CheckoutSpecDto[] =>
  states.map((state) => ({
    path: state.path,
    location: state.location,
    ...(state.kind === undefined ? {} : { kind: state.kind }),
    branch: state.branch,
    ...(state.base === undefined ? {} : { base: state.base }),
    ...(state.target === undefined ? {} : { target: state.target }),
  }));

/** Set the change's repositories to `specs`, reporting the provisioning failures by integration. */
const setRepositories = async (
  context: OperationContext,
  specs: readonly CheckoutSpecDto[],
  force: boolean,
): Promise<Outcome> => {
  const id = inChange(context);
  const result = await context.client.changes
    .setRepositories(id, { checkouts: [...specs], force })
    .catch((error: unknown) => {
      throw forceRefusal(error, context.surface) ?? error;
    });
  const failures = result.provision.filter((entry) => !entry.ok);
  return done(
    result,
    [
      ...(failures.length === 0
        ? [`repositories updated for ${id}`]
        : failures.map((entry) => `${entry.integration}: ${entry.error ?? entry.detail ?? "failed"}`)),
      ...(result.notes ?? []),
    ].join("\n"),
  );
};

export const changeRepositoryAdd = operation({
  name: "change.repository.add",
  cliPath: ["change", "repository", "add"],
  audience: { agent: "change", project: false },
  summary: "add a repository, or set a changed one up again",
  scope: "change",
  parameters: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description: "the repository's path (relative to the working directory)",
    }),
    location: Schema.optionalKey(Schema.Literals(["new", "original"])).annotate({
      description: "new: a checkout Corvi owns (the default); original: the repository's own checkout",
    }),
    kind: Schema.optionalKey(Schema.Literals(["clone", "worktree"])).annotate({
      description:
        "with location new. clone: a whole repository of its own; worktree: one linked to the repository, sharing its branches (the default)",
    }),
    branch: Schema.optionalKey(Schema.Literals(["change", "current", "existing"])).annotate({
      description:
        "change: the change's own branch (the default); current: the one checked out; existing: one named by branchName",
    }),
    branchName: Schema.optionalKey(Schema.String).annotate({
      description: "the existing branch to use, with branch existing",
    }),
    base: Schema.optionalKey(Schema.String).annotate({
      description: "the ref the change's branch is created from",
    }),
    target: Schema.optionalKey(Schema.String).annotate({ description: "the ref the change merges into" }),
    force: Force,
  }),
  cli: { positionals: ["path"] },
  check: (params, name) => {
    const branchKind = params.branch ?? "change";
    const branchName = params.branchName?.trim();
    if (branchKind === "existing" && (branchName === undefined || branchName === "")) {
      return `${name("branch")} existing needs ${name("branchName")} <name>`;
    }
    if (branchKind !== "existing" && params.branchName !== undefined) {
      return `${name("branchName")} only goes with ${name("branch")} existing`;
    }
    if ((params.location ?? "new") === "new" && branchKind === "current") {
      return "a new worktree cannot use the branch a source checkout has checked out";
    }
    if (params.location === "original" && params.kind !== undefined) {
      return `${name("kind")} only goes with ${name("location")} new`;
    }
    return undefined;
  },
  run: async (context, params) => {
    const location = params.location ?? "new";
    const branchKind = params.branch ?? "change";
    const states = await context.client.changes.repoStates(inChange(context));
    const specs = currentSpecs(states);
    const path = resolve(context.cwd, params.path);
    const spec: CheckoutSpecDto = {
      path,
      location,
      ...(params.kind === undefined ? {} : { kind: params.kind }),
      branch:
        branchKind === "existing"
          ? { kind: "existing", name: (params.branchName ?? "").trim() }
          : { kind: branchKind },
      ...(params.base === undefined || params.base === "" ? {} : { base: params.base }),
      ...(params.target === undefined || params.target === "" ? {} : { target: params.target }),
    };
    const index = specs.findIndex((existing) => existing.path === path);
    if (index === -1) specs.push(spec);
    else specs[index] = spec;
    return setRepositories(context, specs, params.force === true);
  },
});

export const changeRepositoryRemove = operation({
  name: "change.repository.remove",
  cliPath: ["change", "repository", "remove"],
  audience: { agent: "change", project: false },
  summary: "drop a repository by the name repository list prints",
  scope: "change",
  parameters: Schema.Struct({
    name: Schema.NonEmptyString.annotate({
      description: "the repository's name, as repository list prints it",
    }),
    force: Force,
  }),
  cli: { positionals: ["name"] },
  run: async (context, params) => {
    const states = await context.client.changes.repoStates(inChange(context));
    const index = states.findIndex((state) => state.name === params.name);
    if (index === -1) {
      throw new CliFailure(
        `no repository named ${params.name} — repository list shows the names`,
        EXIT.refused,
      );
    }
    const specs = currentSpecs(states);
    specs.splice(index, 1);
    return setRepositories(context, specs, params.force === true);
  },
});

export const CHANGE_OPERATIONS = [
  changeList,
  changeCreate,
  changeShow,
  changeComplete,
  changeCancel,
  changePhase,
  changeRepositoryList,
  changeRepositoryAdd,
  changeRepositoryRemove,
] as const;
