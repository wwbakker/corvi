/** A file API root as configuration: which configuration root it is (or holds), the sources its
 * files are read with, and what each typed file in it says — its label, whether it is on, and what
 * is wrong with it. The configuration view decorates its rows from this; the Files tab does the same
 * for a checkout's `.corvi/`.
 */
import { Effect, Result } from "effect";

import { mergeActionFiles } from "@corvi/actions/discovery";
import {
  describeHarnessProfileError,
  mergeHarnessProfileFiles,
  resolveHarnessProfileByKey,
} from "@corvi/agents/harness-profile-discovery";
import { mergeSubagentProfileFiles } from "@corvi/agents/subagent-profile-discovery";
import { mergeWorkflowFiles } from "@corvi/change-workflow/discovery";
import { validateDefinition } from "@corvi/change-workflow/validate";
import {
  ACTION_FILE_KINDS,
  isActionFileType,
  type ConfigIndex,
  type ConfigIndexEntry,
} from "@corvi/contracts/config-files";
import { BadRequestError, NotFoundError, type DecodeError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { keyOf } from "@corvi/markdown/scoped";
import {
  configSourcesFor,
  discoveryInputOf,
  globalConfigRoot,
  readRoot,
  workspaceConfigRoot,
  workspaceConfigSources,
  type ConfigSourceRoot,
  type ConfigSources,
  type DiscoveryInput,
  type TypedFile,
} from "../../capabilities/configFiles.ts";
import type { Change } from "@corvi/changes/record";
import { Changes } from "../../integrations/api/capabilities.ts";
import { workspaces } from "../../workspace/server/index.ts";
import { referenceProblems, type Reach } from "./references.ts";

/** A file API root seen as configuration. */
export type ConfigRoot = {
  readonly root: ConfigSourceRoot;
  /** What its files are read with: the sources a file of it sees. */
  readonly sources: ConfigSources;
  /** Whose references a move in it looks at. */
  readonly reach: Reach;
  /** Where the configuration root is inside the file API root: `.corvi/` in a checkout. */
  readonly prefix: string;
};

const bad = (message: string): BadRequestError => new BadRequestError({ message });

/** The configuration a file API root is, or holds; none for a change's folder or the shipped files. */
export const configRootOf = (
  ref: FileRootRef,
): Effect.Effect<ConfigRoot | undefined, BadRequestError | NotFoundError | DecodeError, Changes> =>
  Effect.gen(function* () {
    switch (ref._tag) {
      case "global": {
        const sources = workspaceConfigSources({ id: "", name: "" }, [], { workspace: false });
        return { root: globalConfigRoot(), sources, reach: { kind: "global" }, prefix: "" };
      }
      case "workspace": {
        const workspace = workspaces().find((one) => one.id === ref.workspace);
        if (workspace === undefined)
          return yield* new NotFoundError({ message: `no such workspace: ${ref.workspace}` });
        if (workspace.remote)
          return yield* bad(`${ref.workspace} is a remote workspace: its own server holds its files`);
        return {
          root: workspaceConfigRoot(workspace),
          sources: workspaceConfigSources(workspace),
          reach: { kind: "workspace", workspace: workspace.id },
          prefix: "",
        };
      }
      case "checkout": {
        const change = yield* (yield* Changes).read(ref.change);
        if (!change) return yield* new NotFoundError({ message: `no such change: ${ref.change}` });
        const sources = yield* configSourcesFor(change);
        const name = ref.repo.slice(ref.repo.lastIndexOf("/") + 1);
        const root = sources.roots.find((one) => one.source === "repository" && one.origin === name);
        if (root === undefined) return undefined;
        return { root, sources, reach: { kind: "checkout", change, repository: name }, prefix: ".corvi/" };
      }
      case "change":
      case "builtin":
        return undefined;
    }
  });

/** What is known of a file is by its type and key: a file of another type can share an identity
 * (`review.step.md` beside `review.subagent.md`, a script and a prompt both named `setup`). */
type KnownKind = TypedFile["type"];
const knownKey = (kind: KnownKind, key: string): string => `${kind} ${key}`;

/** A discovery's own lines for a reference that names no single file
 * (`steps[0].step: no workflow step "plan"`, `unknown harness profile "x"`): the reference check
 * says the same of that file with the candidates, so the index keeps that one. */
const UNRESOLVED_LINES: readonly RegExp[] = [
  /^steps\[\d+\]\.(?:step|workflow): no workflow (?:step|template) "/,
  // A harness profile's own `basedOnHarnessProfile` (a chain of two): a base's base is its row's.
  /^unknown harness profile "[^"]*" \(chain: [^→]* → [^→]*\)$/,
  /^harness profile "[^"]*" names several files/,
];

