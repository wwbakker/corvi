/** The Workflows page's file operations (its Templates and Steps tabs), over the shared file store:
 * the scopes, the write and delete, and the repository half. A file that does not parse — or a
 * template that parses but cannot be followed — is listed with its reasons, and a write of one is
 * refused with them. A template that can be followed is listed with its warnings (an agent step
 * with no instructions, a step nothing reaches), so they show before a change copies it. */
import { Effect, Result } from "effect";

import type { WorkflowSaveAsRequestDto } from "@corvi/contracts/change-workflow";
import { BadRequestError } from "@corvi/contracts/errors";
import type {
  ProfileFileDto,
  ProfileFilesResponseDto,
  ProfileRepositoryFilesResponseDto,
} from "@corvi/contracts/profile-files";
import type { Change } from "@corvi/changes/record";
import { checkTemplateText, makeTemplateResolver } from "@corvi/change-workflow/discovery";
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

const templateFiles: MarkdownFileStore = makeMarkdownFiles({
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

/** The file a template's reference names — a step file, or another template — as the template's own
 * scope sees it: its own scope's file (the same workspace or checkout), else the global one. A change
 * may see a more specific file when it attaches the template; this is what the template says on its
 * own, and the rule the Templates tab resolves by. */
const fileFor = (
  files: readonly ProfileFileDto[],
  template: ProfileFileDto,
  id: string,
): ProfileFileDto | undefined => {
  const same = files.filter((one) => one.id === id);
  return (
    same.find(
      (one) =>
        one.scope === template.scope &&
        one.workspace === template.workspace &&
        one.repository === template.repository,
    ) ?? same.find((one) => one.scope === "global")
  );
};

/** Each template that reads, with its warnings once its references are resolved. One whose
 * reference names no file gets none: that is the page's and discovery's to report. `others` are the
 * templates besides these that a block may point to. */
const withWarnings = (
  templates: readonly ProfileFileDto[],
  steps: readonly ProfileFileDto[],
  others: readonly ProfileFileDto[] = [],
): readonly ProfileFileDto[] => {
  const resolver = makeTemplateResolver<ProfileFileDto>({
    stepFor: (template, id) => {
      const found = fileFor(steps, template, id);
      if (found === undefined) return undefined;
      const parsed = parseWorkflowStepFile(found.text);
      return Result.isSuccess(parsed) ? parsed.success : undefined;
    },
    templateFor: (template, id) => fileFor([...templates, ...others], template, id),
  });
  return templates.map((template) => {
    if (template.problems !== undefined) return template;
    const checked = resolver.check(template);
    return "value" in checked && checked.warnings.length > 0
      ? { ...template, warnings: checked.warnings }
      : template;
  });
};

/** A page of the scopes' templates, warned against the scopes' step files. */
const warnedPage = <E>(
  page: Effect.Effect<ProfileFilesResponseDto, E>,
): Effect.Effect<ProfileFilesResponseDto, E> =>
  Effect.gen(function* () {
    const templates = yield* page;
    const steps = yield* workflowStepFiles.list();
    return { ...templates, files: withWarnings(templates.files, steps.files) };
  });

/** A change's checkouts' templates, warned against each checkout's own files and the global ones. */
const warnedRepositories = <E>(
  change: Change,
  page: Effect.Effect<ProfileRepositoryFilesResponseDto, E>,
): Effect.Effect<ProfileRepositoryFilesResponseDto, E> =>
  Effect.gen(function* () {
    const templates = yield* page;
    const global = (yield* workflowStepFiles.list()).files.filter((one) => one.scope === "global");
    const own = (yield* workflowStepFiles.listRepositories(change)).repositories;
    const others = (yield* templateFiles.list()).files.filter((one) => one.scope === "global");
    return {
      repositories: templates.repositories.map((block) => ({
        ...block,
        files: withWarnings(
          block.files,
          [...(own.find((one) => one.repository === block.repository)?.files ?? []), ...global],
          others,
        ),
      })),
    };
  });

/** The templates' store: every listing it answers carries each template's warnings. */
export const workflowTemplateFiles: MarkdownFileStore = {
  list: () => warnedPage(templateFiles.list()),
  write: (scope, workspace, id, text) => warnedPage(templateFiles.write(scope, workspace, id, text)),
  remove: (scope, workspace, id) => warnedPage(templateFiles.remove(scope, workspace, id)),
  listRepositories: (change) => warnedRepositories(change, templateFiles.listRepositories(change)),
  writeRepository: (change, repository, id, text) =>
    warnedRepositories(change, templateFiles.writeRepository(change, repository, id, text)),
  removeRepository: (change, repository, id) =>
    warnedRepositories(change, templateFiles.removeRepository(change, repository, id)),
};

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
