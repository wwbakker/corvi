/** `corvi change` command group: list, create, show, complete, cancel, phase, repository. */
import { resolve } from "node:path";
import type { CorviClient } from "@corvi/client";
import type { CheckoutSpecDto, CreateChangeBodyDto, RepoStateDto } from "@corvi/contracts/api";
import type { BranchPlan, ChangePhase } from "@corvi/contracts/changes";
import { boolFlag, stringFlag, type ParsedArgs } from "../args.ts";
import { CliFailure, EXIT } from "../errors.ts";
import { emit, forceRefusal, requireChange, type Io } from "./shared.ts";

const PHASES: readonly ChangePhase[] = ["Ideation", "Implementation", "Verification", "Blocked"];

export const createTarget = (args: ParsedArgs): CreateChangeBodyDto => {
  const id = args.positionals[2];
  if (id === undefined || id === "") {
    throw new CliFailure("change create needs an id", EXIT.usage);
  }
  const title = stringFlag(args, "title");
  if (title === undefined || title === "") {
    throw new CliFailure("change create needs --title <title>", EXIT.usage);
  }
  const branch = stringFlag(args, "branch");
  const workspace = stringFlag(args, "workspace");
  return {
    id,
    title,
    state: "Ideation",
    ...(branch === undefined || branch === "" ? {} : { branch }),
    ...(workspace === undefined || workspace === "" ? {} : { workspace }),
  };
};

type RepositoryCommand =
  | { readonly sub: "list" }
  | {
      readonly sub: "add";
      readonly path: string;
      readonly location: CheckoutSpecDto["location"];
      readonly branch: BranchPlan;
      readonly base?: string;
      readonly target?: string;
    }
  | { readonly sub: "remove"; readonly name: string };

export const repositoryTarget = (args: ParsedArgs): RepositoryCommand => {
  const sub = args.positionals[2];
  if (sub !== "list" && sub !== "add" && sub !== "remove") {
    throw new CliFailure(
      sub === undefined
        ? "change repository needs a command: list, add, remove"
        : `unknown repository command: ${sub}`,
      EXIT.usage,
    );
  }
  if (sub === "list") return { sub };
  if (sub === "remove") {
    const name = args.positionals[3];
    if (name === undefined || name === "") {
      throw new CliFailure("change repository remove needs a name (repository list shows them)", EXIT.usage);
    }
    return { sub, name };
  }
  const path = args.positionals[3];
  if (path === undefined || path === "") {
    throw new CliFailure("change repository add needs a path", EXIT.usage);
  }
  const location = stringFlag(args, "location") ?? "new";
  if (location !== "new" && location !== "original") {
    throw new CliFailure(`--location takes new or original, not ${location}`, EXIT.usage);
  }
  const branch = stringFlag(args, "branch") ?? "change";
  if (branch !== "change" && branch !== "current" && branch !== "existing") {
    throw new CliFailure(`--branch takes change, current or existing, not ${branch}`, EXIT.usage);
  }
  const branchName = stringFlag(args, "branch-name");
  if (branch === "existing") {
    if (branchName === undefined || branchName.trim() === "") {
      throw new CliFailure("--branch existing needs --branch-name <name>", EXIT.usage);
    }
  } else if (branchName !== undefined) {
    throw new CliFailure("--branch-name only goes with --branch existing", EXIT.usage);
  }
  if (location === "new" && branch === "current") {
    throw new CliFailure(
      "a new worktree cannot use the branch a source checkout has checked out",
      EXIT.usage,
    );
  }
  const base = stringFlag(args, "base");
  const target = stringFlag(args, "target");
  return {
    sub,
    path,
    location,
    branch: branch === "existing" ? { kind: "existing", name: branchName!.trim() } : { kind: branch },
    ...(base === undefined || base === "" ? {} : { base }),
    ...(target === undefined || target === "" ? {} : { target }),
  };
};

const repositoryLine = (state: RepoStateDto): string => {
  const branch = state.branch.kind === "existing" ? `existing:${state.branch.name}` : state.branch.kind;
  return [state.name, state.location, branch, state.base ?? "-", state.target ?? "-"].join("\t");
};