/** What one typed file says, by the kind's own discovery over the root's sources. */
type Known = {
  readonly label?: string;
  readonly enabled?: false;
  readonly problems: readonly string[];
  /** Worth a look, never a reason it is not usable: a workflow template's validator warnings. */
  readonly warnings?: readonly string[];
};

const knownByKey = (
  sources: ConfigSources,
  files: readonly TypedFile[],
): Effect.Effect<ReadonlyMap<string, Known>> =>
  Effect.gen(function* () {
    const all = (yield* Effect.forEach(sources.roots, readRoot)).flat();
    const inputs = (type: TypedFile["type"]): DiscoveryInput[] =>
      all
        .filter((file) => file.type === type && (file.source !== "builtin" || type === "harness"))
        .map(discoveryInputOf);
    const known = new Map<string, Known>();
    // A file of another type can share an identity (`review.step.md` beside `review.subagent.md`),
    // and two action files can share one (a script and a prompt both named `setup`): what is known
    // is per kind, and what two reports say of one file is both of it.
    const put = (key: string, value: Known): void => {
      const before = known.get(key);
      known.set(
        key,
        before === undefined
          ? value
          : {
              ...before,
              ...value,
              problems: [...before.problems, ...value.problems],
              ...(before.warnings === undefined && value.warnings === undefined
                ? {}
                : { warnings: [...(before.warnings ?? []), ...(value.warnings ?? [])] }),
            },
      );
    };
    const skippedFrom = (
      kind: KnownKind,
      skipped: readonly { readonly key: string; readonly reasons: readonly string[] }[],
    ): void => {
      for (const one of skipped) put(knownKey(kind, one.key), { problems: one.reasons });
    };

    // Each action type on its own, so a file's label and problems are its own; then the twins,
    // as discovery tells them: the first of a script and a prompt with one name stands.
    const actionFiles = all.filter(
      (file) => isActionFileType(file.type) && file.source !== "builtin" && file.readable,
    );
    for (const type of ["script", "prompt"] as const) {
      const actions = mergeActionFiles(
        actionFiles
          .filter((file) => file.type === type)
          .map((file) => ({ ...discoveryInputOf(file), kind: ACTION_FILE_KINDS[type] })),
      );
      for (const one of actions.all) {
        put(knownKey(type, one.key), {
          label: one.action.label,
          ...(one.action.enabled ? {} : { enabled: false }),
          problems: [],
        });
      }
      skippedFrom(type, actions.skipped);
    }
    const firstOfName = new Set<string>();
    for (const file of actionFiles) {
      const key = keyOf(file.source, file.origin, file.id);
      if (!firstOfName.has(key)) firstOfName.add(key);
      else
        put(knownKey(file.type, key), {
          problems: [`a script and a prompt are both named ${file.id} here: rename one`],
        });
    }

    const subagents = mergeSubagentProfileFiles(inputs("subagent"));
    for (const one of subagents.all) {
      put(knownKey("subagent", one.key), {
        label: one.profile.label,
        ...(one.profile.enabled ? {} : { enabled: false }),
        problems: [],
      });
    }
    skippedFrom("subagent", subagents.skipped);

    const harnesses = mergeHarnessProfileFiles(inputs("harness"));
    for (const one of harnesses.all) {
      const resolved = resolveHarnessProfileByKey(harnesses, one.key);
      put(knownKey("harness", one.key), {
        label: one.harnessProfile.label,
        ...(one.harnessProfile.enabled ? {} : { enabled: false }),
        problems: Result.isFailure(resolved) ? [describeHarnessProfileError(resolved.failure)] : [],
      });
    }
    skippedFrom("harness", harnesses.skipped);

    const workflows = mergeWorkflowFiles({
      templates: inputs("workflow").filter((file) => file.readable),
      steps: inputs("step").filter((file) => file.readable),
    });
    for (const one of workflows.allTemplates) {
      put(knownKey("workflow", one.key), {
        label: one.definition.label,
        ...(one.enabled === false ? { enabled: false } : {}),
        problems: [],
        // Of the graph a change copies: references filled in, blocks written out.
        warnings: validateDefinition(one.definition).warnings,
      });
    }
    for (const one of workflows.allSteps) {
      put(knownKey("step", one.key), {
        label: one.step.label,
        ...(one.step.enabled === false ? { enabled: false } : {}),
        problems: [],
      });
    }
    skippedFrom("workflow", workflows.skippedTemplates);
    skippedFrom(
      "step",
      workflows.skipped.filter((one) => !workflows.skippedTemplates.includes(one)),
    );

    for (const file of files) {
      if (!file.readable)
        put(knownKey(file.type, keyOf(file.source, file.origin, file.id)), {
          problems: ["cannot read this file"],
        });
    }
    return known;
  });

