/** A change's own workflow on disk (`<change>/workflow.yaml`): reading it, moving and editing it,
 * attaching one from a template, and what an agent reads of it.
 *
 * Every write is a read-modify-write of one file, serialized in this process by one lock, so the
 * page, the CLI and MCP editing at once apply one after the other rather than overwrite each
 * other. A whole-file write names the revision it read and is refused when the file moved since —
 * an agent's `done` between the page's read and its save is not silently undone.
 *
 * An empty file is no workflow: detaching writes it empty (the change store has no sidecar
 * delete), and a change that never had one reads the same. */
import { Effect, Result, Schema, Semaphore } from "effect";

import { renderActionBody } from "@corvi/actions/render";
import {
  ChangeWorkflowSchema,
  WorkflowRefusalReason,
  type ChangeWorkflowResponseDto,
  type WorkflowActor,
  type WorkflowGuideDto,
  type WorkflowLibraryDto,
  type WorkflowOperationDto,
  type WorkflowPointerDto,
  type WorkflowSaveAsRequestDto,
  type WorkflowSavedDto,
} from "@corvi/contracts/change-workflow";
import { BadRequestError, ConflictError, InternalError } from "@corvi/contracts/errors";
import { isFinished, type Change } from "@corvi/changes/record";
import {
  findByKeyOrId,
  keyOf,
  matchesStepFile,
  type WorkflowDiscovery,
} from "@corvi/change-workflow/discovery";
import { collapseBlocks, type TemplateLookup } from "@corvi/change-workflow/blocks";
import { renderWorkflowOverview, renderWorkflowStep } from "@corvi/change-workflow/guide";
import {
  definitionOfWorkflow,
  parseChangeWorkflow,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  WORKFLOW_FILE,
  type ChangeWorkflow,
  type WorkflowStep,
  type WorkflowStepTemplate,
} from "@corvi/change-workflow/model";
import {
  applyWorkflowOperation,
  replaceWorkflow,
  startWorkflow,
  stepOf,
} from "@corvi/change-workflow/transitions";
import { validateChangeWorkflow } from "@corvi/change-workflow/validate";
import {
  discoverWorkflowFiles,
  WORKFLOW_STEPS_DIR,
  WORKFLOW_TEMPLATES_DIR,
} from "@corvi/change-workflow/node";
import { fileRootsFor, workspaceFileRoots } from "../../capabilities/fileRoots.ts";
import { textRevision } from "../../capabilities/files.ts";
import { factsFor, readSidecar, writeSidecar } from "../../change/server/index.ts";
import { settingsOf, workspaceOf } from "../../workspace/server/index.ts";
import { workflowStepFiles, workflowTemplateFiles, writeWorkflowFile } from "./files.ts";

/** An operation or a whole-file write the workflow's own rules refuse: the reason a surface can
 * act on, and the words. The route answers it as a 400 that carries both. */
export class WorkflowRefused extends Schema.TaggedError<WorkflowRefused>()("WorkflowRefused", {
  reason: WorkflowRefusalReason,
  message: Schema.String,
}) {}

/** One writer at a time, across every change: a workflow edit is a small file write. */
const lock = Semaphore.makeUnsafe(1);

const now = (): string => new Date().toISOString();

/** The workflow templates and workflow steps this change can use, its checkouts included. */
export const discoverFor = (change: Change): Effect.Effect<WorkflowDiscovery> =>
  Effect.gen(function* () {
    const templates = yield* fileRootsFor(change, WORKFLOW_TEMPLATES_DIR);
    const steps = yield* fileRootsFor(change, WORKFLOW_STEPS_DIR);
    return yield* discoverWorkflowFiles({ templates, steps });
  });

/** The workflow templates a new change in this workspace can start from, for the wizard: the
 * repository scope is not there yet, since the checkouts are made with the change. */
export const templatesForWorkspace = (workspace: {
  readonly id: string;
  readonly name: string;
}): Effect.Effect<readonly { readonly key: string; readonly id: string; readonly label: string }[]> =>
  Effect.map(
    discoverWorkflowFiles({
      templates: workspaceFileRoots(workspace, WORKFLOW_TEMPLATES_DIR),
      steps: workspaceFileRoots(workspace, WORKFLOW_STEPS_DIR),
    }),
    (discovery) =>
      discovery.templates.map((found) => ({ key: found.key, id: found.id, label: found.definition.label })),
  );

