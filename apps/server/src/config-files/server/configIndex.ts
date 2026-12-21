/** A file API root as configuration: which configuration root it is (or holds), the sources its
 * files are read with, and what each typed file in it says — its label, whether it is on, and what
 * is wrong with it. The configuration view decorates its rows from this; the Files tab does the same
 * for a checkout's `.corvi/` and the principles and decisions in its `docs/`.
 */
import { Effect, Result } from "effect";

import {
  describeHarnessProfileError,
  resolveHarnessProfile,
  resolveHarnessProfileByKey,
} from "@corvi/agents/harness-profile-discovery";
import { harnessProfileFieldsOf } from "@corvi/agents/subagent-profile";
import { validateDefinition } from "@corvi/change-workflow/validate";
import type {
  ConfigFileType,
  ConfigIndex,
  ConfigIndexEntry,
  ConfigSkillEntry,
} from "@corvi/contracts/config-files";
import { BadRequestError, NotFoundError, type DecodeError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { keyOf, type ScopedSkipped } from "@corvi/markdown/scoped";
import {
  builtinRoots,
  configSourcesFor,
  isOfRoot,
  workspaceConfigRoot,
  workspaceConfigSources,
  type ConfigSourceRoot,
  type ConfigSources,
  type TypedFile,
} from "../../capabilities/configFiles.ts";
import type { Change } from "@corvi/changes/record";
import { Changes } from "../../integrations/api/capabilities.ts";
import { settingsOf, workspaceOf, workspaces } from "../../workspace/server/index.ts";
import { relativeInside } from "../../files/server/confine.ts";
import { referenceProblems, type Reach } from "./references.ts";
import { readSources, type ReadSources } from "./sources.ts";
import {
  currentAvailabilityInputs,
  unavailableReason,
  type AvailabilityInputs,
} from "../../harnesses/server/availability.ts";

/** One configuration root inside a file API root, and where it is in it: a workspace's whole
 * folder (`""`), a checkout's `.corvi/` or `docs/`. */
export type ConfigPart = {
  readonly root: ConfigSourceRoot;
  readonly prefix: string;
};

/** A file API root seen as configuration. */
export type ConfigRoot = {
  /** The configuration roots in it: one, or a checkout's two. */
  readonly parts: readonly ConfigPart[];
  /** What its files are read with: the sources a file of it sees. */
  readonly sources: ConfigSources;
  /** Whose references a move in it looks at. */
  readonly reach: Reach;
};

/** A configuration root that is the whole file API root. */
const wholeRoot = (root: ConfigSourceRoot): readonly ConfigPart[] => [{ root, prefix: "" }];

const bad = (message: string): BadRequestError => new BadRequestError({ message });

/** A file API path as the configuration root it is in and its own path there (`.corvi/skills/x` →
 * `skills/x` in a checkout's `.corvi/`), or undefined when it is in none. Slashes at either end are
 * ignored; a path with a `.` or `..` step is in none (`.corvi/../src` is the checkout's, whatever it
 * starts with). */
export const partOf = (
  config: ConfigRoot,
  path: string,
): { readonly part: ConfigPart; readonly inside: string } | undefined => {
  const clean = path.replace(/^\/+|\/+$/g, "");
  if (clean.split("/").some((step) => step === "." || step === "..")) return undefined;
  for (const part of config.parts) {
    if (part.prefix === "") return { part, inside: clean };
    if (clean === part.prefix.replace(/\/$/, "")) return { part, inside: "" };
    if (clean.startsWith(part.prefix)) return { part, inside: clean.slice(part.prefix.length) };
  }
  return undefined;
};

/** A folder a request names in a root's configuration where skills go: normalized as the file API
 * takes a path (no `..` out of the root, nothing absolute), and inside a configuration root that
 * holds skills (not a checkout's `docs/`). The file API path, and the root it is in. */
export const skillFolderOf = (
  config: ConfigRoot | undefined,
  path: string,
  refusal: string,
): Effect.Effect<
  { readonly config: ConfigRoot; readonly part: ConfigPart; readonly folder: string },
  BadRequestError
> =>
  Effect.gen(function* () {
    const folder = yield* relativeInside(path);
    const at = config === undefined ? undefined : partOf(config, folder);
    if (config === undefined || at === undefined || at.part.root.skills === false) {
      return yield* bad(refusal);
    }
    return { config, part: at.part, folder };
  });

/** The configuration a file API root is, or holds; none for a change's folder. The shipped files
 * are one root of their own, read-only: they see only each other. */
export const configRootOf = (
  ref: FileRootRef,
): Effect.Effect<ConfigRoot | undefined, BadRequestError | NotFoundError | DecodeError, Changes> =>
  Effect.gen(function* () {
    switch (ref._tag) {
      case "workspace": {
        const workspace = workspaces().find((one) => one.id === ref.workspace);
        if (workspace === undefined)
          return yield* new NotFoundError({ message: `no such workspace: ${ref.workspace}` });
        if (workspace.remote)
          return yield* bad(`${ref.workspace} is a remote workspace: its own server holds its files`);
        return {
          parts: wholeRoot(workspaceConfigRoot(workspace)),
          sources: workspaceConfigSources(workspace),
          reach: { kind: "workspace", workspace: workspace.id },
        };
      }
      case "checkout": {
        const change = yield* (yield* Changes).read(ref.change);
        if (!change) return yield* new NotFoundError({ message: `no such change: ${ref.change}` });
        const sources = yield* configSourcesFor(change);
        const name = ref.repo.slice(ref.repo.lastIndexOf("/") + 1);
        const parts = sources.roots
          .filter((one) => one.source === "repository" && one.origin === name)
          .map((root): ConfigPart => ({ root, prefix: root.prefix ?? "" }));
        if (parts.length === 0) return undefined;
        return { parts, sources, reach: { kind: "checkout", change, repository: name } };
      }
      case "builtin": {
        const roots = builtinRoots();
        const [first] = roots;
        if (first === undefined) return undefined;
        return {
          parts: wholeRoot(first),
          sources: { roots, bases: { workspaces: [], repositories: [] } },
          reach: { kind: "builtin" },
        };
      }
      case "change":
        return undefined;
    }
  });

/** What is known of a file is by its type and key: a file of another type can share an identity
 * (`review.step.md` beside `review.subagent.md`, a script and a prompt both named `setup`). */
type KnownKind = TypedFile["type"];
const knownKey = (kind: KnownKind, key: string): string => `${kind} ${key}`;

/** What one typed file says, by the kind's own discovery over the root's sources. */
type Known = {
  readonly label?: string;
  readonly enabled?: false;
  readonly problems: readonly string[];
  /** Those of `problems` that say one of the file's own references names no single file: the
   * reference check says the same with the candidates, so the index keeps that one. */
  readonly unresolved?: readonly string[];
  /** Worth a look, never a reason it is not usable: a workflow template's validator warnings. */
  readonly warnings?: readonly string[];
};

/** Where a root's profiles would run: the workspace it belongs to (a checkout's change's), and
 * Global's settings for the built-ins. */
const availabilityFor = (reach: Reach): AvailabilityInputs =>
  currentAvailabilityInputs(
    reach.kind === "workspace"
      ? workspaces().find((one) => one.id === reach.workspace)
      : reach.kind === "checkout"
        ? workspaceOf(reach.change)
        : undefined,
  );

/** The container variables a root's profiles get: its workspace's (a checkout's change's). The
 * built-ins run in every workspace, so none is theirs. */
const variablesFor = (reach: Reach): Readonly<Record<string, string>> | undefined => {
  const workspace =
    reach.kind === "workspace"
      ? workspaces().find((one) => one.id === reach.workspace)
      : reach.kind === "checkout"
        ? workspaceOf(reach.change)
        : undefined;
  return workspace === undefined ? undefined : settingsOf(workspace).containerVariables;
};

/** What is wrong with a profile's program here: a harness Corvi does not have, or one that cannot
 * run (turned off, not installed). */
const harnessProblems = (
  harness: string | undefined,
  key: string,
  availability: AvailabilityInputs,
): readonly string[] => {
  if (harness === undefined) return [];
  if (!availability.harnesses.catalog.support.has(harness))
    return [describeHarnessProfileError({ kind: "unknown-harness", harness, chain: [key] })];
  const reason = unavailableReason(harness, availability);
  return reason === undefined ? [] : [reason];
};

const knownOf = (
  read: ReadSources,
  files: readonly TypedFile[],
  availability: AvailabilityInputs,
  /** The container variables set where the root's profiles run; none for the built-ins. */
  variables: Readonly<Record<string, string>> | undefined,
): ReadonlyMap<string, Known> => {
  const known = new Map<string, Known>();
  // A file of another type can share an identity (`review.step.md` beside `review.subagent.md`):
  // what is known is per kind, and what two reports say of one file is both of it.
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
            ...(before.unresolved === undefined && value.unresolved === undefined
              ? {}
              : { unresolved: [...(before.unresolved ?? []), ...(value.unresolved ?? [])] }),
            ...(before.warnings === undefined && value.warnings === undefined
              ? {}
              : { warnings: [...(before.warnings ?? []), ...(value.warnings ?? [])] }),
          },
    );
  };
  const skippedFrom = (
    kind: KnownKind,
    skipped: readonly Pick<ScopedSkipped, "key" | "reasons" | "unresolved">[],
  ): void => {
    for (const one of skipped) {
      put(knownKey(kind, one.key), {
        problems: one.reasons,
        ...(one.unresolved === undefined ? {} : { unresolved: one.unresolved }),
      });
    }
  };

  for (const [type, discovery] of [
    ["script", read.scripts],
    ["prompt", read.prompts],
  ] as const) {
    for (const one of discovery.all) {
      put(knownKey(type, one.key), {
        label: one.value.label,
        ...(one.value.enabled ? {} : { enabled: false }),
        problems: [],
      });
    }
    skippedFrom(type, discovery.skipped);
  }

  // As a start resolves it: its base with the profile's fields over it, else its own `harness:`. A
  // base that names no single file is the reference check's to say, with the candidates.
  const subagentHarnessProblems = (one: (typeof read.subagents.all)[number]): readonly string[] => {
    const base = one.profile.basedOnHarnessProfile;
    if (base === undefined) return harnessProblems(one.profile.harness, one.key, availability);
    const resolved = resolveHarnessProfile(read.harnesses, base, harnessProfileFieldsOf(one.profile), one);
    if (Result.isSuccess(resolved)) return harnessProblems(resolved.success.harness, one.key, availability);
    // The file's own base naming nothing is a chain of one; one further down is said here.
    const { kind, chain } = resolved.failure;
    return (kind === "unknown-harness-profile" || kind === "ambiguous-harness-profile") && chain.length === 1
      ? []
      : [describeHarnessProfileError(resolved.failure)];
  };

  // What its harness chain, with the profile's own fields over it, does not act on: as a harness
  // profile's warnings.
  const subagentHarnessWarnings = (one: (typeof read.subagents.all)[number]): readonly string[] => {
    const base = one.profile.basedOnHarnessProfile;
    if (base === undefined) return [];
    const resolved = resolveHarnessProfile(read.harnesses, base, harnessProfileFieldsOf(one.profile), one);
    return Result.isSuccess(resolved) ? resolved.success.warnings.map((warning) => warning.message) : [];
  };

  const subagents = read.subagents;
  for (const one of subagents.all) {
    put(knownKey("subagent", one.key), {
      label: one.profile.label,
      ...(one.profile.enabled ? {} : { enabled: false }),
      // `harness:` is any word when parsed, and a base runs its own: one Corvi does not have, one
      // that cannot run here, or a `harness:` the base does not run, is said here rather than
      // first at a start.
      problems: subagentHarnessProblems(one),
      ...(subagentHarnessWarnings(one).length === 0 ? {} : { warnings: subagentHarnessWarnings(one) }),
    });
  }
  skippedFrom("subagent", subagents.skipped);

  const harnesses = read.harnesses;
  for (const one of harnesses.all) {
    const resolved = resolveHarnessProfileByKey(harnesses, one.key);
    const problem = Result.isFailure(resolved) ? describeHarnessProfileError(resolved.failure) : undefined;
    // The profile's own base naming nothing (a chain of two: the profile, then its base); a
    // base's own base is said on that base's row.
    const ownBase =
      Result.isFailure(resolved) &&
      (resolved.failure.kind === "unknown-harness-profile" ||
        resolved.failure.kind === "ambiguous-harness-profile") &&
      resolved.failure.chain.length === 2;
    put(knownKey("harness", one.key), {
      label: one.harnessProfile.label,
      ...(one.harnessProfile.enabled ? {} : { enabled: false }),
      problems:
        problem !== undefined
          ? [problem]
          : Result.isSuccess(resolved)
            ? harnessProblems(resolved.success.harness, one.key, availability)
            : [],
      ...(problem !== undefined && ownBase ? { unresolved: [problem] } : {}),
      // What the chain sets that its harness does not act on, as a launch says it: a field it
      // ignores, a skills mode it cannot keep.
      ...(Result.isSuccess(resolved) && resolved.success.warnings.length > 0
        ? { warnings: resolved.success.warnings.map((warning) => warning.message) }
        : {}),
    });
  }
  skippedFrom("harness", harnesses.skipped);

  // A variable a profile names that has no value where it runs: the container starts without it.
  for (const one of read.containers.parsed) {
    const missing =
      variables === undefined ? [] : one.value.env.filter((name) => !Object.hasOwn(variables, name));
    put(knownKey("container", one.key), {
      label: one.value.label,
      ...(one.value.enabled ? {} : { enabled: false }),
      problems: [],
      ...(missing.length === 0
        ? {}
        : {
            warnings: missing.map(
              (name) =>
                `env: ${name} has no value in Settings › Workers › Container variables, so it is not set`,
            ),
          }),
    });
  }
  skippedFrom("container", read.containers.skipped);

  const workflows = read.workflows;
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

  // A principle's or decision's own shape, and what the graph says of it: a reason left out, a
  // `from` that names nothing or several (with the candidates), a cycle.
  for (const kind of ["principle", "decision"] as const) {
    for (const one of read.principles.parsed.filter((entry) => entry.file.kind === kind)) {
      const warnings = read.principleGraph.warnings.get(one.key);
      put(knownKey(kind, one.key), {
        problems: read.principleGraph.problems.get(one.key) ?? [],
        ...(warnings === undefined ? {} : { warnings }),
      });
    }
  }
  // A file that does not parse, by its own type: a principle and a decision of one name share a key.
  for (const one of read.principles.skipped) put(knownKey(one.file.kind, one.key), { problems: one.reasons });

  for (const file of files) {
    if (!file.readable)
      put(knownKey(file.type, keyOf(file.source, file.origin, file.id)), {
        problems: ["cannot read this file"],
      });
  }
  return known;
};

