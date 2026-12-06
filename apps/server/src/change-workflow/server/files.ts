/** The Workflows page's file operations (its Templates and Steps tabs), over the shared file store:
 * the scopes, the write and delete, and the repository half. A file that does not parse — or a
 * template that parses but cannot be followed — is listed with its reasons, and a write of one is
 * refused with them. */
import { Effect, Result } from "effect";

import type { WorkflowSaveAsRequestDto } from "@corvi/contracts/change-workflow";
import { BadRequestError } from "@corvi/contracts/errors";
import type { Change } from "@corvi/changes/record";
import { checkTemplateText } from "@corvi/change-workflow/discovery";
import { parseWorkflowStepFile } from "@corvi/change-workflow/model";
import {
  builtinWorkflowStepsDir,
  builtinWorkflowTemplatesDir,
  WORKFLOW_STEP_EXTENSION,
  WORKFLOW_STEPS_DIR,
  WORKFLOW_TEMPLATE_EXTENSION,
  WORKFLOW_TEMPLATES_DIR,
} from "@corvi/change-workflow/node";
import { fileRootsFor } from "../../capabilities/fileRoots.ts";
import { makeMarkdownFiles, type MarkdownFileStore } from "../../capabilities/markdownFiles.ts";
import { workspaceOf } from "../../workspace/server/index.ts";

export const workflowTemplateFiles: MarkdownFileStore = makeMarkdownFiles({
  dirName: WORKFLOW_TEMPLATES_DIR,
  extension: WORKFLOW_TEMPLATE_EXTENSION,
  builtinDir: builtinWorkflowTemplatesDir,
  parse: (text, id) => {
    const checked = checkTemplateText(text, id);
    return "value" in checked ? { label: checked.value.label } : { problems: checked.reasons };
  },
  unreadable: "problem",
  empty: "list",
  repositoryRoots: (change) =>
    Effect.map(fileRootsFor(change, WORKFLOW_TEMPLATES_DIR), (roots) => roots.repositories),
});

export const workflowStepFiles: MarkdownFileStore = makeMarkdownFiles({
  dirName: WORKFLOW_STEPS_DIR,
  extension: WORKFLOW_STEP_EXTENSION,
  builtinDir: builtinWorkflowStepsDir,
  parse: (text) => {
    const parsed = parseWorkflowStepFile(text);
    return Result.isSuccess(parsed)
      ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
      : { problems: parsed.failure.reasons };
  },
  unreadable: "problem",
  empty: "list",
  repositoryRoots: (change) =>
    Effect.map(fileRootsFor(change, WORKFLOW_STEPS_DIR), (roots) => roots.repositories),
});

/** Write a workflow template or a workflow step in the scope asked for: global, the change's own
 * workspace (or the one named), or one of its checkouts. */
export const writeWorkflowFile = (
  files: MarkdownFileStore,
  change: Change,
  request: WorkflowSaveAsRequestDto,
  text: string,
): Effect.Effect<void, BadRequestError> => {
  switch (request.scope) {
    case "global":
      return Effect.asVoid(files.write("global", undefined, request.id, text));
    case "workspace":
      return Effect.asVoid(
        files.write("workspace", request.workspace ?? workspaceOf(change).id, request.id, text),
      );
    case "repository":
      return request.repository === undefined
        ? Effect.fail(new BadRequestError({ message: "name the repository to save it in" }))
        : Effect.asVoid(files.writeRepository(change, request.repository, request.id, text));
  }
};
