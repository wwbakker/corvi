/** The values of the variables a container profile names (`env:`), set beside the profile. They are
 * secrets in the config file: which are set is answered, a value never. */
import { Effect } from "effect";

import type { ContainerVariablesDto, SetContainerVariableDto } from "@corvi/contracts/config";
import { BadRequestError } from "@corvi/contracts/errors";

import { runtimeConfig } from "../../capabilities/runtime.ts";
import {
  readFileSync,
  reloadConfig,
  updateConfigFile,
  workspaces,
  workspacesFrom,
} from "../../workspace/server/index.ts";

type Variables = Readonly<Record<string, string>>;

const localWorkspace = (
  id: string,
): Effect.Effect<{ readonly settings?: { readonly containerVariables?: Variables } }, BadRequestError> => {
  const found = workspaces().find((one) => one.id === id && one.remote === undefined);
  return found === undefined
    ? Effect.fail(new BadRequestError({ message: `there is no workspace "${id}" on this server` }))
    : Effect.succeed(found);
};

/** Which variables a workspace has a value for: its own, and the ones every workspace gets. */
export const containerVariables = (
  workspace: string,
): Effect.Effect<ContainerVariablesDto, BadRequestError> =>
  Effect.map(localWorkspace(workspace), (found) => {
    const all = Object.keys(runtimeConfig().containerVariables);
    // With none configured there is one workspace, which is the global settings: they are its own.
    return workspacesFrom(readFileSync().workspaces).length === 0
      ? { own: all, shared: [] }
      : { own: Object.keys(found.settings?.containerVariables ?? {}), shared: all };
  });

const withValue = (variables: Variables | undefined, name: string, value: string | undefined): Variables => {
  const { [name]: _before, ...rest } = variables ?? {};
  return value === undefined ? rest : { ...rest, [name]: value };
};

/** Set one variable's value for a workspace, or with none given take the workspace's own away. */
export const setContainerVariable = ({
  workspace,
  name,
  value,
}: SetContainerVariableDto): Effect.Effect<ContainerVariablesDto, BadRequestError> =>
  Effect.gen(function* () {
    yield* localWorkspace(workspace);
    yield* updateConfigFile((file) => {
      const known = workspacesFrom(file.workspaces);
      if (known.length === 0)
        return { ...file, containerVariables: withValue(file.containerVariables, name, value) };
      const target = known.find((one) => one.id === workspace);
      return {
        ...file,
        workspaces: (file.workspaces ?? []).map((one) =>
          one === target
            ? {
                ...one,
                settings: {
                  ...one.settings,
                  containerVariables: withValue(one.settings?.containerVariables, name, value),
                },
              }
            : one,
        ),
      };
    });
    yield* reloadConfig;
    return yield* containerVariables(workspace);
  });
