/**
 * Pi environment sections: how each harness-profile section (extensions, skills, packages, MCP) is planned against the base agent directory, with the warnings a profile earns.
 */
import type { HarnessProfileSectionName } from "@corvi/agents/harness-profile-fields";
import type { HarnessProfileWarning, ResolvedHarnessProfile } from "@corvi/agents/harness-profile-discovery";
import type { EnvironmentItem } from "@corvi/agents/environment-generation";
import { isPackagePathEntry, withoutTrailingSlashes } from "@corvi/agents/environment-generation";
import { isWithin, normalizePath } from "@corvi/agents/paths";
import {
  resolveSkillsSection,
  selectCorviSkills,
  skillSourcesOf,
  type CorviSkill,
} from "@corvi/agents/skills";
import {
  CORVI_EXTENSION_NAME,
  type EnvironmentBase,
  type EnvironmentBasePaths,
  type EnvironmentPackageItem,
} from "./environmentTypes.ts";
import {
  withoutRefSuffix,
  joinPath,
  lastSegment,
  isPathEntry,
  resolvePathEntry,
  effectiveMode,
  matchesDirectoryItem,
  dedupe,
  dedupeWarnings,
} from "./paths.ts";

// --- Sections --------------------------------------------------------------------------------

export type PackageEntry = string | Readonly<Record<string, unknown>>;

export type SectionPlan<T extends string | PackageEntry = string> = {
  readonly entries: readonly T[];
  readonly items: readonly EnvironmentItem[];
  readonly warnings: readonly HarnessProfileWarning[];
};

export const SECTION_LABEL: Record<
  HarnessProfileSectionName,
  { readonly one: string; readonly list: string }
> = {
  extensions: { one: "extension", list: "extensions" },
  skills: { one: "skill", list: "skills" },
  packages: { one: "package", list: "packages" },
  mcp: { one: "MCP server", list: "mcp" },
};

/** Another section that does contain this name: the actionable half of an unknown-name warning.
 * A profile that put a skill under `extensions.include` is told where it belongs. */
export const crossSectionHint = (
  section: HarnessProfileSectionName,
  name: string,
  base: EnvironmentBase,
): string | undefined => {
  const inSection = (other: HarnessProfileSectionName): boolean => {
    switch (other) {
      case "extensions":
        return base.catalogs.extensions.some((item) => item.name === name);
      case "skills":
        return base.catalogs.skills.some((item) => item.name === name);
      case "packages":
        return base.catalogs.packages.some((item) => item.name === name || item.source === name);
      case "mcp":
        return base.catalogs.mcp.includes(name);
    }
  };
  const other = (["extensions", "skills", "packages", "mcp"] as const).find(
    (candidate) => candidate !== section && inSection(candidate),
  );
  const article = (word: string): string => (/^[aeiou]/i.test(word) ? "an" : "a");
  return other === undefined
    ? undefined
    : `"${name}" is ${article(SECTION_LABEL[other].one)} ${SECTION_LABEL[other].one}, not ${article(SECTION_LABEL[section].one)} ${SECTION_LABEL[section].one} — list it under ${SECTION_LABEL[other].list}.include`;
};

export const unknownName = (
  section: HarnessProfileSectionName,
  name: string,
  where: string,
  hint?: string,
): HarnessProfileWarning => ({
  kind: "unknown-name",
  section,
  name,
  message: hint ?? `no ${section} named "${name}" in ${where}`,
});

export const unresolvedPath = (
  section: HarnessProfileSectionName,
  entry: string,
  source: ResolvedHarnessProfile["source"],
): HarnessProfileWarning => ({
  kind: "unresolved-path",
  section,
  entry,
  message: `"${entry}" is a path, but a ${source} profile has no directory to resolve it from`,
});

export type ClassifiedEntries = {
  readonly names: readonly string[];
  readonly paths: readonly string[];
};

/** Split one include/exclude list into catalogue names and resolved absolute paths, warning about
 * names nothing offers and paths no scope root can resolve. */
