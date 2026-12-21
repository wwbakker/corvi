/** Which harness profiles a change can use, and what one resolves to — pure, over files already
 * read.
 *
 * Discovery is the same rule as scripts, prompts and subagent profiles (repository > workspace >
 * built-in, with the same id in two repositories kept apart). Resolution walks the
 * `basedOnHarnessProfile:` chain from the selected file to a built-in end and merges the fields
 * along the way: scalars — nearest wins, absent inherits; sections — a mode replaces the section,
 * include and exclude append to the parent's lists.
 *
 * Two kinds of failure are reported separately:
 *
 * - an error is a chain that cannot run at all: an unknown id, a cycle, a chain that switches
 *   harness, or an id several repositories define;
 * - a warning is a value that will not do what it says: a field the profile's harness does not act
 *   on (`HarnessProfileSupport`, which each harness declares). The generator adds unknown-name,
 *   unresolved-path and kept-by-corvi warnings.
 *
 * Which harnesses exist is the caller's (`HarnessCatalog`, from the registry): this module names
 * none. A workspace's file of a built-in's id hides it, as for every kind, and is based on it when
 * it names no base. `builtin:<id>` still names the shipped one, whose own chain stays among the
 * built-ins. A repository's file may not take a built-in's name: a checkout would otherwise change
 * the harness panes start only by being in a change.
 */
import { Result } from "effect";

import type { Harness, HarnessProfileSource } from "@corvi/contracts/harness-profiles";
import {
  isPrefixedReference,
  keyOf,
  mergeScopedFiles,
  nameOf,
  resolveReference,
  type ReferenceViewer,
} from "@corvi/markdown/scoped";
import {
  emptyHarnessProfileFields,
  mergeHarnessProfileFields,
  type HarnessProfileFields,
  type HarnessProfileSectionName,
} from "./harnessProfileFields.ts";
import { parseHarnessProfileFile, type HarnessProfile } from "./harnessProfileFile.ts";

/** What a harness acts on in a profile, as its implementation declares it. */
export type HarnessProfileSupport = {
  /** What a warning calls it: its program (`effort "x" is not one agy accepts`). */
  readonly program: string;
  /** Whether the profile's sections and `enabledModels` shape its environment: a generated one. */
  readonly sections: boolean;
  /** Whether it takes the profile's `instructions`. */
  readonly instructions: boolean;
  /** The effort levels it passes, `none` when it takes no effort, or `any` when every level reaches
   * it as written. */
  readonly efforts: readonly string[] | "none" | "any";
  /** Present when it takes Corvi's skills per pane: whether a profile can hide its own skills. */
  readonly skills?: { readonly canHideOwn: boolean };
};

/** The harnesses discovery resolves against: what each acts on, by id, and the built-in profile a
 * user file without `basedOnHarnessProfile:` is based on (the default harness's). */
export type HarnessCatalog = {
  readonly support: ReadonlyMap<string, HarnessProfileSupport>;
  readonly defaultBase: string;
};

/** One file as discovery reads it: its id is its identity, the path without `.harness.md`. */
export type HarnessProfileFileInput = {
  readonly id: string;
  readonly source: HarnessProfileSource;
  /** The workspace id or repository name the file came from; part of the key. */
  readonly origin?: string;
  /** How the source is shown beside the label ("orders-api"). */
  readonly originLabel?: string;
  readonly text: string;
  /** False when the file could not be read: skipped with that reason rather than hidden. */
  readonly readable?: boolean;
};

/** One usable harness profile and where it came from. */
export type DiscoveredHarnessProfile = {
  /** Names the file's place, not its text: `repository:orders-api:reviewer`. */
  readonly key: string;
  readonly id: string;
  readonly source: HarnessProfileSource;
  readonly origin?: string;
  readonly sourceLabel?: string;
  readonly harnessProfile: HarnessProfile;
};

