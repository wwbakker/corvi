/** The values of the variables container profiles name (`containerVariables`) are where a
 * workspace puts what its containers need to log in somewhere (an API key), so they are secrets in
 * the config file, and the settings page is one of the read surfaces for that file: this is where
 * each value is replaced by the mask, and where a save that hands the mask back keeps what is
 * stored.
 *
 * Every value is masked, not only ones that look like a credential: which variable holds one is
 * not something Corvi can know. The names stay readable, so the page can show what is set.
 * The rules are the remote tokens' (`./remoteSecrets.ts`): a mask keeps what is stored, a mask with
 * nothing behind it is dropped rather than becoming the value, and anything else is the page's own.
 */
import { MASK } from "./secrets.ts";

type Variables = Readonly<Record<string, string>>;

/** Anything that may hold container variables: a scope's settings, at the global level or inside
 * a workspace. */
type WithVariables = {
  readonly containerVariables?: Variables | undefined;
  readonly workspaces?:
    | readonly ({ readonly id: string; readonly settings?: WithScopeVariables | undefined } | undefined)[]
    | undefined;
};
type WithScopeVariables = { readonly containerVariables?: Variables | undefined };

/** A file of an earlier version may still hold `containers`, the profiles the settings once kept,
 * with their variables' values in it. Nothing reads it any more, and the page never sees it: a
 * save from the page leaves it out of the file. */
const withoutOldProfiles = <S extends object>(scope: S): S => {
  if (!Object.hasOwn(scope, "containers")) return scope;
  const { containers: _old, ...rest } = scope as S & { readonly containers?: unknown };
  return rest as S;
};

const redactScope = <S extends WithScopeVariables>(given: S): S => {
  const scope = withoutOldProfiles(given);
  return scope.containerVariables === undefined
    ? scope
    : {
        ...scope,
        containerVariables: Object.fromEntries(
          Object.keys(scope.containerVariables).map((key) => [key, MASK]),
        ),
      };
};

const keepScope = <S extends WithScopeVariables>(next: S, stored: WithScopeVariables | undefined): S => {
  if (next.containerVariables === undefined) return next;
  const before = stored?.containerVariables ?? {};
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(next.containerVariables)) {
    // The mask is the page saying "as it was": the stored value, or nothing when there is none.
    const meant = value === MASK ? before[key] : value;
    if (meant !== undefined) kept[key] = meant;
  }
  return { ...next, containerVariables: kept };
};

/** The config as the page may see it: every container variable masked, at both scopes. */
export const redactContainerSecrets = <T extends WithVariables>(value: T): T => ({
  ...redactScope(value),
  ...(value.workspaces === undefined
    ? {}
    : {
        workspaces: value.workspaces.map((workspace) =>
          workspace?.settings === undefined
            ? workspace
            : { ...workspace, settings: redactScope(workspace.settings) },
        ),
      }),
});

/** The config as it must be written: wherever the page handed a mask back, what the file holds
 * for that variable, in the same scope. A value never crosses to another workspace. */
export const keepStoredContainerSecrets = <T extends WithVariables>(next: T, stored: WithVariables): T => ({
  ...keepScope(next, stored),
  ...(next.workspaces === undefined
    ? {}
    : {
        workspaces: next.workspaces.map((workspace) =>
          workspace?.settings === undefined
            ? workspace
            : {
                ...workspace,
                settings: keepScope(
                  workspace.settings,
                  stored.workspaces?.find((candidate) => candidate?.id === workspace.id)?.settings,
                ),
              },
        ),
      }),
});
