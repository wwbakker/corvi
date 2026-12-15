/** Every typed file a context's sources hold, read once, with each kind's own discovery over them:
 * what the index says of a file and what a reference can name both come from here, so the rules for
 * which files count (a file that does not parse, a user's file named like a built-in harness, the
 * second of a script and a prompt with one name) are the discoveries' and nobody else's. */
import { Effect } from "effect";

import {
  mergeActionFiles,
  type ActionFileInput,
  type Discovery as ActionDiscovery,
} from "@corvi/actions/discovery";
import {
  mergeHarnessProfileFiles,
  type HarnessProfileDiscovery,
} from "@corvi/agents/harness-profile-discovery";
import {
  mergeSubagentProfileFiles,
  type SubagentProfileDiscovery,
} from "@corvi/agents/subagent-profile-discovery";
import { mergeWorkflowFiles, type WorkflowDiscovery } from "@corvi/change-workflow/discovery";
import {
  ACTION_FILE_KINDS,
  isActionFileType,
  type ActionFileType,
  type ConfigFileType,
} from "@corvi/contracts/config-files";
import { keyOf } from "@corvi/markdown/scoped";
import {
  discoveryInputOf,
  readRoot,
  type ConfigSources,
  type DiscoveryInput,
  type TypedFile,
} from "../../capabilities/configFiles.ts";

export type ReadSources = {
  /** Every typed file of every root, in source order. */
  readonly files: readonly TypedFile[];
  /** Scripts and prompts together, as the menu reads them: the twin rule is theirs. */
  readonly actions: ActionDiscovery;
  /** Each action type on its own, so the second of two twins still has its own label. */
  readonly actionsOfType: Readonly<Record<ActionFileType, ActionDiscovery>>;
  readonly subagents: SubagentProfileDiscovery;
  readonly harnesses: HarnessProfileDiscovery;
  readonly workflows: WorkflowDiscovery;
  /** Whether discovery read this file as its type (a shadowed one too): what a reference can name. */
  readonly counts: (file: TypedFile) => boolean;
};

/** The file's type, from what discovery made of an action: a command is a script. */
const actionTypeOf = (kind: "command" | "prompt"): ActionFileType =>
  kind === "command" ? "script" : "prompt";

export const readSources = (sources: ConfigSources): Effect.Effect<ReadSources> =>
  Effect.map(Effect.forEach(sources.roots, readRoot), (roots) => {
    const files = roots.flat();
    // Discovery reads only the harness profiles where they ship: the rest are copied into Global.
    const inputs = (type: ConfigFileType): DiscoveryInput[] =>
      files
        .filter((file) => file.type === type && (file.source !== "builtin" || type === "harness"))
        .map(discoveryInputOf);
    const actionFiles = files.filter(
      (file) => isActionFileType(file.type) && file.source !== "builtin" && file.readable,
    );
    const actionInputs = (only?: ActionFileType): ActionFileInput[] =>
      actionFiles
        .filter((file) => only === undefined || file.type === only)
        .map((file) => ({
          ...discoveryInputOf(file),
          kind: ACTION_FILE_KINDS[file.type as ActionFileType],
        }));
    const actions = mergeActionFiles(actionInputs());
    const subagents = mergeSubagentProfileFiles(inputs("subagent"));
    const harnesses = mergeHarnessProfileFiles(inputs("harness"));
    const workflows = mergeWorkflowFiles({
      templates: inputs("workflow").filter((file) => file.readable),
      steps: inputs("step").filter((file) => file.readable),
    });

    const read = new Set<string>();
    const add = (type: ConfigFileType, key: string): void => {
      read.add(`${type} ${key}`);
    };
    for (const one of actions.all) add(actionTypeOf(one.action.kind), one.key);
    for (const one of subagents.all) add("subagent", one.key);
    for (const one of harnesses.all) add("harness", one.key);
    // A template that parses can be named, though it is skipped: the naming block says why.
    for (const key of workflows.nameableTemplates) add("workflow", key);
    for (const one of workflows.allSteps) add("step", one.key);

    return {
      files,
      actions,
      actionsOfType: {
        script: mergeActionFiles(actionInputs("script")),
        prompt: mergeActionFiles(actionInputs("prompt")),
      },
      subagents,
      harnesses,
      workflows,
      counts: (file) => read.has(`${file.type} ${keyOf(file.source, file.origin, file.id)}`),
    };
  });