/** Every typed file of a configuration root, with what it says and what is wrong with it. Paths are
 * the file API root's (`.corvi/…` in a checkout). */
export const configIndexOf = (config: ConfigRoot): Effect.Effect<ConfigIndex> =>
  Effect.gen(function* () {
    const files = yield* readRoot(config.root);
    const known = yield* knownByKey(config.sources, files);
    const references = yield* referenceProblems(config.root, config.sources);
    return {
      files: files.map((file): ConfigIndexEntry => {
        const key = keyOf(file.source, file.origin, file.id);
        const said = known.get(knownKey(file.type, key));
        const referenceProblemsHere = references.problems.get(file.relative) ?? [];
        const problems = [
          ...(said?.problems ?? []).filter(
            (line) =>
              referenceProblemsHere.length === 0 || !UNRESOLVED_LINES.some((pattern) => pattern.test(line)),
          ),
          ...referenceProblemsHere,
        ];
        const warnings = [...(said?.warnings ?? []), ...(references.warnings.get(file.relative) ?? [])];
        return {
          path: `${config.prefix}${file.relative}`,
          type: file.type,
          id: file.id,
          key,
          ...(said?.label === undefined ? {} : { label: said.label }),
          ...(said?.enabled === false ? { enabled: false as const } : {}),
          ...(problems.length === 0 ? {} : { problems }),
          ...(warnings.length === 0 ? {} : { warnings }),
        };
      }),
    };
  });

/** Every typed file a change sees, outside the shipped ones: Global's, its workspace's and its
 * checkouts' `.corvi/`, each as its own root indexes it. What the CLI's file lists show; keys tell
 * the roots apart. */
export const changeConfigIndex = (change: Change): Effect.Effect<ConfigIndex> =>
  Effect.gen(function* () {
    const sources = yield* configSourcesFor(change);
    const roots = sources.roots.filter((root) => root.source !== "builtin");
    const indexes = yield* Effect.forEach(roots, (root) =>
      configIndexOf({ root, sources, reach: { kind: "global" }, prefix: "" }),
    );
    return { files: indexes.flatMap((index) => index.files) };
  });
