/** The container profile file vocabulary: one Markdown file per profile (`<name>.container.md`),
 * YAML frontmatter for what the container gets, the body for the Containerfile it is built from.
 *
 * A profile names a ready-made `image` or has a Containerfile as its body, never both. Its `env`
 * names the variables its containers need; their values are secrets in the settings
 * (`containerVariables`), never in a file that may be committed. A repository's file may not mount
 * anything of the machine (`mounts`), nor take a built-in's name: checking out a repository must not
 * change what a change's containers see without anyone choosing it.
 *
 * Discovery is the same rule as every typed file's (`@corvi/markdown/scoped`): repository >
 * workspace > built-in, a workspace's file of a built-in's name hides it, and a target names a
 * profile by name, path or key. Pure and browser-safe: parsing is total, and a file is either one
 * well-formed `ContainerProfile` or the reasons it is not. */
import type { ContainerProfileMountDto } from "@corvi/contracts/runners";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { fieldSpecs, type FieldEntry, type FieldSpec } from "@corvi/markdown/fields";
import {
  describeReferenceProblem,
  keyOf,
  mergeScopedFiles,
  nameOf,
  resolveReference,
  type ReferenceViewer,
  type ScopedDiscovery,
  type ScopedEntry,
  type ScopedFileInput,
  type ScopedSkipped,
} from "@corvi/markdown/scoped";

/** One container profile as its file says it. */
export type ContainerProfile = {
  /** How a picker names it. */
  readonly label: string;
  /** Whether it can be asked for; `enabled: false` turns it off without deleting it. */
  readonly enabled: boolean;
  /** What the container is made from: an image the runtime has or can pull, or the Containerfile
   * that is the file's body, built with the file's folder as its context. */
  readonly from: { readonly image: string } | { readonly containerfile: string };
  /** Ports published on the worker's loopback. */
  readonly ports: readonly number[];
  /** What of the worker's is mounted beside what every container of a change gets. Always empty
   * from a repository. */
  readonly mounts: readonly ContainerProfileMountDto[];
  /** The names of the variables its containers get, with their values from the settings. */
  readonly env: readonly string[];
};

/** Why a file is not a container profile. Every reason names a field. */
export type InvalidContainerProfile = { readonly reasons: readonly string[] };

const isPort = (value: unknown): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
/** The contracts' `EnvVarName`, without a schema library in a pure module. */
const isVariableName = (value: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);

/** An absolute path, or one under the home directory (`~/…`): what a mount's source may be. */
const isMountSource = (path: string): boolean =>
  path.startsWith("/") || path === "~" || path.startsWith("~/");

const readMounts = (raw: unknown, reasons: string[]): ContainerProfileMountDto[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    reasons.push("mounts: a list of { source, target, readOnly }");
    return [];
  }
  const mounts: ContainerProfileMountDto[] = [];
  for (const entry of raw as unknown[]) {
    const mount = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const { source, target, readOnly } = mount;
    if (typeof source !== "string" || !isMountSource(source)) {
      reasons.push("mounts: each source is an absolute path, or one under ~/");
      continue;
    }
    if (target !== undefined && (typeof target !== "string" || !target.startsWith("/"))) {
      reasons.push(`mounts: the target of ${source} is an absolute path`);
      continue;
    }
    if (readOnly !== undefined && typeof readOnly !== "boolean") {
      reasons.push(`mounts: readOnly of ${source} is a boolean`);
      continue;
    }
    mounts.push({
      source,
      ...(target === undefined ? {} : { target }),
      ...(readOnly === true ? { readOnly: true } : {}),
    });
  }
  return mounts;
};

/** Parse one container profile file. `source` is where it was found: a repository's file may not
 * declare mounts. Unknown frontmatter keys are tolerated. */