export const classifyEntries = (
  section: HarnessProfileSectionName,
  entries: readonly string[],
  matches: (name: string) => boolean,
  scopeBase: string | undefined,
  homeDir: string,
  source: ResolvedHarnessProfile["source"],
  where: string,
  hintFor?: (name: string) => string | undefined,
): { readonly classified: ClassifiedEntries; readonly warnings: readonly HarnessProfileWarning[] } => {
  const names: string[] = [];
  const paths: string[] = [];
  const warnings: HarnessProfileWarning[] = [];
  for (const entry of entries) {
    if (isPathEntry(entry)) {
      const path = resolvePathEntry(entry, scopeBase, homeDir);
      if (path === undefined) warnings.push(unresolvedPath(section, entry, source));
      else paths.push(path);
      continue;
    }
    if (matches(entry)) names.push(entry);
    else warnings.push(unknownName(section, entry, where, hintFor?.(entry)));
  }
  return { classified: { names, paths }, warnings };
};

/** A base settings resource entry keeps its meaning in the generated settings: a relative path
 * resolves from the agent directory, `~` from HOME, and a `builtin:` name is not a path at all. */
export const absoluteResourcePath = (entry: string, base: EnvironmentBasePaths): string => {
  const prefix = entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-") ? entry[0] : "";
  const rest = prefix === "" ? entry : entry.slice(1);
  if (rest === "" || rest.startsWith("/") || rest.startsWith("builtin:")) return entry;
  if (rest === "~") return `${prefix}${normalizePath(base.homeDir)}`;
  if (rest.startsWith("~/")) return `${prefix}${normalizePath(joinPath(base.homeDir, rest.slice(2)))}`;
  return `${prefix}${normalizePath(joinPath(base.agentDir, rest))}`;
};

/** The base settings' own resource entries for one list, inherited by every profile. */
export const baseResourceEntries = (
  settings: Readonly<Record<string, unknown>>,
  key: "extensions" | "skills",
): readonly string[] => {
  const raw = settings[key];
  return Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    : [];
};

/** A `builtin:<name>` entry, with the one-letter Pi prefix (`-builtin:mcp` disables it). */
export const builtinEntryOf = (
  entry: string,
): { readonly name: string; readonly excluded: boolean } | undefined => {
  const prefix = entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-") ? entry[0] : "";
  const name = prefix === "" ? entry : entry.slice(1);
  return name.startsWith("builtin:") ? { name, excluded: prefix === "-" || prefix === "!" } : undefined;
};

/** pi's built-in MCP extension: it runs Corvi's own tools (`corvi mcp`, registered by Corvi's
 * extension), so a Corvi pane keeps it on whatever the base or the profile says. */
export const CORVI_REQUIRED_BUILTIN = "builtin:mcp";

const keptByCorvi = (): HarnessProfileWarning => ({
  kind: "kept-by-corvi",
  section: "extensions",
  name: CORVI_REQUIRED_BUILTIN,
  message: `${CORVI_REQUIRED_BUILTIN} stays on in Corvi: it serves Corvi's own tools (corvi mcp)`,
});

