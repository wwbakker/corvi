/** Whose terminal windows something is about: the one reading of a logged event and of a notice, which
 * name a change or a project in the same fields. */
import { projectOfWindowsKey, projectWindowsKey, type ProjectRef } from "@corvi/contracts/projects";

export type Whose =
  { readonly role: "change"; readonly change: string } | ({ readonly role: "project" } & ProjectRef);

/** Undefined for what is about none of them, such as Corvi starting. */
export const whoseOf = (named: {
  readonly change?: string | undefined;
  readonly workspace?: string | undefined;
  readonly project?: string | undefined;
}): Whose | undefined => {
  const { change, workspace, project } = named;
  if (change !== undefined) return { role: "change", change };
  if (workspace === undefined || project === undefined) return undefined;
  return { role: "project", workspace, project };
};

/** The key the window lists have it under. */
export const windowsKey = (whose: Whose): string => {
  switch (whose.role) {
    case "change":
      return whose.change;
    case "project":
      return projectWindowsKey(whose.workspace, whose.project);
    default:
      return whose satisfies never;
  }
};

/** Whose a key is (`windowsKey`): how a desktop notification says it when it is clicked. */
export const whoseOfKey = (key: string): Whose | undefined => {
  if (key === "") return undefined;
  const project = projectOfWindowsKey(key);
  return project === undefined ? { role: "change", change: key } : { role: "project", ...project };
};

/** Its name, as a person reads it beside what happened. */
export const nameOf = (whose: Whose): string => (whose.role === "change" ? whose.change : whose.project);