export const changeCommand = async (
  client: CorviClient,
  changeId: string | undefined,
  args: ParsedArgs,
  json: boolean,
  io: Io,
): Promise<void> => {
  const [command, ...rest] = args.positionals.slice(1);
  switch (command) {
    case "list": {
      const changes = await client.changes.list();
      emit(io, json, {
        value: changes,
        human: (value) =>
          value.map((change) => `${change.id}\t${change.state ?? "-"}\t${change.title ?? ""}`).join("\n"),
      });
      return;
    }
    case "create": {
      const body = createTarget(args);
      const created = await client.changes.create(body);
      const dir = created.changeDir ?? "the change's directory";
      const id = created.change.id;
      const next = [
        `write ${dir}/PLAN.md — the change's plan document`,
        `corvi change repository add <path> --change ${id}`,
        `corvi change phase Implementation --change ${id}`,
      ];
      emit(io, json, {
        value: { ...created, next },
        human: (value) =>
          [`created ${value.change.id} (Ideation)`, "next:", ...value.next.map((line) => `  ${line}`)].join(
            "\n",
          ),
      });
      return;
    }
    case "show": {
      const id = requireChange(changeId);
      const change = await client.changes.read(id);
      emit(io, json, {
        value: change,
        human: (value) =>
          [
            `id:      ${value.id}`,
            `title:   ${value.title ?? ""}`,
            `state:   ${value.state ?? "-"}`,
            `branch:  ${value.branch}`,
            `created: ${value.createdAt}`,
          ].join("\n"),
      });
      return;
    }
    case "complete": {
      const id = requireChange(changeId);
      const completed = await client.changes.complete(
        id,
        boolFlag(args, "force") ? { force: true } : undefined,
      );
      emit(io, json, { value: completed, human: () => `completed ${id}` });
      return;
    }
    case "cancel": {
      const id = requireChange(changeId);
      const cancelled = await client.changes
        .cancel(id, boolFlag(args, "force") ? { force: true } : undefined)
        .catch((error: unknown) => {
          throw forceRefusal(error) ?? error;
        });
      emit(io, json, { value: cancelled, human: () => `cancelled ${id}` });
      return;
    }
    case "phase": {
      const id = requireChange(changeId);
      const phase = rest[0] as ChangePhase | undefined;
      if (phase === undefined || !PHASES.includes(phase)) {
        throw new CliFailure(`change phase needs one of: ${PHASES.join(", ")}`, EXIT.usage);
      }
      const updated = await client.changes.rename(id, { state: phase });
      emit(io, json, {
        value: updated,
        human: () => `${id} is now ${updated.state ?? phase}`,
      });
      return;
    }
    case "repository": {
      const id = requireChange(changeId);
      const target = repositoryTarget(args);
      if (target.sub === "list") {
        const states = await client.changes.repoStates(id);
        emit(io, json, { value: states, human: (value) => value.map(repositoryLine).join("\n") });
        return;
      }
      const states = await client.changes.repoStates(id);
      const specs: CheckoutSpecDto[] = states.map((state) => ({
        path: state.path,
        location: state.location,
        branch: state.branch,
        ...(state.base === undefined ? {} : { base: state.base }),
        ...(state.target === undefined ? {} : { target: state.target }),
      }));
      if (target.sub === "remove") {
        const index = states.findIndex((state) => state.name === target.name);
        if (index === -1) {
          throw new CliFailure(
            `no repository named ${target.name} — repository list shows the names`,
            EXIT.refused,
          );
        }
        specs.splice(index, 1);
      } else {
        const path = resolve(target.path);
        const spec: CheckoutSpecDto = {
          path,
          location: target.location,
          branch: target.branch,
          ...(target.base === undefined ? {} : { base: target.base }),
          ...(target.target === undefined ? {} : { target: target.target }),
        };
        const index = specs.findIndex((existing) => existing.path === path);
        if (index === -1) specs.push(spec);
        else specs[index] = spec;
      }
      const result = await client.changes
        .setRepositories(id, { checkouts: specs, force: boolFlag(args, "force") })
        .catch((error: unknown) => {
          throw forceRefusal(error) ?? error;
        });
      emit(io, json, {
        value: result,
        human: (value) => {
          const failures = value.provision.filter((entry) => !entry.ok);
          if (failures.length === 0) return `repositories updated for ${id}`;
          return failures
            .map((entry) => `${entry.integration}: ${entry.error ?? entry.detail ?? "failed"}`)
            .join("\n");
        },
      });
      return;
    }
    default:
      throw new CliFailure(
        command === undefined
          ? "change needs a command: list, create, show, complete, cancel, phase, repository"
          : `unknown change command: ${command}`,
        EXIT.usage,
      );
  }
};