export const planExtensions = (
  profile: ResolvedHarnessProfile,
  base: EnvironmentBase,
  scopeBase: string | undefined,
): SectionPlan => {
  const section = profile.fields.extensions;
  const mode = effectiveMode(section);
  const baseItems = base.catalogs.extensions;
  const corviPath = normalizePath(base.paths.corviExtension);
  const known = (name: string): boolean =>
    name === CORVI_EXTENSION_NAME || baseItems.some((item) => matchesDirectoryItem(item, name));
  // A `builtin:` name is Pi's own extension namespace (`builtin:mcp`), not a base file: it is
  // passed through and never reported as an unknown base name.
  const builtinOf = (entries: readonly string[]): readonly string[] =>
    entries.filter((entry) => entry.startsWith("builtin:"));
  const baseEntries = (entries: readonly string[]): readonly string[] =>
    entries.filter((entry) => !entry.startsWith("builtin:"));
  const includeBuiltins = builtinOf(section.include).filter(
    (entry) => !builtinOf(section.exclude).includes(entry),
  );
  const includes = classifyEntries(
    "extensions",
    baseEntries(section.include),
    known,
    scopeBase,
    base.paths.homeDir,
    profile.source,
    "the base agent directory",
    (name) => crossSectionHint("extensions", name, base),
  );
  const excludes = classifyEntries(
    "extensions",
    baseEntries(section.exclude),
    known,
    scopeBase,
    base.paths.homeDir,
    profile.source,
    "the base agent directory",
    (name) => crossSectionHint("extensions", name, base),
  );

  const inherited = baseResourceEntries(base.settings, "extensions").map((entry) =>
    absoluteResourcePath(entry, base.paths),
  );
  const inheritedBuiltinEntries = inherited
    .map((entry) => builtinEntryOf(entry))
    .filter((entry): entry is { readonly name: string; readonly excluded: boolean } => entry !== undefined);
  const inheritedOthers = inherited.filter((entry) => builtinEntryOf(entry) === undefined);

  const includedItems = new Set(
    baseItems.filter((item) => includes.classified.names.some((name) => matchesDirectoryItem(item, name))),
  );
  const excludedItems = new Set(
    baseItems.filter((item) => excludes.classified.names.some((name) => matchesDirectoryItem(item, name))),
  );
  const includePaths = new Set(includes.classified.paths);
  const excludePaths = new Set(excludes.classified.paths);
  const corviExcluded =
    excludes.classified.names.includes(CORVI_EXTENSION_NAME) ||
    [...excludePaths].some((path) => isWithin(path, corviPath));
  const corviIncluded = !corviExcluded;

  // While Corvi's extension is in, its tools need builtin:mcp: turned off in the end — by the
  // profile, or by the base's last word on it with no profile include after — it is kept on
  // (re-enabled explicitly) and the profile is told. Without Corvi's extension an exclusion is
  // just an exclusion.
  const baseRequired = inheritedBuiltinEntries
    .filter((entry) => entry.name === CORVI_REQUIRED_BUILTIN)
    .at(-1);
  const requiredExcluded =
    corviIncluded &&
    (builtinOf(section.exclude).includes(CORVI_REQUIRED_BUILTIN) ||
      (baseRequired?.excluded === true && !includeBuiltins.includes(CORVI_REQUIRED_BUILTIN)));
  const keptOn = (name: string): boolean => requiredExcluded && name === CORVI_REQUIRED_BUILTIN;
  const excludeBuiltins = builtinOf(section.exclude).filter((entry) => !keptOn(entry));
  const inheritedBuiltins = inheritedBuiltinEntries.filter((entry) => !keptOn(entry.name));

  const coveredByExclude = (path: string): boolean =>
    [...excludePaths].some((excluded) => isWithin(excluded, path));
  const excludedItem = (item: (typeof baseItems)[number]): boolean =>
    excludedItems.has(item) || coveredByExclude(item.path);

  const entries: string[] = [];
  // Inherited settings entries keep their order and their prefixes. Mode none drops the non-builtin
  // ones, but a base `-builtin:mcp` (or `+builtin:...`) always survives.
  if (mode === "all") entries.push(...inheritedOthers);
  entries.push(...inheritedBuiltins.map((entry) => (entry.excluded ? `-${entry.name}` : `+${entry.name}`)));
  if (mode === "all" && base.present.extensionsDir) entries.push(normalizePath(base.paths.extensionsDir));
  if (mode === "none") {
    for (const item of includedItems) {
      if (!excludedItem(item)) entries.push(normalizePath(item.path));
    }
  }
  for (const path of includePaths) {
    if (path === corviPath) continue;
    if (mode === "all" && isWithin(base.paths.extensionsDir, path)) continue;
    if (coveredByExclude(path)) continue;
    entries.push(path);
  }
  if (corviIncluded) entries.push(corviPath);
  // Built-ins load regardless of the section mode, so including or excluding one is always an
  // entry. A profile include after a base exclusion re-enables it.
  for (const builtin of includeBuiltins) entries.push(`+${builtin}`);
  for (const builtin of excludeBuiltins) entries.push(`-${builtin}`);
  if (requiredExcluded) entries.push(`+${CORVI_REQUIRED_BUILTIN}`);
  if (mode === "all") {
    for (const item of excludedItems) entries.push(`-${normalizePath(item.path)}`);
    for (const path of excludePaths) if (path !== corviPath) entries.push(`-${path}`);
  }

  const items: EnvironmentItem[] = baseItems.map((item) => {
    const explicitlyExcluded =
      excludedItems.has(item) || [...excludePaths].some((path) => isWithin(path, item.path));
    const includedByEntry =
      includedItems.has(item) || [...includePaths].some((path) => isWithin(path, item.path));
    const included = !explicitlyExcluded && (mode === "all" || includedByEntry);
    return {
      name: item.name,
      path: normalizePath(item.path),
      state: included ? "included" : "excluded",
      origin: included ? (includedByEntry ? "included" : "inherited") : "excluded",
      location: item.location,
    };
  });
  for (const path of includePaths) {
    if (path === corviPath || baseItems.some((item) => normalizePath(item.path) === path)) continue;
    items.push({
      name: lastSegment(path),
      path,
      state: "included",
      origin: "included",
      location: "file",
    });
  }
  const builtinStates = new Map<string, EnvironmentItem>();
  const rememberBuiltin = (name: string, excluded: boolean): void => {
    builtinStates.set(name, {
      name,
      state: excluded ? "excluded" : "included",
      origin: excluded ? "excluded" : "included",
      location: "builtin",
    });
  };
  for (const entry of inheritedBuiltins) rememberBuiltin(entry.name, entry.excluded);
  for (const builtin of includeBuiltins) rememberBuiltin(builtin, false);
  for (const builtin of excludeBuiltins) rememberBuiltin(builtin, true);
  if (requiredExcluded) {
    builtinStates.set(CORVI_REQUIRED_BUILTIN, {
      name: CORVI_REQUIRED_BUILTIN,
      state: "included",
      origin: "added-by-corvi",
      location: "builtin",
    });
  }
  items.push(...[...builtinStates.values()].sort((left, right) => left.name.localeCompare(right.name)));
  items.push({
    name: CORVI_EXTENSION_NAME,
    path: corviPath,
    state: corviIncluded ? "included" : "excluded",
    origin: corviIncluded ? "added-by-corvi" : "excluded",
    location: "corvi",
    byCorvi: true,
  });

  return {
    entries: dedupe(entries),
    items,
    warnings: dedupeWarnings([
      ...includes.warnings,
      ...excludes.warnings,
      ...(requiredExcluded ? [keptByCorvi()] : []),
    ]),
  };
};