export type SkippedHarnessProfileFile = {
  readonly key: string;
  readonly reasons: readonly string[];
};

export type HarnessProfileDiscovery = {
  readonly profiles: readonly DiscoveredHarnessProfile[];
  /** Every profile that parsed, the shadowed ones too: what a prefixed reference can name. */
  readonly all: readonly DiscoveredHarnessProfile[];
  /** Files that did not parse. They are skipped with their reasons and never hide the rest. */
  readonly skipped: readonly SkippedHarnessProfileFile[];
  /** The harnesses the profiles resolve against. */
  readonly harnesses: HarnessCatalog;
};

export { keyOf };

/** Whether a reference names a file by its stored key (`workspace:normaal`) rather than by path or
 * name (`normaal`). A key always starts with one of the four sources and a colon. */
export const isHarnessProfileKey = (reference: string): boolean => isPrefixedReference(reference);

/** Parse every file and apply the precedence rules. Order survives: files come in scope order
 * (built-in, workspace, repositories) and the list keeps it. */
export const mergeHarnessProfileFiles = (
  files: readonly HarnessProfileFileInput[],
  harnesses: HarnessCatalog,
): HarnessProfileDiscovery => {
  const builtinIds: readonly string[] = files
    .filter((file) => file.source === "builtin")
    .map((file) => nameOf(file.id));
  const merged = mergeScopedFiles<HarnessProfileFileInput, HarnessProfile>(files, (file) => {
    if (file.readable === false) return { reasons: ["cannot read this file"] };
    if (file.source === "repository" && builtinIds.includes(nameOf(file.id))) {
      return {
        reasons: [
          `"${nameOf(file.id)}" is a built-in harness profile's name, which a repository's file cannot take: give it another, based on that one`,
        ],
      };
    }
    const result = parseHarnessProfileFile(file.text);
    return Result.isSuccess(result) ? { value: result.success } : { reasons: result.failure.reasons };
  });
  const discovered = new Map(
    merged.parsed.map((entry) => {
      const sourceLabel = entry.file.originLabel ?? entry.file.origin;
      const found: DiscoveredHarnessProfile = {
        key: entry.key,
        id: entry.file.id,
        source: entry.file.source,
        ...(entry.file.origin === undefined ? {} : { origin: entry.file.origin }),
        ...(sourceLabel === undefined ? {} : { sourceLabel }),
        harnessProfile: entry.value,
      };
      return [entry, found] as const;
    }),
  );
  return {
    profiles: merged.entries.map((entry) => discovered.get(entry)!),
    all: [...discovered.values()],
    skipped: merged.skipped,
    harnesses,
  };
};

// --- Resolution ------------------------------------------------------------------------------

/** One link of a resolved chain, nearest first, the built-in end last. */
export type HarnessProfileChainLink = {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly source: HarnessProfileSource;
  readonly sourceLabel?: string;
};

/** A value that resolves but will not do what the file says. */
export type HarnessProfileWarning =
  | {
      /** A name an include or exclude list expects to find in the base agent directory. */
      readonly kind: "unknown-name";
      readonly section: HarnessProfileSectionName;
      readonly name: string;
      readonly message: string;
    }
  | {
      /** A path entry no scope root can resolve (a built-in harness has no directory). */
      readonly kind: "unresolved-path";
      readonly section: HarnessProfileSectionName;
      readonly entry: string;
      readonly message: string;
    }
  | {
      /** An entry that would turn off something working in Corvi needs (pi's `builtin:mcp`, which
       * serves Corvi's own tools): it is kept on, and the profile is told. */
      readonly kind: "kept-by-corvi";
      readonly section: HarnessProfileSectionName;
      readonly name: string;
      readonly message: string;
    }
  | {
      /** A field the profile's harness does not act on. */
      readonly kind: "unsupported-field";
      readonly field: UnsupportedHarnessProfileField;
      readonly message: string;
    };

