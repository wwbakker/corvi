/** Whose terminal windows something is about: the one reading of a logged event and of a notice, which
 * name a change, a project or a project's orchestrator in the same fields. */
import { projectOfWindowsKey, projectWindowsKey, type ProjectRef } from "@corvi/contracts/projects";

export type Whose =
  | { readonly role: "change"; readonly change: string }
  | ({ readonly role: "project" | "orchestrator" } & ProjectRef);

/** Undefined for what is about none of them, such as Corvi starting. */
export const whoseOf = (named: {
  readonly change?: string | undefined;
  readonly workspace?: string | undefined;
  readonly project?: string | undefined;
  readonly orchestrator?: boolean | undefined;
}): Whose | undefined => {
  const { change, workspace, project, orchestrator } = named;
  if (change !== undefined) return { role: "change", change };
  if (workspace === undefined || project === undefined) return undefined;
  return { role: orchestrator === true ? "orchestrator" : "project", workspace, project };
};

const ORCHESTRATOR_PREFIX = "orchestrator/";

/** The key the window lists have it under. They have no orchestrators: its key only tells it apart. */
export const windowsKey = (whose: Whose): string => {
  switch (whose.role) {
    case "change":
      return whose.change;
    case "project":
      return projectWindowsKey(whose.workspace, whose.project);
    case "orchestrator":
      return `${ORCHESTRATOR_PREFIX}${projectWindowsKey(whose.workspace, whose.project)}`;
    default:
      return whose satisfies never;
  }
};

/** Whose a key is (`windowsKey`): how a desktop notification says it when it is clicked. */
export const whoseOfKey = (key: string): Whose | undefined => {
  if (key === "") return undefined;
  const orchestrator = key.startsWith(ORCHESTRATOR_PREFIX);
  const project = projectOfWindowsKey(orchestrator ? key.slice(ORCHESTRATOR_PREFIX.length) : key);
  if (project !== undefined) return { role: orchestrator ? "orchestrator" : "project", ...project };
  return { role: "change", change: key };
};

/** Its name, as a person reads it beside what happened. */
export const nameOf = (whose: Whose): string => (whose.role === "change" ? whose.change : whose.project);