/** What the toolbox and the attach menu offer. A step turned off (`enabled: false`) is left out;
 * it still shadows the less specific files of its id. */
export const libraryFor = (change: Change): Effect.Effect<WorkflowLibraryDto> =>
  Effect.map(discoverFor(change), (discovery) => ({
    templates: discovery.templates.map((found) => ({
      key: found.key,
      id: found.id,
      label: found.definition.label,
      source: found.source,
      ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
    })),
    steps: discovery.steps
      .filter((found) => found.step.enabled !== false)
      .map((found) => ({
        key: found.key,
        id: found.id,
        label: found.step.label,
        kind: found.step.kind,
        halt: found.step.halt,
        ...(found.step.phase === undefined ? {} : { phase: found.step.phase }),
        ...(found.step.outcomes === undefined ? {} : { outcomes: found.step.outcomes }),
        instructions: found.step.instructions,
        source: found.source,
        ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
      })),
    workspace: workspaceOf(change).id,
  }));

type Read = {
  readonly text: string;
  readonly workflow: ChangeWorkflow | undefined;
  readonly problems?: readonly string[];
  readonly warnings?: readonly string[];
};

const readWorkflowFile = (change: Change): Effect.Effect<Read> =>
  Effect.map(readSidecar(change.id, WORKFLOW_FILE), (text) => {
    if (text.trim() === "") return { text, workflow: undefined };
    const parsed = parseChangeWorkflow(text);
    if (Result.isFailure(parsed)) return { text, workflow: undefined, problems: parsed.failure.reasons };
    const check = validateChangeWorkflow(parsed.success);
    if (check.errors.length > 0) return { text, workflow: undefined, problems: check.errors };
    return {
      text,
      workflow: parsed.success,
      ...(check.warnings.length > 0 ? { warnings: check.warnings } : {}),
    };
  });

const responseOf = (read: Read): ChangeWorkflowResponseDto => ({
  workflow: read.workflow ?? null,
  text: read.text,
  revision: textRevision(read.text),
  ...(read.problems === undefined ? {} : { problems: read.problems }),
  ...(read.warnings === undefined ? {} : { warnings: read.warnings }),
});

/** The id of the shipped action that tells an agent to follow its change's workflow. */
export const WORKFLOW_ACTION_ID = "workflow";

/** Whether the change has a workflow attached: a file that reads, whatever its status. */
export const hasWorkflow = (change: Change): Effect.Effect<boolean> =>
  Effect.map(readWorkflowFile(change), (read) => read.workflow !== undefined);

/** The change's workflow as the page and the CLI read it. */
export const workflowOf = (change: Change): Effect.Effect<ChangeWorkflowResponseDto> =>
  Effect.map(readWorkflowFile(change), responseOf);

/** Where the change's workflow stands, for the sidebar badge; none without one, or while it is
 * off — nobody is following it then. */
export const pointerOf = (change: Change): Effect.Effect<WorkflowPointerDto | undefined> =>
  Effect.map(readWorkflowFile(change), (read) => {
    const workflow = read.workflow;
    if (workflow === undefined || !workflow.active) return undefined;
    return {
      step: workflow.current,
      label: stepOf(workflow, workflow.current)?.label ?? workflow.current,
      status: workflow.status,
    };
  });

const writable = (change: Change): Effect.Effect<void, ConflictError> =>
  isFinished(change)
    ? Effect.fail(new ConflictError({ message: "this change is finished: its workflow is a record" }))
    : Effect.void;

const store = (
  change: Change,
  workflow: ChangeWorkflow,
): Effect.Effect<ChangeWorkflowResponseDto, BadRequestError | ConflictError | InternalError> =>
  Effect.gen(function* () {
    // The schema is the last check before disk: whatever the transitions built is the wire shape.
    yield* Effect.try({
      try: () => ChangeWorkflowSchema.make(workflow),
      // The transitions build only valid workflows: a failure here is Corvi's bug, not the caller's.
      catch: (error) => new InternalError({ message: String(error) }),
    });
    const text = serializeChangeWorkflow(workflow);
    yield* writeSidecar(change.id, WORKFLOW_FILE, text, { atomic: true }).pipe(
      // A change written by a newer Corvi: the file is not this server's to change.
      Effect.mapError((error) => new ConflictError({ message: error.message })),
    );
    return responseOf({ text, workflow, ...warningsOf(workflow) });
  });