/** The fields a harness may not act on. */
type UnsupportedHarnessProfileField = "effort" | "enabledModels" | "instructions" | HarnessProfileSectionName;

/** Why a chain cannot be resolved. Every variant names the chain, so a log line is useful. */
export type HarnessProfileResolutionError =
  | { readonly kind: "unknown-harness-profile"; readonly id: string; readonly chain: readonly string[] }
  | {
      readonly kind: "ambiguous-harness-profile";
      readonly id: string;
      readonly keys: readonly string[];
      readonly chain: readonly string[];
    }
  | { readonly kind: "cycle"; readonly chain: readonly string[] }
  | {
      /** The chain names a harness no implementation has. */
      readonly kind: "unknown-harness";
      readonly harness: string;
      readonly chain: readonly string[];
    }
  | {
      /** The built-in end does not say which harness runs it. */
      readonly kind: "missing-harness";
      readonly chain: readonly string[];
    }
  | {
      /** Two files in the chain name different harnesses. */
      readonly kind: "harness-switch";
      readonly chain: readonly string[];
      readonly harnesses: readonly [Harness, Harness];
    };

/** A resolved harness profile: the environment it names, its harness, its chain and its warnings. */
export type ResolvedHarnessProfile = {
  /** The discovery key of the selected file (`repository:orders-api:reviewer`). */
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly source: HarnessProfileSource;
  readonly origin?: string;
  readonly sourceLabel?: string;
  readonly harness: Harness;
  /** The effective fields, merged from the built-in end outwards. */
  readonly fields: HarnessProfileFields;
  /** The selected file first, the built-in end last. */
  readonly chain: readonly HarnessProfileChainLink[];
  readonly warnings: readonly HarnessProfileWarning[];
};

const chainOf = (links: readonly DiscoveredHarnessProfile[]): string[] => links.map((link) => link.id);

const linkOf = (found: DiscoveredHarnessProfile): HarnessProfileChainLink => ({
  key: found.key,
  id: found.id,
  label: found.harnessProfile.label,
  source: found.source,
  ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
});

/** The one file a reference names — a key, a path or a bare name — given the file that referred to
 * it: a checkout's own file reads its own checkout first and never another's, and a built-in only
 * the built-ins. A bare name two files
 * in one source share is an error naming their keys rather than a silent pick. */
const lookupHarnessProfile = (
  discovery: HarnessProfileDiscovery,
  reference: string,
  chain: readonly string[],
  referrer: ReferenceViewer | undefined,
): Result.Result<DiscoveredHarnessProfile, HarnessProfileResolutionError> => {
  const match = resolveReference(
    discovery.all
      .filter((profile) => referrer?.source !== "builtin" || profile.source === "builtin")
      .map((profile) => ({ profile, file: profile })),
    reference,
    referrer,
  );
  switch (match.kind) {
    case "one":
      return Result.succeed(match.entry.profile);
    case "none":
      return Result.fail({ kind: "unknown-harness-profile", id: reference, chain: [...chain, reference] });
    case "ambiguous":
      return Result.fail({
        kind: "ambiguous-harness-profile",
        id: reference,
        keys: match.entries.map((entry) => entry.profile.key),
        chain: [...chain, reference],
      });
  }
};

const SECTION_NAMES: readonly HarnessProfileSectionName[] = ["extensions", "skills", "packages", "mcp"];

/** What a profile's harness will not act on, from what it declares (`HarnessProfileSupport`): a
 * harness whose environment is generated from the profile acts on every field; the others take the
 * model, and the effort levels they pass. */
