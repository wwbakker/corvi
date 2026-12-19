/**
 * One change's workflow and the workflow files as the fake keeps them for a test: the change's
 * `workflow.yaml`, and the workflow templates and steps among the configuration files
 * (`configFiles.ts`), where the Configuration view reads and writes them. The rules are the
 * package's own (`@corvi/change-workflow`): the files are discovered as the server discovers them,
 * a move or an edit is the server's transition, a save-as writes what the server's would
 * (`@corvi/change-workflow/save-as`), and a whole-file write based on a revision the file has moved
 * on from is refused (409). So the page meets what the server would answer, without one.
 *
 * Every write to the workflow, and every save-as, says `changes` on the event stream, as the routes
 * announce them.
 *
 * Only what the pages use is modelled: the shipped files and the default workspace's (no checkouts),
 * and no finished-change record.
 */
import { Result } from "effect";
import type {
  ChangeWorkflowResponseDto,
  WorkflowWaitingAgentRequestDto,
  WorkflowLibraryDto,
  WorkflowOperationRequestDto,
  WorkflowSaveAsRequestDto,
  WorkflowSavedDto,
  WorkflowWriteRequestDto,
} from "@corvi/contracts/change-workflow";
import { CONFIG_FILE_EXTENSIONS, identityOf, typeOf } from "@corvi/contracts/config-files";
import {
  findWorkflowFile,
  mergeWorkflowFiles,
  type WorkflowDiscovery,
  type WorkflowFileInput,
} from "@corvi/change-workflow/discovery";
import {
  parseChangeWorkflow,
  serializeChangeWorkflow,
  serializeWorkflowDefinition,
  serializeWorkflowStepFile,
  type ChangeWorkflow,
} from "@corvi/change-workflow/model";
import {
  stepFileExistsMessage,
  stepFileOfStep,
  templateOfWorkflow,
  withStepFile,
} from "@corvi/change-workflow/save-as";
import {
  applyWorkflowOperation,
  replaceWorkflow,
  startWorkflow,
  stepOf,
} from "@corvi/change-workflow/transitions";
import { validateChangeWorkflow } from "@corvi/change-workflow/validate";
import { keyOf, nameOf } from "@corvi/markdown/scoped";
import { fakeConfigFiles, type FakeConfigFiles, type FakePlace } from "./configFiles.ts";
import type { FakeCorvi, FakeHandler } from "./server.ts";

/** A workflow file by where it is and its name there: the shipped files by name, the workspace's
 * by its path there. */
export type FakeFile = {
  readonly scope: "builtin" | "workspace";
  readonly id: string;
  readonly text: string;
};

/** The workflow templates or the workflow steps, by name. */
export type FakeWorkflowFiles = {
  readonly file: (scope: FakeFile["scope"], id: string) => FakeFile | undefined;
  readonly files: () => readonly FakeFile[];
  readonly write: (file: FakeFile) => void;
};

export type FakeWorkflow = {
  /** Answers the change's workflow routes and the configuration files; anything else is left to
   * the fake. */
  readonly handle: FakeHandler;
  /** The change's workflow as it stands now: what `workflow.yaml` holds. */
  readonly workflow: () => ChangeWorkflow | null;
  /** Say that the change's agent waits for setup, or no longer does. */
  readonly holdAgent: (waits: boolean) => void;
  /** What the page asked of a waiting agent, in order. */
  readonly agentAsks: readonly string[];
  readonly config: FakeConfigFiles;
  readonly templates: FakeWorkflowFiles;
  readonly steps: FakeWorkflowFiles;
};

const WORKSPACE = "default";

const placeOf = (scope: FakeFile["scope"]): FakePlace =>
  scope === "builtin" ? "builtin" : { workspace: WORKSPACE };

/** One kind's files among the configuration files. */
const kindFiles = (config: FakeConfigFiles, type: "workflow" | "step"): FakeWorkflowFiles => {
  const pathOf = (_scope: FakeFile["scope"], id: string): string => `${id}${CONFIG_FILE_EXTENSIONS[type]}`;
  const listed = (scope: FakeFile["scope"]): FakeFile[] =>
    config
      .paths(placeOf(scope))
      .filter((path) => typeOf(path) === type)
      .map((path) => {
        const id = identityOf(path) ?? path;
        return { scope, id, text: config.text(placeOf(scope), path) ?? "" };
      });
  return {
    file: (scope, id) => {
      const text = config.text(placeOf(scope), pathOf(scope, id));
      return text === undefined ? undefined : { scope, id, text };
    },
    files: () => [...listed("builtin"), ...listed("workspace")],
    write: (file) => config.write(placeOf(file.scope), pathOf(file.scope, file.id), file.text),
  };
};