const warningsOf = (workflow: ChangeWorkflow): { warnings?: readonly string[] } => {
  const warnings = validateChangeWorkflow(workflow).warnings;
  return warnings.length > 0 ? { warnings } : {};
};

const existing = (change: Change): Effect.Effect<ChangeWorkflow, BadRequestError> =>
  Effect.flatMap(readWorkflowFile(change), (read) => {
    if (read.problems !== undefined) {
      return Effect.fail(
        new BadRequestError({ message: `workflow.yaml does not read: ${read.problems.join("; ")}` }),
      );
    }
    if (read.workflow === undefined) {
      return Effect.fail(
        new BadRequestError({ message: "this change has no workflow: attach a template first" }),
      );
    }
    return Effect.succeed(read.workflow);
  });

/** Whether a move began work on a step: the pointer moved to it (a finished step's move, a jump)
 * or a halt before it was released, and it is running — a step halted before is not started yet.
 * Read from the history the move itself added, so an edit is never an arrival. */
const arrivedIn = (before: ChangeWorkflow, after: ChangeWorkflow): boolean => {
  if (after.history.length <= before.history.length || after.status !== "running" || !after.active)
    return false;
  const entry = after.history.at(-1);
  return (
    entry !== undefined &&
    (entry.event === "jump" ||
      entry.event === "proceed" ||
      (entry.event === "done" && entry.to !== undefined))
  );
};

/** Apply one operation to the file as it is now. `add` resolves its workflow step here, from the
 * change's own scopes, so the copy is whatever the file says at this moment. `arrived` says the
 * operation began work on the current step (see `arrivedIn`): what a step's phase follows. */
export const operateOn = (
  change: Change,
  operation: WorkflowOperationDto,
  by: WorkflowActor,
): Effect.Effect<
  { readonly response: ChangeWorkflowResponseDto; readonly arrived: boolean },
  WorkflowRefused | BadRequestError | ConflictError | InternalError
> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writable(change);
      const workflow = yield* existing(change);
      let stepTemplate: { id: string; step: WorkflowStepTemplate } | undefined;
      if (operation.op === "add") {
        const discovery = yield* discoverFor(change);
        const found = findByKeyOrId(discovery.steps, operation.template);
        if (found === undefined) {
          return yield* new BadRequestError({
            message: `no workflow step "${operation.template}": ${discovery.steps
              .filter((one) => one.step.enabled !== false)
              .map((one) => one.id)
              .join(", ")}`,
          });
        }
        if (found.step.enabled === false) {
          return yield* new BadRequestError({ message: `workflow step "${found.step.label}" is turned off` });
        }
        stepTemplate = { id: found.id, step: found.step };
      }
      const next = applyWorkflowOperation(workflow, operation, {
        by,
        at: now(),
        ...(stepTemplate === undefined ? {} : { stepTemplate }),
      });
      if (Result.isFailure(next)) return yield* new WorkflowRefused(next.failure);
      const response = yield* store(change, next.success);
      return { response, arrived: arrivedIn(workflow, next.success) };
    }),
  );

/** Replace the whole file — the page's editor, `workflow import`. A stale revision is refused. */
export const replaceWith = (
  change: Change,
  text: string,
  revision: string | undefined,
): Effect.Effect<
  ChangeWorkflowResponseDto,
  WorkflowRefused | BadRequestError | ConflictError | InternalError
> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writable(change);
      const read = yield* readWorkflowFile(change);
      if (revision !== undefined && revision !== textRevision(read.text)) {
        return yield* new ConflictError({
          message: "the workflow changed since it was read: reload it and edit again",
        });
      }
      const parsed = parseChangeWorkflow(text);
      if (Result.isFailure(parsed))
        return yield* new BadRequestError({ message: parsed.failure.reasons.join("; ") });
      const next = replaceWorkflow(read.workflow, parsed.success);
      if (Result.isFailure(next)) return yield* new WorkflowRefused(next.failure);
      return yield* store(change, next.success);
    }),
  );

/** Give a change a workflow copied from a template. A change that already has one keeps it: the
 * history is not something to throw away by accident — detach first. */