const warningsFor = (
  harness: Harness,
  support: HarnessProfileSupport,
  fields: HarnessProfileFields,
): readonly HarnessProfileWarning[] => {
  const unsupported = (field: UnsupportedHarnessProfileField, what: string): HarnessProfileWarning => ({
    kind: "unsupported-field",
    field,
    message: `${what} not supported for ${harness} yet`,
  });
  const warnings: HarnessProfileWarning[] = [];
  const { efforts } = support;
  if (fields.effort !== undefined && efforts === "none") warnings.push(unsupported("effort", "effort is"));
  if (fields.effort !== undefined && Array.isArray(efforts) && !efforts.includes(fields.effort)) {
    warnings.push({
      kind: "unsupported-field",
      field: "effort",
      message: `effort "${fields.effort}" is not one ${support.program} accepts (${efforts.join(", ")}): it is not passed`,
    });
  }
  if (!support.sections && fields.enabledModels !== undefined)
    warnings.push(unsupported("enabledModels", "enabledModels is"));
  if (!support.instructions && fields.instructions !== undefined)
    warnings.push(unsupported("instructions", "instructions are"));
  if (!support.sections) {
    for (const section of SECTION_NAMES) {
      // A harness that takes skills acts on the skills section without a generated environment.
      if (section === "skills" && support.skills !== undefined) continue;
      const value = fields[section];
      if (value.mode !== undefined || value.include.length > 0 || value.exclude.length > 0) {
        warnings.push(unsupported(section, `${section} are`));
      }
    }
  }
  const skillsMode = fields.skills.mode;
  if (
    support.skills !== undefined &&
    !support.skills.canHideOwn &&
    (skillsMode === "corvi" || skillsMode === "none")
  ) {
    warnings.push({
      kind: "unsupported-field",
      field: "skills",
      message: `skills mode "${skillsMode}": ${support.program} cannot hide its own skills, so they stay on`,
    });
  }
  return warnings;
};

/** What a file that names no base is based on: nothing for a built-in, which ends the chain; the
 * built-in it hides for a workspace's file of that id; else the default harness's built-in. */
const unnamedBaseOf = (
  discovery: HarnessProfileDiscovery,
  profile: DiscoveredHarnessProfile,
): string | undefined => {
  if (profile.source === "builtin") return undefined;
  const hidden =
    profile.source === "workspace" &&
    discovery.all.some((other) => other.source === "builtin" && other.id === profile.id);
  return keyOf("builtin", undefined, hidden ? profile.id : discovery.harnesses.defaultBase);
};

/** Walk one selected file's chain, merge it and derive its harness. */
const resolveChain = (
  discovery: HarnessProfileDiscovery,
  start: DiscoveredHarnessProfile,
  overlay: HarnessProfileFields | undefined,
): Result.Result<ResolvedHarnessProfile, HarnessProfileResolutionError> => {
  const links: DiscoveredHarnessProfile[] = [start];
  const seen = new Set<string>([start.key]);
  let current = start;
  for (;;) {
    // A chain has to end at a built-in.
    const basedOn = current.harnessProfile.basedOnHarnessProfile ?? unnamedBaseOf(discovery, current);
    if (basedOn === undefined) break;
    const found = lookupHarnessProfile(discovery, basedOn, chainOf(links), current);
    if (Result.isFailure(found)) return Result.fail(found.failure);
    if (seen.has(found.success.key)) {
      return Result.fail({ kind: "cycle", chain: [...chainOf(links), basedOn] });
    }
    current = found.success;
    links.push(current);
    seen.add(current.key);
  }

  // The built-in end is the last link; it must name the harness, and every link that names one
  // has to agree with it. A chain that switches harness is an error rather than a silent
  // last-wins.
  const end = links[links.length - 1];
  if (end === undefined || end.harnessProfile.harness === undefined) {
    return Result.fail({ kind: "missing-harness", chain: chainOf(links) });
  }
  const declared = [...links.map((link) => link.harnessProfile.harness), overlay?.harness].filter(
    (harness): harness is Harness => harness !== undefined,
  );
  const harnesses = [...new Set(declared)];
  // A name no harness has is the error, before any switch: it is usually a profile's id written
  // in `harness:`, and the sentence says so.
  const unknown = harnesses.find((harness) => !discovery.harnesses.support.has(harness));
  if (unknown !== undefined)
    return Result.fail({ kind: "unknown-harness", harness: unknown, chain: chainOf(links) });
  const first = harnesses[0];
  const conflicting = harnesses.find((harness) => harness !== first);
  if (first === undefined) return Result.fail({ kind: "missing-harness", chain: chainOf(links) });
  if (conflicting !== undefined) {
    return Result.fail({ kind: "harness-switch", chain: chainOf(links), harnesses: [first, conflicting] });
  }
  const support = discovery.harnesses.support.get(first);
  if (support === undefined)
    return Result.fail({ kind: "unknown-harness", harness: first, chain: chainOf(links) });

  let fields = emptyHarnessProfileFields;
  for (const link of [...links].reverse()) fields = mergeHarnessProfileFields(fields, link.harnessProfile);
  if (overlay !== undefined) fields = mergeHarnessProfileFields(fields, overlay);

  return Result.succeed({
    key: start.key,
    id: start.id,
    label: start.harnessProfile.label,
    source: start.source,
    ...(start.origin === undefined ? {} : { origin: start.origin }),
    ...(start.sourceLabel === undefined ? {} : { sourceLabel: start.sourceLabel }),
    harness: first,
    fields,
    chain: links.map(linkOf),
    warnings: warningsFor(first, support, fields),
  });
};

