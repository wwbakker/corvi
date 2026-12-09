/**
 * One change's workflow and the Workflows page's files as the fake keeps them for a test: the
 * change's `workflow.yaml`, and the workflow templates and workflow steps in two file stores
 * (`files.ts`). The rules are the package's own (`@corvi/change-workflow`): the files are parsed
 * and discovered as the server discovers them, a move or an edit is the server's transition, and a
 * whole-file write based on a revision the file has moved on from is refused (409). So the page
 * meets what the server would answer, without one.
 *
 * Every write to the workflow, and every save-as, says `changes` on the event stream, as the routes
 * announce them.
 *
 * Only what the pages use is modelled: global and workspace files (no checkouts), and no
 * finished-change record.
 */
import { Result } from "effect";
import type {
  ChangeWorkflowResponseDto,
  WorkflowLibraryDto,
  WorkflowOperationRequestDto,
  WorkflowSaveAsRequestDto,
  WorkflowSavedDto,
  WorkflowWriteRequestDto,
} from "@corvi/contracts/change-workflow";
import { collapseBlocks } from "@corvi/change-workflow/blocks";
import {
  checkTemplateText,
  findByKeyOrId,
  keyOf,
  matchesStepFile,
  mergeWorkflowFiles,
  type WorkflowDiscovery,
  type WorkflowFileInput,
} from "@corvi/change-workflow/discovery";
import {
  definitionOfWorkflow,
  parseChangeWorkflow,
  parseWorkflowStepFile,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  type ChangeWorkflow,
  type WorkflowStep,
} from "@corvi/change-workflow/model";
import {
  applyWorkflowOperation,
  replaceWorkflow,
  startWorkflow,
  stepOf,
} from "@corvi/change-workflow/transitions";
import { validateChangeWorkflow } from "@corvi/change-workflow/validate";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import { fakeFileStore, shippedFiles, type FakeFile, type FakeFileStore, type ParsedFile } from "./files.ts";
import type { FakeCorvi, FakeHandler } from "./server.ts";

export type FakeWorkflow = {
  /** Answers the change's workflow routes and the two file pages; anything else is left to the
   * fake. */
  readonly handle: FakeHandler;
  /** The change's workflow as it stands now: what `workflow.yaml` holds. */
  readonly workflow: () => ChangeWorkflow | null;
  readonly templates: FakeFileStore;
  readonly steps: FakeFileStore;
};

const WORKSPACE = "default";
const TEMPLATES_PATH = "/api/workflow-templates/files";
const STEPS_PATH = "/api/workflow-steps/files";

/** A workflow step file as the Steps tab lists it. */
const parseStep = (text: string): ParsedFile => {
  const parsed = parseWorkflowStepFile(text);
  return Result.isSuccess(parsed)
    ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
    : { problems: parsed.failure.reasons };
};

/** A workflow template as the Templates tab lists it: parsed and followable, its references
 * unresolved — the file page does not know which step files a change will see. */
const parseTemplate = (text: string, id: string): ParsedFile => {
  const checked = checkTemplateText(text, id);
  return "value" in checked ? { label: checked.value.label } : { problems: checked.reasons };
};

/** A fresh install's files: the shipped ones, each copied to global once. */
const freshInstall = (shipped: readonly FakeFile[]): FakeFile[] => [
  ...shipped,
  ...shipped.map((file) => ({ ...file, scope: "global" as const })),
];

const inputOf = (file: FakeFile): WorkflowFileInput => ({
  id: file.id,
  source: file.scope,
  ...(file.scope === "workspace"
    ? { origin: file.workspace ?? WORKSPACE, originLabel: "Default workspace" }
    : {}),
  ...(file.scope === "repository" ? { origin: file.repository, originLabel: file.repository } : {}),
  text: file.text,
});

const now = (): string => new Date().toISOString();

const conflict = (message: string): Response => Response.json({ error: message }, { status: 409 });
const badRequest = (message: string): Response => Response.json({ error: message }, { status: 400 });

/** Change `change`'s workflow, started from `template`, beside a fresh install's workflow templates
 * and steps and the templates in `written`. */
