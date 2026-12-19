/** Where the template a block was copied from is, as a change sees it: which of its sources has the
 * file, and its path there. */
import type { WorkflowTemplateSummaryDto } from "@corvi/contracts/change-workflow";
import { pathForIdentity } from "@corvi/contracts/config-files";
import { describeReferenceProblem, parseReference, resolveReference } from "@corvi/markdown/scoped";

export type TemplatePlace =
  | { readonly source: "builtin" | "workspace"; readonly path: string }
  /** In a checkout's `.corvi/`: `path` is from the checkout's root. */
  | { readonly source: "repository"; readonly repository: string; readonly path: string };

/** The file a block's reference names among the templates the change can use, or why there is none to
 * open. The list leaves out a template that is turned off or hidden by a more specific one. */
export const templatePlaceOf = (
  templates: readonly WorkflowTemplateSummaryDto[],
  reference: string,
): TemplatePlace | { readonly problem: string } => {
  const match = resolveReference(
    templates.map(({ key, id, source }) => {
      const { repository } = parseReference(key);
      return { key, file: { id, source, ...(repository === undefined ? {} : { origin: repository }) } };
    }),
    reference,
  );
  if (match.kind !== "one")
    return {
      problem: `${describeReferenceProblem("workflow template", reference, match)}${
        match.kind === "none" ? " this change can use: it is gone, turned off or hidden by another" : ""
      }`,
    };
  const { id, source, origin } = match.entry.file;
  const path = pathForIdentity(id, "workflow");
  return source === "repository"
    ? { source, repository: origin ?? "", path: `.corvi/${path}` }
    : { source, path };
};