const now = (): string => new Date().toISOString();

const conflict = (message: string): Response => Response.json({ error: message }, { status: 409 });
const badRequest = (message: string): Response => Response.json({ error: message }, { status: 400 });

/** Change `change`'s workflow, started from `template`, beside a fresh install's configuration
 * files and the workflow files in `written`. */
export const fakeWorkflow = (
  fake: () => FakeCorvi,
  change: string,
  template = "feature",
  written: readonly FakeFile[] = [],
): FakeWorkflow => {
  const config = fakeConfigFiles({ workspaces: { [WORKSPACE]: [] } });
  const templates = kindFiles(config, "workflow");
  const steps = kindFiles(config, "step");
  for (const file of written) templates.write(file);

  const inputsOf = (type: "workflow" | "step"): WorkflowFileInput[] =>
    (["builtin", "workspace"] as const).flatMap((scope) =>
      config
        .paths(placeOf(scope))
        .filter((path) => typeOf(path) === type)
        .map((path) => ({
          id: identityOf(path) ?? path,
          source: scope,
          ...(scope === "workspace" ? { origin: WORKSPACE, originLabel: "Default workspace" } : {}),
          text: config.text(placeOf(scope), path) ?? "",
        })),
    );
  const discover = (): WorkflowDiscovery =>
    mergeWorkflowFiles({ templates: inputsOf("workflow"), steps: inputsOf("step") });

  const library = (): WorkflowLibraryDto => {
    const discovery = discover();
    return {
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
      workspace: WORKSPACE,
    };
  };

  const startedMatch = findWorkflowFile(discover().templates, template);
  if (startedMatch.kind !== "one") throw new Error(`the fake has no workflow template "${template}"`);
  const started = startedMatch.entry;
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

  /** The key a save-as file has, where the server writes it: in the workspace, at its name. */
  const savedKeyOf = (request: WorkflowSaveAsRequestDto): string => keyOf("workspace", WORKSPACE, request.id);

  const saveAs = (
    current: ChangeWorkflow,
    request: WorkflowSaveAsRequestDto,
  ): WorkflowSavedDto | Response => {
    if (request.scope === "repository") return badRequest("the fake has no checkouts to save in");
    const scope = request.scope;
    // The server's own rules: which files the saved template points to, and what a step file says.
    const target = { request, changeWorkspace: WORKSPACE };
    if (request.step === undefined) {
      const definition = templateOfWorkflow(current, discover(), target);
      templates.write({ scope, id: request.id, text: serializeWorkflowDefinition(definition) });
      fake().push("changes");
      return { key: savedKeyOf(request), library: library() };
    }
    const step = stepOf(current, request.step);
    if (step === undefined) return badRequest(`no step "${request.step}"`);
    if (request.overwrite !== true && steps.file(scope, request.id) !== undefined)
      return conflict(stepFileExistsMessage(request.id));
    steps.write({ scope, id: request.id, text: serializeWorkflowStepFile(stepFileOfStep(step)) });
    // The step remembers the file it was saved as, by the shortest reference that names it.
    const key = savedKeyOf(request);
    const name = nameOf(request.id);
    const named = findWorkflowFile(discover().allSteps, name);
    const remembered =
      named.kind === "one" && named.entry.key === key ? name : key.slice(key.indexOf(":") + 1);
    text = serializeChangeWorkflow(withStepFile(current, request.step, remembered));
    // The route announces every save, as it does every workflow write.
    fake().push("changes");
    return { key, library: library() };
  };

  const base = `/api/changes/${change}/workflow`;
  let agentWaits = false;
  const agentAsks: string[] = [];
  return {
    config,
    templates,
    steps,
    workflow: () => read().workflow,
    holdAgent: (waits) => {
      agentWaits = waits;
      fake().push("changes");
    },
    agentAsks,
    handle: (request) => {
      const files = config.handle(request);
      if (files !== undefined) return files;
      if (request.path !== base && !request.path.startsWith(`${base}/`)) return undefined;
      const rest = request.path.slice(base.length);
      const { workflow, response } = read();
      const answer = (): ChangeWorkflowResponseDto => ({
        ...response,
        ...(agentWaits ? { agentWaits } : {}),
      });
      if (rest === "" && request.method === "GET") return answer();
      if (rest === "/agent" && request.method === "POST") {
        agentAsks.push((request.body as WorkflowWaitingAgentRequestDto).waiting);
        agentWaits = false;
        fake().push("changes");
        return answer();
      }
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
          const match = findWorkflowFile(discover().steps, operation.template);
          const found = match.kind === "one" ? match.entry : undefined;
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