/** The skills section: pi's own (the base agent directory's and `~/.agents/skills`), on for modes
 * `all` and `harness`, and Corvi's, on for `all` and `corvi` (`selectCorviSkills`). With its own
 * off, pi's `~/.agents/skills` is turned off by pattern and an included one added back. */
export const planSkills = (
  profile: ResolvedHarnessProfile,
  base: EnvironmentBase,
  scopeBase: string | undefined,
  corviSkills: readonly CorviSkill[] = [],
): SectionPlan => {
  const section = profile.fields.skills;
  const ownOn = skillSourcesOf(section.mode).harness;
  const items = base.catalogs.skills;
  const isCorvi = (name: string): boolean => corviSkills.some((skill) => skill.name === name);
  const known = (name: string): boolean =>
    isCorvi(name) || items.some((item) => matchesDirectoryItem(item, name));
  const includes = classifyEntries(
    "skills",
    section.include,
    known,
    scopeBase,
    base.paths.homeDir,
    profile.source,
    "the base agent directory, ~/.agents/skills or Corvi's skills",
    (name) => crossSectionHint("skills", name, base),
  );
  const excludes = classifyEntries(
    "skills",
    section.exclude,
    known,
    scopeBase,
    base.paths.homeDir,
    profile.source,
    "the base agent directory, ~/.agents/skills or Corvi's skills",
    (name) => crossSectionHint("skills", name, base),
  );

  const inherited = baseResourceEntries(base.settings, "skills").map((entry) =>
    absoluteResourcePath(entry, base.paths),
  );
  const inheritedBuiltins = inherited.filter((entry) => builtinEntryOf(entry) !== undefined);
  const inheritedOthers = inherited.filter((entry) => builtinEntryOf(entry) === undefined);

  const includedItems = new Set(
    items.filter((item) => includes.classified.names.some((name) => matchesDirectoryItem(item, name))),
  );
  const excludedItems = new Set(
    items.filter((item) => excludes.classified.names.some((name) => matchesDirectoryItem(item, name))),
  );
  const includePaths = new Set(includes.classified.paths);
  const excludePaths = new Set(excludes.classified.paths);
  const homeSkills = normalizePath(base.paths.homeSkillsDir);

  const coveredByExclude = (path: string): boolean =>
    [...excludePaths].some((excluded) => isWithin(excluded, path));
  const excludedItem = (item: (typeof items)[number]): boolean =>
    excludedItems.has(item) || coveredByExclude(item.path);

  // A path that is one of Corvi's skills, or holds only them: the section's selection of Corvi's
  // skills acts on it, not pi's own entries.
  const onlyCorvi = (path: string): boolean =>
    corviSkills.some((skill) => isWithin(path, skill.path)) &&
    !items.some((item) => isWithin(path, item.path));

  const entries: string[] = [];
  if (ownOn) entries.push(...inheritedOthers);
  // Mode none drops the base skills entries except any `builtin:` ones, as promised for every
  // section; Pi has no built-in skills today, but the rule must not silently lose a future one.
  entries.push(...inheritedBuiltins);
  if (ownOn && base.present.skillsDir) entries.push(normalizePath(base.paths.skillsDir));
  if (!ownOn) entries.push(`!${homeSkills}/*`);
  for (const item of includedItems) {
    if (ownOn || excludedItem(item)) continue;
    const path = normalizePath(item.path);
    entries.push(item.location === "agents-skills" ? `+${path}` : path);
  }
  for (const path of includePaths) {
    if (coveredByExclude(path)) continue;
    const knownItem = items.find((item) => normalizePath(item.path) === path);
    const fromHome = isWithin(homeSkills, path) || knownItem?.location === "agents-skills";
    if (ownOn && (knownItem !== undefined || fromHome)) continue;
    // Corvi's skills are added below, as the section picks them.
    if (onlyCorvi(path)) continue;
    entries.push(fromHome ? `+${path}` : path);
  }
  if (ownOn) {
    for (const item of excludedItems) entries.push(`-${normalizePath(item.path)}`);
    // An exclusion that names only Corvi's skills is theirs: pi was never given them to drop.
    for (const path of excludePaths) if (!onlyCorvi(path)) entries.push(`-${path}`);
  }

  const resolved: EnvironmentItem[] = items.map((item) => {
    const explicitlyExcluded =
      excludedItems.has(item) || [...excludePaths].some((path) => isWithin(path, item.path));
    const includedByEntry =
      includedItems.has(item) || [...includePaths].some((path) => isWithin(path, item.path));
    const included = !explicitlyExcluded && (ownOn || includedByEntry);
    return {
      name: item.name,
      path: normalizePath(item.path),
      state: included ? "included" : "excluded",
      origin: included ? (includedByEntry ? "included" : "inherited") : "excluded",
      location: item.location,
    };
  });
  const delivered = selectCorviSkills(
    corviSkills,
    resolveSkillsSection(section, scopeBase, base.paths.homeDir),
  );
  for (const skill of delivered) entries.push(normalizePath(skill.path));
  const corviOn = skillSourcesOf(section.mode).corvi;
  for (const skill of corviSkills) {
    const included = delivered.includes(skill);
    resolved.push({
      name: skill.name,
      path: normalizePath(skill.path),
      state: included ? "included" : "excluded",
      origin: included ? (corviOn ? "added-by-corvi" : "included") : "excluded",
      location: "corvi-skills",
      source: skill.key,
    });
  }
  for (const path of includePaths) {
    if (items.some((item) => normalizePath(item.path) === path)) continue;
    if (onlyCorvi(path)) continue;
    resolved.push({
      name: lastSegment(path),
      path,
      state: "included",
      origin: "included",
      location: "file",
    });
  }
  return {
    entries: dedupe(entries),
    items: resolved,
    warnings: dedupeWarnings([...includes.warnings, ...excludes.warnings]),
  };
};

