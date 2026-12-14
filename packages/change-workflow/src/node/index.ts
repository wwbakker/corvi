/** The file system half of workflow files: where the shipped templates and steps are. Discovery
 * reads the files on the server (by their `.workflow.yaml` and `.step.md` extensions, anywhere in a
 * root) and merges them with the pure rules (`../discovery`). */
import { fileURLToPath } from "node:url";

/** The folders under the config directory the shipped files are copied into, and the Built-in
 * root shows them in. A folder name means nothing to discovery. */
export const WORKFLOW_TEMPLATES_DIR = "workflow-templates";
export const WORKFLOW_STEPS_DIR = "workflow-steps";

/** Where the shipped templates and steps live: the package's own `builtins/`, read-only files in
 * the same formats as user files. */
export const builtinWorkflowTemplatesDir = (): string =>
  fileURLToPath(new URL(`../../builtins/${WORKFLOW_TEMPLATES_DIR}/`, import.meta.url));
export const builtinWorkflowStepsDir = (): string =>
  fileURLToPath(new URL(`../../builtins/${WORKFLOW_STEPS_DIR}/`, import.meta.url));
