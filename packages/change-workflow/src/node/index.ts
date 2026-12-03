/** The file system half of discovery: the directories a change's workflow templates and workflow
 * steps live in, read fresh on every call so an edit needs no restart. OS access stays behind this
 * adapter entrypoint; the vocabulary and the precedence rules are pure.
 *
 * A directory that is missing or unreadable is simply nothing from it. */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";

import { InternalError } from "@corvi/contracts/errors";
import { mergeWorkflowFiles, type WorkflowDiscovery, type WorkflowFileInput } from "../discovery.ts";

/** The directory names under the config root, a workspace's directory and a checkout's `.corvi`. */
export const WORKFLOW_TEMPLATES_DIR = "workflow-templates";
export const WORKFLOW_STEPS_DIR = "workflow-steps";

/** The extension each kind's files carry. */
export const WORKFLOW_TEMPLATE_EXTENSION = ".yaml";
export const WORKFLOW_STEP_EXTENSION = ".md";

/** Where the shipped templates and steps live: the package's own `builtins/`, read-only files in
 * the same formats as user files. */
export const builtinWorkflowTemplatesDir = (): string =>
  fileURLToPath(new URL(`../../builtins/${WORKFLOW_TEMPLATES_DIR}/`, import.meta.url));
export const builtinWorkflowStepsDir = (): string =>
  fileURLToPath(new URL(`../../builtins/${WORKFLOW_STEPS_DIR}/`, import.meta.url));

/** The scope directories of one kind, for one change. */
export type WorkflowRoots = {
  readonly global: string;
  readonly workspaces: readonly { readonly id: string; readonly label: string; readonly dir: string }[];
  readonly repositories: readonly { readonly name: string; readonly dir: string }[];
};

const readScope = (
  dir: string,
  extension: string,
  source: WorkflowFileInput["source"],
  origin?: string,
  originLabel?: string,
): Effect.Effect<readonly WorkflowFileInput[]> =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise({
      try: () => readdir(dir),
      catch: () => new InternalError({ message: `cannot read ${dir}` }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));
    const files: WorkflowFileInput[] = [];
    for (const name of names.filter((one) => one.endsWith(extension)).sort()) {
      const text = yield* Effect.tryPromise({
        try: () => readFile(join(dir, name), "utf8"),
        catch: () => new InternalError({ message: `cannot read ${join(dir, name)}` }),
      }).pipe(Effect.orElseSucceed(() => ""));
      if (text === "") continue;
      files.push({
        id: name.slice(0, -extension.length),
        source,
        ...(origin === undefined ? {} : { origin }),
        ...(originLabel === undefined ? {} : { originLabel }),
        text,
      });
    }
    return files;
  });

const readKind = (
  builtin: string,
  roots: WorkflowRoots,
  extension: string,
): Effect.Effect<readonly WorkflowFileInput[]> =>
  Effect.gen(function* () {
    const files: WorkflowFileInput[] = [];
    files.push(...(yield* readScope(builtin, extension, "builtin")));
    files.push(...(yield* readScope(roots.global, extension, "global")));
    for (const workspace of roots.workspaces) {
      files.push(...(yield* readScope(workspace.dir, extension, "workspace", workspace.id, workspace.label)));
    }
    for (const repository of roots.repositories) {
      files.push(
        ...(yield* readScope(repository.dir, extension, "repository", repository.name, repository.name)),
      );
    }
    return files;
  });

/** Every workflow template and workflow step a change can use: built-ins, global, its
 * workspace, its checkouts. Read per call; parsed and merged by the pure rules. */
export const discoverWorkflowFiles = (roots: {
  readonly templates: WorkflowRoots;
  readonly steps: WorkflowRoots;
}): Effect.Effect<WorkflowDiscovery> =>
  Effect.gen(function* () {
    const templates = yield* readKind(
      builtinWorkflowTemplatesDir(),
      roots.templates,
      WORKFLOW_TEMPLATE_EXTENSION,
    );
    const steps = yield* readKind(builtinWorkflowStepsDir(), roots.steps, WORKFLOW_STEP_EXTENSION);
    return mergeWorkflowFiles({ templates, steps });
  });
