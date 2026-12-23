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

import { renderTemplate } from "@corvi/scripts-and-prompts/render";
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
  findWorkflowFile,
  mergeWorkflowFiles,
  type WorkflowDiscovery,
} from "@corvi/change-workflow/discovery";
import {
  renderWorkflowOverview,
  renderWorkflowStep,
  type UnfinishedSetup,
} from "@corvi/change-workflow/guide";
import {
  parseChangeWorkflow,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  WORKFLOW_FILE,
  type ChangeWorkflow,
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
  stepFileExistsMessage,
  stepFileOfStep,
  templateOfWorkflow,
  withStepFile,
} from "@corvi/change-workflow/save-as";
import {
  configSourcesFor,
  discoveryInputs,
  workspaceConfigSources,
  type ConfigSources,
} from "../../capabilities/configFiles.ts";
import { agentWaits } from "./held-start.ts";
import { textRevision } from "../../capabilities/files.ts";
import { factsFor, readSidecar, writeSidecar } from "../../change/server/index.ts";
import { asOnHome } from "../../workers/server/homes.ts";
import { changeOwner, setupRuns } from "../../terminals/server/index.ts";
import { settingsOf, workspaceOf } from "../../workspace/server/index.ts";
import { placeIn, writableRoot, writeConfigFile } from "../../config-files/server/write.ts";
import { nameOf, parseReference } from "@corvi/markdown/scoped";
import { recordEvent } from "../../event-log/server/record.ts";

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
  Effect.flatMap(configSourcesFor(change), discoverWorkflowsIn);

/** The templates and steps some sources hold: every one that reads and is not empty. */
export const discoverWorkflowsIn = (sources: ConfigSources): Effect.Effect<WorkflowDiscovery> =>
  Effect.gen(function* () {
    const usable = <F extends { readonly readable: boolean; readonly text: string }>(
      files: readonly F[],
    ): F[] => files.filter((file) => file.readable && file.text !== "");
    const templates = usable(yield* discoveryInputs(sources, "workflow"));
    const steps = usable(yield* discoveryInputs(sources, "step"));
    return mergeWorkflowFiles({ templates, steps });
  });

/** The workflow templates a new change in this workspace can start from, for the wizard: the
 * repository scope is not there yet, since the checkouts are made with the change. */
export const templatesForWorkspace = (workspace: {
  readonly id: string;
  readonly name: string;
}): Effect.Effect<readonly { readonly key: string; readonly id: string; readonly label: string }[]> =>
  Effect.map(discoverWorkflowsIn(workspaceConfigSources(workspace)), (discovery) =>
    discovery.templates
      .filter((found) => found.enabled !== false)
      .map((found) => ({ key: found.key, id: found.id, label: found.definition.label })),
  );

/** What the toolbox and the attach menu offer. A step turned off (`enabled: false`) is left out;
 * it still shadows the less specific files of its id. */