export const attachTemplate = (
  change: Change,
  template: string,
  by: WorkflowActor,
): Effect.Effect<ChangeWorkflowResponseDto, BadRequestError | ConflictError | InternalError> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writable(change);
      const read = yield* readWorkflowFile(change);
      if (read.text.trim() !== "") {
        return yield* new ConflictError({ message: "this change already has a workflow: detach it first" });
      }
      const discovery = yield* discoverFor(change);
      const found = findByKeyOrId(discovery.templates, template);
      if (found === undefined) {
        // A template that is there but was skipped (a step file it points to is missing) says why.
        const skipped = discovery.skippedTemplates.find(
          (one) => one.key === template || one.key.endsWith(`:${template}`),
        );
        if (skipped !== undefined) {
          return yield* new BadRequestError({
            message: `workflow template "${template}" cannot be used: ${skipped.reasons.join("; ")}`,
          });
        }
        const known = discovery.templates.map((one) => one.id).join(", ");
        return yield* new BadRequestError({
          message: `no workflow template "${template}"${known ? `: ${known}` : ""}`,
        });
      }
      return yield* store(change, startWorkflow(found.definition, { template: found.id, by, at: now() }));
    }),
  );

/** Take the workflow off a change; its history goes with it. */
export const detachWorkflow = (
  change: Change,
): Effect.Effect<ChangeWorkflowResponseDto, BadRequestError | ConflictError | InternalError> =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* writable(change);
      yield* writeSidecar(change.id, WORKFLOW_FILE, "", { atomic: true }).pipe(
        // A change written by a newer Corvi: the file is not this server's to change.
        Effect.mapError((error) => new ConflictError({ message: error.message })),
      );
      return responseOf({ text: "", workflow: undefined });
    }),
  );

/** The template a new change starts with: the one the wizard chose (`""` is none), else the
 * `defaultWorkflow` setting of the change's workspace. A template that cannot be found is not a
 * reason to refuse the change — it is created without one, and the reason is returned. */
export const attachOnCreate = (
  change: Change,
  chosen: string | undefined,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const template = (chosen ?? settingsOf(workspaceOf(change)).defaultWorkflow).trim();
    if (template === "") return undefined;
    const attached = yield* Effect.result(attachTemplate(change, template, "user"));
    return attached._tag === "Failure" ? attached.failure.message : undefined;
  });

/** The file of this id a template saved in the request's scope would read — a step file, or another
 * template — as far as this change's discovery kept it: a global template sees global files, a
 * workspace's that workspace's and global, a checkout's its own, its change's workspace's and global.
 * None is no reference. */