export const fakeWorkflow = (
  fake: () => FakeCorvi,
  change: string,
  template = "feature",
  written: readonly FakeFile[] = [],
): FakeWorkflow => {
  const templates = fakeFileStore(
    TEMPLATES_PATH,
    "workflow-templates",
    [...freshInstall(shippedFiles(builtinWorkflowTemplatesDir(), ".yaml")), ...written],
    { parse: parseTemplate, extension: ".yaml" },
  );
  const steps = fakeFileStore(
    STEPS_PATH,
    "workflow-steps",
    freshInstall(shippedFiles(builtinWorkflowStepsDir())),
    { parse: parseStep },
  );

  const discover = (): WorkflowDiscovery =>
    mergeWorkflowFiles({
      // The shipped files were copied to global once; discovery never reads them where they ship.
      templates: templates
        .files()
        .filter((file) => file.scope !== "builtin")
        .map(inputOf),
      steps: steps
        .files()
        .filter((file) => file.scope !== "builtin")
        .map(inputOf),
    });

  const library = (): WorkflowLibraryDto => {
    const discovery = discover();
    return {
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
      workspace: WORKSPACE,
    };
  };

  const started = findByKeyOrId(discover().templates, template);
  if (started === undefined) throw new Error(`the fake has no workflow template "${template}"`);
  let text = serializeChangeWorkflow(
    startWorkflow(started.definition, { template: started.id, by: "user", at: now() }),
  );

  const read = (): { workflow: ChangeWorkflow | null; response: ChangeWorkflowResponseDto } => {
    const revision = Bun.hash(text).toString(16);
    // An empty file is no workflow: what a detach leaves, and a change that never had one.
    if (text.trim() === "") return { workflow: null, response: { workflow: null, text, revision } };
    const parsed = parseChangeWorkflow(text);
    if (Result.isFailure(parsed))
      return {
        workflow: null,
        response: { workflow: null, text, revision, problems: parsed.failure.reasons },
      };
    const { errors, warnings } = validateChangeWorkflow(parsed.success);
    if (errors.length > 0)
      return { workflow: null, response: { workflow: null, text, revision, problems: errors } };
    return {
      workflow: parsed.success,
      response: {
        workflow: parsed.success,
        text,
        revision,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
    };
  };

  const store = (next: ChangeWorkflow): ChangeWorkflowResponseDto => {
    text = serializeChangeWorkflow(next);
    fake().push("changes");
    return read().response;
  };

  /** Write a template or a step file in the save-as request's scope, through the store's own write:
   * a file that does not parse is refused as the page's own save would be. The refusal, if any. */
  const writeTo = (
    files: FakeFileStore,
    path: string,
    request: WorkflowSaveAsRequestDto,
    written: string,
  ): Response | undefined => {
    const answer = files.handle({
      method: "PUT",
      path,
      search: new URLSearchParams(),
      headers: new Headers(),
      body: {
        scope: request.scope,
        ...(request.scope === "workspace" ? { workspace: request.workspace ?? WORKSPACE } : {}),
        id: request.id,
        text: written,
      },
    });
    return answer instanceof Response ? answer : undefined;
  };

  const saveAs = (
    current: ChangeWorkflow,
    request: WorkflowSaveAsRequestDto,
  ): WorkflowSavedDto | Response => {
    if (request.scope === "repository") return badRequest("the fake has no checkouts to save in");
    const scopeKey =
      request.scope === "global"
        ? keyOf("global", undefined, request.id)
        : keyOf("workspace", request.workspace ?? WORKSPACE, request.id);
    if (request.step === undefined) {
      // A step still saying what its step file says is kept as a reference to it.
      const discovery = discover();
      const visible = <T extends { readonly key: string }>(files: readonly T[], id: string): T | undefined =>
        (request.scope === "global"
          ? [keyOf("global", undefined, id)]
          : [keyOf("workspace", request.workspace ?? WORKSPACE, id), keyOf("global", undefined, id)]
        )
          .map((key) => files.find((one) => one.key === key))
          .find((file) => file !== undefined);
      const definition = collapseBlocks(definitionOfWorkflow(current), (id) => {
        const found = id === request.id ? undefined : visible(discovery.templates, id);
        return found === undefined ? undefined : { definition: found.definition };
      });
      const kept = definition.steps.map((step): WorkflowStep => {
        if (step.step === undefined) return step;
        const file = visible(discovery.steps, step.step)?.step;
        if (file !== undefined && matchesStepFile(definition, step, file)) return step;
        const { step: _from, ...copy } = step;
        return copy;
      });
      const refused = writeTo(
        templates,
        TEMPLATES_PATH,
        request,
        serializeWorkflowDefinition({ ...definition, steps: kept }),
      );
      if (refused !== undefined) return refused;
    } else {
      const step = stepOf(current, request.step);
      if (step === undefined) return badRequest(`no step "${request.step}"`);
      const exists = steps
        .files()
        .some(
          (one) =>
            one.id === request.id &&
            one.scope === request.scope &&
            (request.scope === "global" || one.workspace === (request.workspace ?? WORKSPACE)),
        );
      if (request.overwrite !== true && exists)
        return conflict(
          `a workflow step "${request.id}" already exists there: every template that points to it would change — overwrite it, or pick another id`,
        );
      const { label, kind, halt, phase, outcomes, instructions } = step;
      const refused = writeTo(
        steps,
        STEPS_PATH,
        request,
        serializeWorkflowStepFile({
          label,
          kind,
          halt,
          ...(phase === undefined ? {} : { phase }),
          ...(outcomes === undefined ? {} : { outcomes }),
          instructions,
        }),
      );
      if (refused !== undefined) return refused;
      // The step remembers the file it was saved as.
      if (step.step !== request.id)
        text = serializeChangeWorkflow({
          ...current,
          steps: current.steps.map((one) => (one.id === request.step ? { ...one, step: request.id } : one)),
        });
    }
    // The route announces every save, as it does every workflow write.
    fake().push("changes");
    return { key: scopeKey, library: library() };
  };

  const base = `/api/changes/${change}/workflow`;
  return {
    templates,
    steps,
    workflow: () => read().workflow,
    handle: (request) => {
      const files = templates.handle(request) ?? steps.handle(request);
      if (files !== undefined) return files;
      // Exactly the workflow's routes: `…/workflow-template-files` is the files store's.
      if (request.path !== base && !request.path.startsWith(`${base}/`)) return undefined;
      const rest = request.path.slice(base.length);
      const { workflow, response } = read();
      if (rest === "" && request.method === "GET") return response;
      if (rest === "/library" && request.method === "GET") return library();
      if (rest === "" && request.method === "PUT") {
        const body = request.body as WorkflowWriteRequestDto;
        if (body.revision !== undefined && body.revision !== response.revision)
          return conflict("the workflow changed since it was read: reload it and edit again");
        const parsed = parseChangeWorkflow(body.text);
        if (Result.isFailure(parsed)) return badRequest(parsed.failure.reasons.join("; "));
        // A file that is empty or does not read is replaced whole: how a broken one is fixed.
        const next = replaceWorkflow(workflow ?? undefined, parsed.success);
        return Result.isFailure(next) ? badRequest(next.failure.message) : store(next.success);
      }
      const moves = (rest === "/operations" || rest === "/save-as") && request.method === "POST";
      if (!moves) return undefined;
      // A move or a save needs a workflow that reads, and says which it is missing.
      if (workflow === null)
        return badRequest(
          response.problems === undefined
            ? "this change has no workflow: attach a template first"
            : `workflow.yaml does not read: ${response.problems.join("; ")}`,
        );
      if (rest === "/operations") {
        const { operation, by } = request.body as WorkflowOperationRequestDto;
        let stepTemplate;
        if (operation.op === "add") {
          const found = findByKeyOrId(discover().steps, operation.template);
          if (found === undefined) return badRequest(`no workflow step "${operation.template}"`);
          if (found.step.enabled === false)
            return badRequest(`workflow step "${found.step.label}" is turned off`);
          stepTemplate = { id: found.id, step: found.step };
        }
        const next = applyWorkflowOperation(workflow, operation, {
          by,
          at: now(),
          ...(stepTemplate === undefined ? {} : { stepTemplate }),
        });
        return Result.isFailure(next) ? badRequest(next.failure.message) : store(next.success);
      }
      return saveAs(workflow, request.body as WorkflowSaveAsRequestDto);
    },
  };
};