export const libraryFor = (change: Change): Effect.Effect<WorkflowLibraryDto> =>
  Effect.map(discoverFor(change), (discovery) => ({
    templates: discovery.templates
      .filter((found) => found.enabled !== false)
      .map((found) => ({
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
    nameable: discovery.nameableTemplates,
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

const responseOf = (change: Change, read: Read): ChangeWorkflowResponseDto => ({
  workflow: read.workflow ?? null,
  text: read.text,
  revision: textRevision(read.text),
  ...(read.problems === undefined ? {} : { problems: read.problems }),
  ...(read.warnings === undefined ? {} : { warnings: read.warnings }),
  ...(agentWaits(change.id) ? { agentWaits: true } : {}),
});

/** The id of the shipped prompt that tells an agent to follow its change's workflow. */
export const WORKFLOW_PROMPT_ID = "workflow";

/** Whether the change has a workflow attached: a file that reads, whatever its status. */
export const hasWorkflow = (change: Change): Effect.Effect<boolean> =>
  Effect.map(readWorkflowFile(change), (read) => read.workflow !== undefined);

/** The change's workflow as the page and the CLI read it. */
export const workflowOf = (change: Change): Effect.Effect<ChangeWorkflowResponseDto> =>
  Effect.map(readWorkflowFile(change), (read) => responseOf(change, read));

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
    return responseOf(change, { text, workflow, ...warningsOf(workflow) });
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

/** Log a move: work began on a step, or the workflow stopped before one for the user. An edit of the
 * workflow is neither. */
const recordMove = (
  change: Change,
  before: ChangeWorkflow,
  after: ChangeWorkflow,
  arrived: boolean,
): void => {
  const halted =
    after.active &&
    after.status === "waiting" &&
    (before.status !== "waiting" || before.current !== after.current);
  if (!arrived && !halted) return;
  const step = stepOf(after, after.current)?.label ?? after.current;
  recordEvent({
    kind: halted ? "workflow.halted" : "workflow.step",
    change: change.id,
    title: halted ? `The workflow halted before "${step}"` : `The workflow is at "${step}"`,
  });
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
        const match = findWorkflowFile(discovery.allSteps, operation.template);
        if (match.kind === "ambiguous") {
          return yield* new BadRequestError({
            message: `"${operation.template}" names several workflow steps: ${match.entries.map((one) => one.key).join(", ")}`,
          });
        }
        if (match.kind === "none") {
          return yield* new BadRequestError({
            message: `no workflow step "${operation.template}": ${discovery.steps
              .filter((one) => one.step.enabled !== false)
              .map((one) => one.id)
              .join(", ")}`,
          });
        }
        const found = match.entry;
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
      const arrived = arrivedIn(workflow, next.success);
      recordMove(change, workflow, next.success, arrived);
      return { response, arrived };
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
      const match = findWorkflowFile(discovery.allTemplates, template);
      if (match.kind === "ambiguous") {
        return yield* new BadRequestError({
          message: `"${template}" names several workflow templates: ${match.entries.map((one) => one.key).join(", ")}`,
        });
      }
      const found = match.kind === "one" ? match.entry : undefined;
      // Turned off: not offered by bare name. A key or a path still attaches it — whoever wrote
      // one meant that file.
      if (
        found?.enabled === false &&
        match.kind === "one" &&
        !template.includes(":") &&
        !template.includes("/")
      ) {
        return yield* new BadRequestError({
          message: `workflow template "${found.definition.label}" is turned off`,
        });
      }
      if (found === undefined) {
        // A template that is there but was skipped (a step file it points to is missing) says why.
        // Named as a key, a path or a bare name: the file's name is the last part of its path.
        const skipped = discovery.skippedTemplates.find(
          (one) =>
            one.key === template || one.key.endsWith(`:${template}`) || one.key.endsWith(`/${template}`),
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
      return responseOf(change, { text: "", workflow: undefined });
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
          const next = withStepFile(workflow, stepId, file);
          if (next !== workflow) yield* store(change, next);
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
    const target = { request, changeWorkspace: workspaceOf(change).id };
    const root = yield* writableRoot(request, change);
    if (request.step === undefined) {
      // Saving again under the id it was saved with replaces it, as ever; a bare name that finds a
      // template at another path (`deploy` for `team/deploy`) replaces that one only when asked to.
      const found = yield* placeIn(root, "workflow", request.id);
      const written = parseReference(request.id).rest.replace(/^\/+|\/+$/g, "");
      const named = found.id === written;
      if (found.exists && !named && request.overwrite !== true) {
        return yield* new ConflictError({
          message: `"${request.id}" names the workflow template ${found.id}: save with overwrite to replace it, or name another`,
        });
      }
      const definition = templateOfWorkflow(workflow, yield* discoverFor(change), target);
      const place = yield* writeConfigFile(
        root,
        "workflow",
        request.id,
        serializeWorkflowDefinition(definition),
      );
      return { key: place.key, library: yield* libraryFor(change) };
    }
    const step = stepOf(workflow, request.step);
    if (step === undefined) {
      return yield* Effect.fail(new BadRequestError({ message: `no step "${request.step}"` }));
    }
    // A step file is what every template pointing to it reads: saving over one changes them
    // all, so it is done only when asked for.
    if (request.overwrite !== true && (yield* placeIn(root, "step", request.id)).exists) {
      return yield* new ConflictError({ message: stepFileExistsMessage(request.id) });
    }
    const place = yield* writeConfigFile(
      root,
      "step",
      request.id,
      serializeWorkflowStepFile(stepFileOfStep(step)),
    );
    // Remembered by the shortest reference that names it for this change: its name while that
    // names it alone, else its path.
    const name = nameOf(place.id);
    const named = findWorkflowFile((yield* discoverFor(change)).allSteps, name);
    yield* rememberStepFile(
      change,
      request.step,
      named.kind === "one" && named.entry.key === place.key ? name : place.id,
    );
    return { key: place.key, library: yield* libraryFor(change) };
  });

/** What an agent reads when the change has none. An agent can be told to follow the workflow
 * before the user has attached one (its prompt can be sent before a template is attached on
 * the Workflow tab), so the answer says what to do rather than leave it to guess. */
const NO_WORKFLOW_GUIDE =
  "This change has no workflow. If you were told to follow one, it may not be attached yet: " +
  "read it again in a moment. If there is still none, ask the user to attach one rather than pick a template yourself.";

/** The change's setup scripts that have not ended well. A host that cannot be asked says nothing:
 * the step is still the agent's to read. */
const unfinishedSetup = (change: Change): Effect.Effect<readonly UnfinishedSetup[]> =>
  setupRuns(changeOwner(change.id)).pipe(
    Effect.map((runs) =>
      runs.flatMap(({ state, ...run }) => (state._tag === "Done" ? [] : [{ ...run, state }])),
    ),
    Effect.orElseSucceed(() => []),
  );

/** What an agent reads: the whole workflow once, or the current step. Placeholders are filled
 * with the change's facts, as a prompt's text is. */
export const guideFor = (change: Change, part: "overview" | "step"): Effect.Effect<WorkflowGuideDto> =>
  Effect.gen(function* () {
    const read = yield* readWorkflowFile(change);
    if (read.problems !== undefined) {
      return {
        text: `This change's workflow.yaml does not read:\n- ${read.problems.join("\n- ")}`,
        workflow: null,
      };
    }
    if (read.workflow === undefined) return { text: NO_WORKFLOW_GUIDE, workflow: null };
    const fill = (text: string): string =>
      asOnHome(change.id, renderTemplate(text, factsFor(change), "text"));
    return {
      text:
        part === "overview"
          ? renderWorkflowOverview(read.workflow, fill)
          : renderWorkflowStep(read.workflow, fill, yield* unfinishedSetup(change)),
      workflow: read.workflow,
    };
  });
