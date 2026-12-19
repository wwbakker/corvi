/** Where the template a block was copied from is, as a change sees it: which of its sources has the
 * file, and its path there. */
import { pathForIdentity } from "@corvi/contracts/config-files";
import { describeReferenceProblem, parseReference, resolveReference } from "@corvi/markdown/scoped";

export type TemplatePlace =
  | { readonly source: "builtin" | "workspace"; readonly path: string }
  /** In a checkout's `.corvi/`: `path` is from the checkout's root. */
  | { readonly source: "repository"; readonly repository: string; readonly path: string };

/** The file a block's reference names among `keys` (every template a block can name), or why there is
 * none to open. A bare name means the most specific file, as it does when a template is attached. */
export const templatePlaceOf = (
  keys: readonly string[],
  reference: string,
): TemplatePlace | { readonly problem: string } => {
  const match = resolveReference(
    keys.flatMap((key) => {
      const { source, repository, rest } = parseReference(key);
      return source === undefined
        ? []
        : [{ key, file: { id: rest, source, ...(repository === undefined ? {} : { origin: repository }) } }];
    }),
    reference,
  );
  if (match.kind !== "one")
    return {
      problem: `${describeReferenceProblem("workflow template", reference, match)}${
        match.kind === "none" ? " to open: it is gone, or its file does not read" : ""
      }`,
    };
  const { id, source, origin } = match.entry.file;
  const path = pathForIdentity(id, "workflow");
  return source === "repository"
    ? { source, repository: origin ?? "", path: `.corvi/${path}` }
    : { source, path };
};