/** Resolve the profile a reference names — a key (`workspace:normaal`), a path or a bare name
 * (`normaal`) — as `basedOnHarnessProfile:` spells it. `overlay` is the referencing file's own
 * fields (a subagent profile's model, sections and instructions), merged on top of the named
 * profile. */
export const resolveHarnessProfile = (
  discovery: HarnessProfileDiscovery,
  reference: string,
  overlay?: HarnessProfileFields,
  /** The file the reference is written in: a checkout's file reads its own checkout first. */
  viewer?: ReferenceViewer,
): Result.Result<ResolvedHarnessProfile, HarnessProfileResolutionError> => {
  const found = lookupHarnessProfile(discovery, reference, [], viewer);
  return Result.isFailure(found)
    ? Result.fail(found.failure)
    : resolveChain(discovery, found.success, overlay);
};

/** Resolve the file a stored selection names (`workspace:reviewer`,
 * `repository:orders-api:reviewer`, or an older `workspace:<id>:reviewer`). A key that names no
 * file any more is an unknown profile, which is how a pinned profile that disappeared fails with a
 * clear error. */
export const resolveHarnessProfileByKey = resolveHarnessProfile;

/** One sentence for a log line, the pane or the Harness profiles page. */
export const describeHarnessProfileError = (error: HarnessProfileResolutionError): string => {
  const chain = error.chain.join(" → ");
  switch (error.kind) {
    case "unknown-harness-profile":
      return `unknown harness profile "${error.id}" (chain: ${chain})`;
    case "ambiguous-harness-profile":
      return `harness profile "${error.id}" names several files (${error.keys.join(", ")}); name one by its path or key`;
    case "cycle":
      return `harness profile chain loops: ${chain}`;
    case "unknown-harness":
      return `${error.chain.length === 0 ? "the profile" : `harness profile chain ${chain}`} runs harness "${error.harness}", which Corvi does not know: \`harness:\` names a program; to base a file on a harness profile, name it in \`basedOnHarnessProfile:\``;
    case "missing-harness":
      return `the built-in end of ${chain} does not name a harness`;
    case "harness-switch":
      // The usual way to see this is a file that declares a program instead of basing itself on
      // the built-in that runs it, so the sentence says what to write instead.
      return `harness profile chain ${chain} mixes harnesses ${error.harnesses[0]} and ${error.harnesses[1]}; a file inherits the program from what it is based on, so base it on the built-in for ${error.harnesses[1]} instead of declaring harness:`;
  }
};