export const parseContainerProfileFile = (
  text: string,
  source: ScopedFileInput["source"],
): { readonly profile: ContainerProfile } | InvalidContainerProfile => {
  const split = splitFrontmatter(text);
  if (
    split === undefined ||
    typeof split.fields !== "object" ||
    split.fields === null ||
    Array.isArray(split.fields)
  )
    return { reasons: ["missing or unparseable YAML frontmatter"] };
  const fields = split.fields as Record<string, unknown>;
  const reasons: string[] = [];

  const rawLabel = fields["label"];
  const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
  if (label === "") reasons.push("label: required, a string");

  const rawEnabled = fields["enabled"];
  if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") reasons.push("enabled: a boolean");

  const rawImage = fields["image"];
  const image = typeof rawImage === "string" ? rawImage.trim() : undefined;
  if (rawImage !== undefined && (image === undefined || image === ""))
    reasons.push("image: the name of an image, e.g. node:24");
  const containerfile = split.body;
  if (image !== undefined && image !== "" && containerfile !== "")
    reasons.push("image: names an image, and the body is a Containerfile: it is one or the other");
  if (rawImage === undefined && containerfile === "")
    reasons.push("image: required when the body has no Containerfile");

  const rawPorts = fields["ports"];
  const ports = rawPorts === undefined ? [] : Array.isArray(rawPorts) ? (rawPorts as unknown[]) : undefined;
  if (ports === undefined || !ports.every(isPort)) reasons.push("ports: a list of port numbers, 1 to 65535");

  const rawMounts = fields["mounts"];
  if (rawMounts !== undefined && source === "repository")
    reasons.push("mounts: a repository's container profile cannot mount anything of the machine");
  const mounts = source === "repository" ? [] : readMounts(rawMounts, reasons);

  const rawEnv = fields["env"];
  const env = rawEnv === undefined ? [] : Array.isArray(rawEnv) ? (rawEnv as unknown[]) : undefined;
  if (env === undefined || !env.every((name) => typeof name === "string" && isVariableName(name)))
    reasons.push("env: a list of variable names; their values are set in Settings › Workers");

  if (reasons.length > 0) return { reasons };
  return {
    profile: {
      label,
      enabled: rawEnabled !== false,
      from: image !== undefined ? { image } : { containerfile },
      ports: (ports ?? []) as number[],
      mounts,
      env: (env ?? []) as string[],
    },
  };
};

// --- Harness versions ------------------------------------------------------------------------

/** A line of a Containerfile that declares `CORVI_<ID>_VERSION`, and what follows the name on it. */
const VERSION_LINE = /^([ \t]*[Aa][Rr][Gg][ \t]+(CORVI_[A-Z0-9_]+_VERSION))\b([^\r\n]*)/gm;

/** Whether such a line asks for a harness's version: `ARG CORVI_<ID>_VERSION`, with or without a
 * default of the file's own, and nothing else declared after it. */
const asks = (afterName: string): boolean => {
  const said = afterName.trim();
  return said === "" || (afterName.startsWith("=") && !/\s/.test(said));
};

const versionVariable = (harness: string): string =>
  `CORVI_${harness.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_VERSION`;

/** Whether a body asks for any harness's version: one that does not is built as it is written. */
export const asksHarnessVersions = (body: string): boolean =>
  [...body.matchAll(VERSION_LINE)].some(([, , , afterName = ""]) => asks(afterName));

/** The body with the version of each harness (by its id) written into the line that asks for it, in
 * place of the file's default: empty for one to leave out. A line that names none of them is left
 * as it is. The versions are part of the text, so another version is another image. */
export const withHarnessVersions = (body: string, versions: Readonly<Record<string, string>>): string => {
  const values = new Map(Object.entries(versions).map(([id, version]) => [versionVariable(id), version]));
  return body.replace(VERSION_LINE, (line: string, declared: string, name: string, afterName: string) => {
    const version = asks(afterName) ? values.get(name) : undefined;
    return version === undefined ? line : `${declared}=${version}`;
  });
};

// --- Fields ----------------------------------------------------------------------------------

/** The fields, documented for the editor (its panel, its completion and its lint), keyed by the
 * file's own so they cannot drift. */
const documented = {
  label: {
    required: true,
    about: "How a picker names it: the new-terminal dialog, Settings › Workers.",
    input: { kind: "text", note: "free text" },
  },
  enabled: {
    required: false,
    about:
      "Whether it can be asked for. Turned off, a target that names it is refused, and it still hides the less specific files of its name.",
    input: { kind: "toggle" },
    defaultValue: "true",
  },
  image: {
    required: false,
    about:
      "A ready-made image the runtime has or can pull. Only when the body is empty: a profile is an image or a Containerfile.",
    input: { kind: "text", note: "an image, e.g. node:24-bookworm" },
    defaultValue: "the body, built as a Containerfile",
  },
  ports: {
    required: false,
    about: "Ports the container publishes on its worker's loopback.",
    input: { kind: "list", note: "a port number", item: { kind: "number" } },
    defaultValue: "none",
  },
  mounts: {
    required: false,
    about:
      "Directories or files of the worker added to every container of this profile: source, target (absent means the same path) and readOnly. Not in a repository's file.",
    input: {
      kind: "list",
      note: "{ source: ~/.npmrc, readOnly: true }",
      item: {
        kind: "record",
        fields: [
          { name: "source", kind: "text", note: "an absolute path, or one under ~/" },
          { name: "target", kind: "text", note: "where it is inside; absent: the same path" },
          { name: "readOnly", kind: "toggle", note: "read only" },
        ],
      },
    },
    defaultValue: "none",
  },
  env: {
    required: false,
    about:
      "The names of the variables its containers get. Their values are secrets in Settings › Workers › Container variables, never in this file; a fixed value is an ENV line in the Containerfile.",
    input: { kind: "list", note: "a variable name" },
    defaultValue: "none",
  },
  body: {
    required: false,
    about:
      "The Containerfile the image is built from, once per content. The folder the file is in is the build's context: COPY and ADD read what lies beside it. A change to a file of that folder builds it again too.",
    input: { kind: "body", note: "a Containerfile" },
  },
} satisfies Record<Exclude<keyof ContainerProfile, "from"> | "image" | "body", FieldEntry>;

