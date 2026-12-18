/** Every typed file a context's sources hold, read once, with each kind's own discovery over them:
 * what the index says of a file and what a reference can name both come from here, so the rules for
 * which files count (a file that does not parse, a user's file named like a built-in harness) are
 * the discoveries' and nobody else's. */
import { HARNESSES } from "../../harnesses/registry.ts";
import { Effect } from "effect";

import {
  mergePromptFiles,
  mergeScriptFiles,
  type PromptDiscovery,
  type ScriptDiscovery,
} from "@corvi/scripts-and-prompts/discovery";
import {
  mergeHarnessProfileFiles,
  type HarnessProfileDiscovery,
} from "@corvi/agents/harness-profile-discovery";
import {
  mergeSubagentProfileFiles,
  type SubagentProfileDiscovery,
} from "@corvi/agents/subagent-profile-discovery";
import { mergeWorkflowFiles, type WorkflowDiscovery } from "@corvi/change-workflow/discovery";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { discoverSkills, type SkillDiscovery } from "@corvi/agents/skills";
import { keyOf } from "@corvi/markdown/scoped";
import {
  discoveryInputOf,
  readRootWith,
  type ConfigSources,
  type DiscoveryInput,
  type TypedFile,
} from "../../capabilities/configFiles.ts";

export type ReadSources = {
  /** Every typed file of every root, in source order. */
  readonly files: readonly TypedFile[];
  /** Every skill of the roots, checked against each other. */
  readonly skills: SkillDiscovery;
  readonly scripts: ScriptDiscovery;
  readonly prompts: PromptDiscovery;
  readonly subagents: SubagentProfileDiscovery;
  readonly harnesses: HarnessProfileDiscovery;
  readonly workflows: WorkflowDiscovery;
  /** Whether discovery read this file as its type (a shadowed one too): what a reference can name. */
  readonly counts: (file: TypedFile) => boolean;
};

export const readSources = (sources: ConfigSources): Effect.Effect<ReadSources> =>
  Effect.map(Effect.forEach(sources.roots, readRootWith), (roots) => {
    const files = roots.flatMap((root) => root.files);
    const skills = discoverSkills(roots.flatMap((root) => root.skills));
    const inputs = (type: ConfigFileType): DiscoveryInput[] =>
      files.filter((file) => file.type === type).map(discoveryInputOf);
    const scripts = mergeScriptFiles(inputs("script").filter((file) => file.readable));
    const prompts = mergePromptFiles(inputs("prompt").filter((file) => file.readable));
    const subagents = mergeSubagentProfileFiles(inputs("subagent"));
    const harnesses = mergeHarnessProfileFiles(inputs("harness"), HARNESSES.catalog);
    const workflows = mergeWorkflowFiles({
      templates: inputs("workflow").filter((file) => file.readable),
      steps: inputs("step").filter((file) => file.readable),
    });

    const read = new Set<string>();
    const add = (type: ConfigFileType, key: string): void => {
      read.add(`${type} ${key}`);
    };
    for (const one of scripts.all) add("script", one.key);
    for (const one of prompts.all) add("prompt", one.key);
    for (const one of subagents.all) add("subagent", one.key);
    for (const one of harnesses.all) add("harness", one.key);
    // A template that parses can be named, though it is skipped: the naming block says why.
    for (const key of workflows.nameableTemplates) add("workflow", key);
    for (const one of workflows.allSteps) add("step", one.key);

    return {
      files,
      skills,
      scripts,
      prompts,
      subagents,
      harnesses,
      workflows,
      counts: (file) => read.has(`${file.type} ${keyOf(file.source, file.origin, file.id)}`),
    };
  });