/** Every typed file of a configuration root, with what it says and what is wrong with it. Paths are
 * the file API root's (`.corvi/…` and `docs/…` in a checkout). An entry of a type in `textOf`
 * carries its text: the index has read it, so a reader of them all asks once, not per file. */
export const configIndexOf = (
  config: ConfigRoot,
  textOf: readonly ConfigFileType[] = [],
): Effect.Effect<ConfigIndex> =>
  Effect.gen(function* () {
    // One read of every root the files see; this root's files are among them.
    const read = yield* readSources(config.sources);
    const placed = config.parts.flatMap((part) =>
      read.files.filter((file) => isOfRoot(file, part.root)).map((file) => ({ file, part })),
    );
    const known = knownOf(
      read,
      placed.map(({ file }) => file),
      availabilityFor(config.reach),
      variablesFor(config.reach),
    );
    const references = new Map(config.parts.map((part) => [part, referenceProblems(part.root, read)]));
    // A workspace's file hides the built-in of its type and identity.
    const shipped = new Map(
      read.files
        .filter((file) => file.source === "builtin")
        .map((file) => [`${file.type}\n${file.id}`, file]),
    );
    const shadowsOf = (file: (typeof read.files)[number]): ConfigIndexEntry["shadows"] => {
      // Only a file discovery reads hides anything: one that does not parse leaves the built-in read.
      if (file.source !== "workspace" || !read.counts(file)) return undefined;
      const twin = shipped.get(`${file.type}\n${file.id}`);
      return twin === undefined
        ? undefined
        : { key: keyOf(twin.source, twin.origin, twin.id), same: twin.text === file.text };
    };
    // Skills are checked against every root the files see: a checkout's hides the workspace's.
    const skills = config.parts
      .filter((part) => part.root.skills !== false)
      .flatMap((part) =>
        read.skills.checks
          .filter(
            (check) => check.folder.source === part.root.source && check.folder.origin === part.root.origin,
          )
          .map((check): ConfigSkillEntry => ({
            path: `${part.prefix}${check.folder.id}`,
            id: check.folder.id,
            name: check.name,
            key: check.key,
            ...(check.description === undefined ? {} : { description: check.description }),
            ...(check.problems.length === 0 ? {} : { problems: [...check.problems] }),
            ...(check.warnings.length === 0 ? {} : { warnings: [...check.warnings] }),
          })),
      );
    return {
      ...(skills.length === 0 ? {} : { skills }),
      files: placed.map(({ file, part }): ConfigIndexEntry => {
        const key = keyOf(file.source, file.origin, file.id);
        const shadows = shadowsOf(file);
        const said = known.get(knownKey(file.type, key));
        const checked = references.get(part);
        const referenceProblemsHere = checked?.problems.get(file.relative) ?? [];
        const unresolved = referenceProblemsHere.length === 0 ? [] : (said?.unresolved ?? []);
        const problems = [
          ...(said?.problems ?? []).filter((line) => !unresolved.includes(line)),
          ...referenceProblemsHere,
        ];
        const warnings = [...(said?.warnings ?? []), ...(checked?.warnings.get(file.relative) ?? [])];
        return {
          path: `${part.prefix}${file.relative}`,
          type: file.type,
          id: file.id,
          key,
          ...(said?.label === undefined ? {} : { label: said.label }),
          ...(said?.enabled === false ? { enabled: false as const } : {}),
          ...(problems.length === 0 ? {} : { problems }),
          ...(warnings.length === 0 ? {} : { warnings }),
          ...(shadows === undefined ? {} : { shadows }),
          ...(file.readable && textOf.includes(file.type) ? { text: file.text } : {}),
        };
      }),
    };
  });

/** Every typed file a change sees: the shipped ones, its workspace's and its checkouts' `.corvi/` and
 * `docs/`, each as its own root indexes it. What the CLI's file lists show; keys tell the roots
 * apart. */
export const changeConfigIndex = (change: Change): Effect.Effect<ConfigIndex> =>
  Effect.gen(function* () {
    const sources = yield* configSourcesFor(change);
    // The built-in roots are one source: indexed once, every shipped folder in it.
    const builtin = sources.roots.find((root) => root.source === "builtin");
    const roots = [
      ...(builtin === undefined ? [] : [builtin]),
      ...sources.roots.filter((root) => root.source !== "builtin"),
    ];
    const indexes = yield* Effect.forEach(roots, (root) =>
      configIndexOf({
        parts: wholeRoot(root),
        sources,
        reach: { kind: "workspace", workspace: workspaceOf(change).id },
      }),
    );
    const skills = indexes.flatMap((index) => index.skills ?? []);
    return { files: indexes.flatMap((index) => index.files), ...(skills.length === 0 ? {} : { skills }) };
  });