/** The package name the page and a `packages:` entry use: the npm name without a version, the
 * repository's last path segment, or a local directory's name. */
export const packageNameOf = (source: string): string => {
  const stripped = source.replace(/^(npm|git):/, "");
  if (/^https?:\/\//.test(stripped)) {
    const noRef = withoutRefSuffix(stripped);
    const path = noRef
      .replace(/^https?:\/\//, "")
      .split("/")
      .slice(1)
      .join("/");
    return lastSegment(path === "" ? noRef : path);
  }
  if (stripped.startsWith("@")) {
    const at = stripped.lastIndexOf("@");
    return at > 0 ? stripped.slice(0, at) : stripped;
  }
  if (stripped.startsWith(".") || stripped.startsWith("/") || stripped.startsWith("~")) {
    return lastSegment(withoutTrailingSlashes(stripped));
  }
  if (stripped.includes("/")) {
    return lastSegment(withoutTrailingSlashes(withoutRefSuffix(stripped)));
  }
  const at = stripped.indexOf("@");
  return at > 0 ? stripped.slice(0, at) : stripped;
};

/** A local package source is made absolute because the generated `settings.json` lives elsewhere;
 * npm, git and URL sources are identity and stay as written. */
export const absolutePackageSource = (source: string, paths: EnvironmentBasePaths): string => {
  if (source === "~") return normalizePath(paths.homeDir);
  if (source.startsWith("~/")) return normalizePath(joinPath(paths.homeDir, source.slice(2)));
  if (source === "." || source === ".." || source.startsWith("./") || source.startsWith("../")) {
    return normalizePath(joinPath(paths.agentDir, source));
  }
  return source;
};

export const packageEntryOf = (
  item: EnvironmentPackageItem,
  paths: EnvironmentBasePaths,
): string | Readonly<Record<string, unknown>> =>
  typeof item.entry === "string"
    ? absolutePackageSource(item.entry, paths)
    : { ...item.entry, source: absolutePackageSource(item.source, paths) };

export const planPackages = (
  profile: ResolvedHarnessProfile,
  base: EnvironmentBase,
  scopeBase: string | undefined,
): SectionPlan<PackageEntry> => {
  const section = profile.fields.packages;
  const mode = effectiveMode(section);
  const items = base.catalogs.packages;
  const matches = (item: EnvironmentPackageItem, entry: string): boolean =>
    item.name === entry || item.source === entry;
  const resolvePackagePaths = (
    entries: readonly string[],
  ): { readonly paths: ReadonlySet<string>; readonly warnings: readonly HarnessProfileWarning[] } => {
    const paths = new Set<string>();
    const warnings: HarnessProfileWarning[] = [];
    for (const entry of entries.filter(isPackagePathEntry)) {
      const path = resolvePathEntry(entry, scopeBase, base.paths.homeDir);
      if (path === undefined) warnings.push(unresolvedPath("packages", entry, profile.source));
      else paths.add(path);
    }
    return { paths, warnings };
  };
  const includes = resolvePackagePaths(section.include);
  const excludes = resolvePackagePaths(section.exclude);
  const includePaths = includes.paths;
  const excludePaths = excludes.paths;
  const includedNames = section.include
    .filter((entry) => !isPackagePathEntry(entry))
    .filter((entry) => items.some((item) => matches(item, entry)));
  const unknownIncludes = section.include
    .filter((entry) => !isPackagePathEntry(entry))
    .filter((entry) => !items.some((item) => matches(item, entry)))
    .map((entry) =>
      unknownName("packages", entry, "the base settings.json", crossSectionHint("packages", entry, base)),
    );
  const excludedNames = section.exclude
    .filter((entry) => !isPackagePathEntry(entry))
    .filter((entry) => items.some((item) => matches(item, entry)));
  const unknownExcludes = section.exclude
    .filter((entry) => !isPackagePathEntry(entry))
    .filter((entry) => !items.some((item) => matches(item, entry)))
    .map((entry) =>
      unknownName("packages", entry, "the base settings.json", crossSectionHint("packages", entry, base)),
    );
  const included = new Set(items.filter((item) => includedNames.some((name) => matches(item, name))));
  const excluded = new Set(items.filter((item) => excludedNames.some((name) => matches(item, name))));
  const selected = items.filter(
    (item) =>
      !excluded.has(item) &&
      ![...excludePaths].some((path) => absolutePackageSource(item.source, base.paths) === path) &&
      (mode === "all" || included.has(item)),
  );
  // A path in both lists is excluded: exclusion wins, as in every other section.
  const pathEntries = [...includePaths].filter((path) => !excludePaths.has(path));

  return {
    entries: [...selected.map((item) => packageEntryOf(item, base.paths)), ...pathEntries],
    items: [
      ...items.map((item): EnvironmentItem => {
        const isExcluded = excluded.has(item) || (mode === "none" && !included.has(item));
        return {
          name: item.name,
          source: absolutePackageSource(item.source, base.paths),
          state: isExcluded ? "excluded" : "included",
          origin: isExcluded ? "excluded" : included.has(item) ? "included" : "inherited",
          location: "settings",
        };
      }),
      ...pathEntries.map((path): EnvironmentItem => ({
        name: lastSegment(path),
        path,
        state: "included",
        origin: "included",
        location: "file",
      })),
    ],
    warnings: dedupeWarnings([
      ...unknownIncludes,
      ...unknownExcludes,
      ...includes.warnings,
      ...excludes.warnings,
    ]),
  };
};

export const planMcp = (profile: ResolvedHarnessProfile, base: EnvironmentBase): SectionPlan => {
  const section = profile.fields.mcp;
  const mode = effectiveMode(section);
  const items = base.catalogs.mcp;
  const included = new Set(items.filter((item) => section.include.includes(item)));
  const excluded = new Set(items.filter((item) => section.exclude.includes(item)));
  const unknownIncludes = section.include
    .filter((entry) => !items.includes(entry))
    .map((entry) => unknownName("mcp", entry, "the base mcp.json", crossSectionHint("mcp", entry, base)));
  const unknownExcludes = section.exclude
    .filter((entry) => !items.includes(entry))
    .map((entry) => unknownName("mcp", entry, "the base mcp.json", crossSectionHint("mcp", entry, base)));
  const selected = items.filter((item) => !excluded.has(item) && (mode === "all" || included.has(item)));

  return {
    entries: selected,
    items: items.map((item) => {
      const isExcluded = excluded.has(item) || (mode === "none" && !included.has(item));
      return {
        name: item,
        state: isExcluded ? "excluded" : "included",
        origin: isExcluded ? "excluded" : included.has(item) ? "included" : "inherited",
        location: "mcp",
      };
    }),
    warnings: dedupeWarnings([...unknownIncludes, ...unknownExcludes]),
  };
};

export { isPackagePathEntry };
