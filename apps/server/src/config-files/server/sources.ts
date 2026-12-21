/** Every typed file a context's sources hold, read once, with each kind's own discovery over them:
 * what the index says of a file and what a reference can name both come from here, so the rules for
 * which files count (a file that does not parse, a repository's file named like a built-in harness profile) are
 * the discoveries' and nobody else's. */
import { HARNESSES } from "../../harnesses/registry.ts";
import { Clock, Effect } from "effect";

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
import {
  mergeContainerProfileFiles,
  type ContainerProfileDiscovery,
} from "@corvi/terminals/container-profiles";
import type { ConfigFileType } from "@corvi/contracts/config-files";
import { discoverSkills, type SkillDiscovery } from "@corvi/agents/skills";
import { keyOf, type ScopedDiscovery } from "@corvi/markdown/scoped";
import { buildPrincipleGraph, type PrincipleGraph } from "@corvi/principles/graph";
import {
  isoDate,
  mergePrincipleFiles,
  type PrincipleFileInput,
  type PrincipleNode,
} from "@corvi/principles/model";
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
  readonly containers: ContainerProfileDiscovery;
  readonly workflows: WorkflowDiscovery;
  /** The design principles and decisions, one namespace for both types. */
  readonly principles: ScopedDiscovery<PrincipleNode, PrincipleInput>;
  /** Their graph: each `from` resolved as its own file sees it, and what is wrong with the whole. */
  readonly principleGraph: PrincipleGraph<PrincipleInput>;
  /** Whether discovery read this file as its type (a shadowed one too): what a reference can name. */
  readonly counts: (file: TypedFile) => boolean;
};

/** A principle or decision as discovery takes it. */
export type PrincipleInput = DiscoveryInput & PrincipleFileInput;

export const readSources = (sources: ConfigSources): Effect.Effect<ReadSources> =>
  Effect.map(
    Effect.all([Effect.forEach(sources.roots, readRootWith), Clock.currentTimeMillis]),
    ([roots, now]) => {
      const files = roots.flatMap((root) => root.files);
      const skills = discoverSkills(roots.flatMap((root) => root.skills));
      const inputs = (type: ConfigFileType): DiscoveryInput[] =>
        files.filter((file) => file.type === type).map(discoveryInputOf);
      const scripts = mergeScriptFiles(inputs("script").filter((file) => file.readable));
      const prompts = mergePromptFiles(inputs("prompt").filter((file) => file.readable));
      const subagents = mergeSubagentProfileFiles(inputs("subagent"));
      const harnesses = mergeHarnessProfileFiles(inputs("harness"), HARNESSES.catalog);
      const containers = mergeContainerProfileFiles(
        files
          .filter((file) => file.type === "container")
          .map((file) => ({ ...discoveryInputOf(file), path: file.path })),
      );
      const principles = mergePrincipleFiles(
        files
          .filter((file) => file.readable && (file.type === "principle" || file.type === "decision"))
          .map((file): PrincipleInput => ({
            ...discoveryInputOf(file),
            kind: file.type === "principle" ? "principle" : "decision",
          })),
      );
      // Every node that parsed, the shadowed ones too: a prefixed `from` still reaches them.
      // Today, for whether a node's context was reviewed within the year.
      const principleGraph = buildPrincipleGraph(
        principles.parsed.map((entry) => ({ key: entry.key, file: entry.file, node: entry.value })),
        undefined,
        { today: isoDate(new Date(now)) },
      );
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
      for (const one of containers.parsed) add("container", one.key);
      // A template that parses can be named, though it is skipped: the naming block says why.
      for (const key of workflows.nameableTemplates) add("workflow", key);
      for (const one of workflows.allSteps) add("step", one.key);
      for (const one of principles.parsed) add(one.file.kind, one.key);

      return {
        files,
        skills,
        scripts,
        prompts,
        subagents,
        harnesses,
        containers,
        workflows,
        principles,
        principleGraph,
        counts: (file) => read.has(`${file.type} ${keyOf(file.source, file.origin, file.id)}`),
      };
    },
  );