const visibleFile = <T extends { readonly key: string }>(
  files: readonly T[],
  change: Change,
  request: WorkflowSaveAsRequestDto,
  id: string,
): T | undefined => {
  const keys =
    request.scope === "global"
      ? [keyOf("global", undefined, id)]
      : request.scope === "workspace"
        ? // Another workspace's files are not this change's to compare with: no references there.
          (request.workspace ?? workspaceOf(change).id) !== workspaceOf(change).id
          ? []
          : [keyOf("workspace", workspaceOf(change).id, id), keyOf("global", undefined, id)]
        : [
            keyOf("repository", request.repository, id),
            keyOf("workspace", workspaceOf(change).id, id),
            keyOf("global", undefined, id),
          ];
  for (const key of keys) {
    const found = files.find((one) => one.key === key);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The templates a block of a template saved as `request.id` can point to: the ones its scope sees,
 * except that id itself and any template containing it — the saved one would contain itself. */
const blockSources =
  (discovery: WorkflowDiscovery, change: Change, request: WorkflowSaveAsRequestDto): TemplateLookup =>
  (id) => {
    const found = visibleFile(discovery.templates, change, request, id);
    if (found === undefined || id === request.id) return undefined;
    return found.definition.blocks?.some((block) => block.workflow === request.id) === true
      ? undefined
      : { definition: found.definition };
  };

/** Whether the scope a step is being saved to already has a step file of that id. */
const stepFileExists = (change: Change, request: WorkflowSaveAsRequestDto): Effect.Effect<boolean> =>
  request.scope === "repository"
    ? Effect.map(workflowStepFiles.listRepositories(change), (page) =>
        page.repositories.some(
          (block) =>
            block.repository === request.repository && block.files.some((one) => one.id === request.id),
        ),
      )
    : Effect.map(workflowStepFiles.list(), (page) =>
        page.files.some(
          (one) =>
            one.id === request.id &&
            one.scope === request.scope &&
            (request.scope === "global" || one.workspace === (request.workspace ?? workspaceOf(change).id)),
        ),
      );

/** A step just saved to the catalogue is that step file now: the workflow's step remembers it, so
 * saving the workflow as a template points to the file while the step still matches it. A
 * finished change's workflow is a record and keeps what it says. */
const rememberStepFile = (
  change: Change,
  stepId: string,
  file: string,
): Effect.Effect<void, BadRequestError | ConflictError | InternalError> =>
  isFinished(change)
    ? Effect.void
    : lock.withPermits(1)(
        Effect.gen(function* () {
          const workflow = yield* existing(change);
          if (stepOf(workflow, stepId)?.step === file) return;
          const steps = workflow.steps.map((one) => (one.id === stepId ? { ...one, step: file } : one));
          yield* store(change, { ...workflow, steps });
        }),
      );

/** Save a change's workflow as a template — or one of its steps as a workflow step — in the scope
 * asked for. The key names the file written, which a more specific scope may shadow in the
 * library. */
export const saveAsTemplate = (
  change: Change,
  request: WorkflowSaveAsRequestDto,
): Effect.Effect<WorkflowSavedDto, BadRequestError | ConflictError | InternalError> =>
  Effect.gen(function* () {
    const workflow = yield* existing(change);
    if (request.step === undefined) {
      // A step still saying what its step file says is saved as a reference to it; one edited
      // since, made in the workflow, or whose file the template's scope does not see (a checkout's
      // step in a global template) is saved as its own copy. A whole block goes the same way.
      const discovery = yield* discoverFor(change);
      const definition = collapseBlocks(
        definitionOfWorkflow(workflow),
        blockSources(discovery, change, request),
      );
      const steps = definition.steps.map((step): WorkflowStep => {
        if (step.step === undefined) return step;
        const file = visibleFile(discovery.steps, change, request, step.step)?.step;
        if (file !== undefined && matchesStepFile(definition, step, file)) return step;
        const { step: _from, ...copy } = step;
        return copy;
      });
      const text = serializeWorkflowDefinition({ ...definition, steps });
      yield* writeWorkflowFile(workflowTemplateFiles, change, request, text);
    } else {
      const step = stepOf(workflow, request.step);
      if (step === undefined) {
        return yield* Effect.fail(new BadRequestError({ message: `no step "${request.step}"` }));
      }
      // A step file is what every template pointing to it reads: saving over one changes them
      // all, so it is done only when asked for.
      if (request.overwrite !== true && (yield* stepFileExists(change, request))) {
        return yield* new ConflictError({
          message: `a workflow step "${request.id}" already exists there: every template that points to it would change — overwrite it, or pick another id`,
        });
      }
      const { label, kind, halt, phase, outcomes, instructions } = step;
      const text = serializeWorkflowStepFile({
        label,
        kind,
        halt,
        ...(phase === undefined ? {} : { phase }),
        ...(outcomes === undefined ? {} : { outcomes }),
        instructions,
      });
      yield* writeWorkflowFile(workflowStepFiles, change, request, text);
      yield* rememberStepFile(change, request.step, request.id);
    }
    const key =
      request.scope === "global"
        ? keyOf("global", undefined, request.id)
        : request.scope === "workspace"
          ? keyOf("workspace", request.workspace ?? workspaceOf(change).id, request.id)
          : keyOf("repository", request.repository, request.id);
    return { key, library: yield* libraryFor(change) };
  });

/** What an agent reads when the change has none. An agent can be told to follow the workflow
 * before the user has attached one (the Actions menu can run before a template is attached on
 * the Workflow tab), so the answer says what to do rather than leave it to guess. */
const NO_WORKFLOW_GUIDE =
  "This change has no workflow. If you were told to follow one, it may not be attached yet: " +
  "read it again in a moment. If there is still none, ask the user to attach one rather than pick a template yourself.";

/** What an agent reads: the whole workflow once, or the current step. Placeholders are filled
 * with the change's facts, as an action's text is. */
export const guideFor = (change: Change, part: "overview" | "step"): Effect.Effect<WorkflowGuideDto> =>
  Effect.map(readWorkflowFile(change), (read) => {
    if (read.problems !== undefined) {
      return {
        text: `This change's workflow.yaml does not read:\n- ${read.problems.join("\n- ")}`,
        workflow: null,
      };
    }
    if (read.workflow === undefined) return { text: NO_WORKFLOW_GUIDE, workflow: null };
    const fill = (text: string): string => renderActionBody(text, factsFor(change), "text");
    return {
      text:
        part === "overview"
          ? renderWorkflowOverview(read.workflow, fill)
          : renderWorkflowStep(read.workflow, fill),
      workflow: read.workflow,
    };
  });