export const containerProfileFields: readonly FieldSpec[] = fieldSpecs(documented);

// --- Discovery -------------------------------------------------------------------------------

/** One file as discovery reads it: its id is its identity, the path without `.container.md`. */
export type ContainerProfileFileInput = ScopedFileInput & {
  readonly text: string;
  /** Where it is on disk: its folder is what a body's build sees. */
  readonly path?: string;
  /** False when the file could not be read: skipped with that reason rather than hidden. */
  readonly readable?: boolean;
};

export type ContainerProfileDiscovery = ScopedDiscovery<ContainerProfile, ContainerProfileFileInput>;
export type DiscoveredContainerProfile = ScopedEntry<ContainerProfile, ContainerProfileFileInput>;
export type SkippedContainerProfile = ScopedSkipped<ContainerProfileFileInput>;

/** Parse every file and apply the precedence rules, in source order (built-in, workspace,
 * repositories). A repository's file of a built-in's name is skipped with the reason. */
export const mergeContainerProfileFiles = (
  files: readonly ContainerProfileFileInput[],
): ContainerProfileDiscovery => {
  const builtinNames = new Set(
    files.filter((file) => file.source === "builtin").map((file) => nameOf(file.id)),
  );
  return mergeScopedFiles<ContainerProfileFileInput, ContainerProfile>(files, (file) => {
    if (file.readable === false) return { reasons: ["cannot read this file"] };
    if (file.source === "repository" && builtinNames.has(nameOf(file.id)))
      return {
        reasons: [
          `"${nameOf(file.id)}" is a built-in container profile's name, which a repository's file cannot take: give it another`,
        ],
      };
    const parsed = parseContainerProfileFile(file.text, file.source);
    return "profile" in parsed ? { value: parsed.profile } : { reasons: parsed.reasons };
  });
};

/** The profile a reference names, or why none can be used: no file, several files, one turned
 * off, or one with problems. */
export const resolveContainerProfile = (
  discovery: ContainerProfileDiscovery,
  reference: string,
  /** The file the reference is written in, when it is one: a repository's own file sees its own
   * repository's profiles, not another checkout's. */
  viewer?: ReferenceViewer,
): { readonly entry: DiscoveredContainerProfile } | { readonly problem: string } => {
  const match = resolveReference(discovery.parsed, reference, viewer);
  if (match.kind === "one") {
    return match.entry.value.enabled
      ? { entry: match.entry }
      : { problem: `the container profile ${match.entry.key} is turned off (enabled: false)` };
  }
  if (match.kind === "none") {
    // A file that names nothing usable because it does not parse says why, rather than "no such".
    const broken = discovery.skipped.find((one) => resolveReference([one], reference, viewer).kind === "one");
    if (broken !== undefined)
      return { problem: `the container profile ${broken.key} cannot be used: ${broken.reasons.join("; ")}` };
  }
  return { problem: describeReferenceProblem("container profile", reference, match) ?? "" };
};

/** Every reference that names this file in this discovery, most specific last: its bare name and
 * its path while they name it alone, either with its source in front, and its key. */
export const namesOf = (
  discovery: ContainerProfileDiscovery,
  entry: DiscoveredContainerProfile,
): readonly string[] => {
  const name = nameOf(entry.file.id);
  const key = keyOf(entry.file.source, entry.file.origin, entry.file.id);
  // The bare name and path, each also with the file's source in front, which names it too.
  const candidates = [
    ...new Set([name, entry.file.id, keyOf(entry.file.source, entry.file.origin, name), key]),
  ];
  return candidates.filter((reference) => {
    const match = resolveReference(discovery.parsed, reference);
    return match.kind === "one" && match.entry === entry;
  });
};

/** The reference a picker stores for a profile: its bare name while that names this file alone,
 * else its key. */
export const choiceReference = (
  discovery: ContainerProfileDiscovery,
  entry: DiscoveredContainerProfile,
): string => {
  const name = nameOf(entry.file.id);
  const match = resolveReference(discovery.parsed, name);
  return match.kind === "one" && match.entry === entry
    ? name
    : keyOf(entry.file.source, entry.file.origin, entry.file.id);
};
