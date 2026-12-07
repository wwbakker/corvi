/** Pi environment planning over a base agent directory and resolved harness profile. */
import type { HarnessProfileFields, HarnessProfileSection } from "./harnessProfileFields.ts";
import type { ResolvedHarnessProfile } from "./harnessProfileDiscovery.ts";
import {
  SHARED_STATE_NAMES,
  type EnvironmentBase,
  type EnvironmentBasePaths,
  type EnvironmentGenerationPlan,
} from "./environmentTypes.ts";
import {
  absoluteResourcePath,
  planExtensions,
  planSkills,
  isPackagePathEntry,
  planPackages,
  planMcp,
} from "./pi/sections.ts";
import { normalizePath } from "./paths.ts";
import { joinPath, isPathEntry, resolvePathEntry, effectiveMode, dedupeWarnings } from "./pi/paths.ts";

export { environmentStateDir, generatedEnvironmentDir } from "./pi/paths.ts";
export { packageNameOf } from "./pi/sections.ts";

export {
  CORVI_EXTENSION_NAME,
  EnvironmentGenerationError,
  SHARED_STATE_NAMES,
  harnessProfileScopeRoot,
  type EnvironmentBase,
  type EnvironmentBasePaths,
  type EnvironmentCatalogs,
  type EnvironmentDirectoryItem,
  type EnvironmentGenerationOperation,
  type EnvironmentGenerationPlan,
  type EnvironmentItem,
  type EnvironmentItemLocation,
  type EnvironmentItemOrigin,
  type EnvironmentItemState,
  type EnvironmentPackageItem,
  type EnvironmentSection,
  type EnvironmentSharedState,
  type EnvironmentView,
  type HarnessProfileScopeRoots,
} from "./environmentTypes.ts";

// --- The plan --------------------------------------------------------------------------------

const splitModel = (model: string): { readonly provider?: string; readonly id: string } => {
  const slash = model.indexOf("/");
  return slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : { id: model };
};

const mcpServersOf = (mcp: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const servers = mcp["mcpServers"];
  return typeof servers === "object" && servers !== null && !Array.isArray(servers)
    ? (servers as Readonly<Record<string, unknown>>)
    : {};
};

export type PlanEnvironmentInput = {
  readonly harnessProfile: ResolvedHarnessProfile;
  readonly dir: string;
  /** The file's scope root for relative `include`/`exclude` paths. */
  readonly scopeBase?: string;
  readonly base: EnvironmentBase;
};

/** Plan the generated agent directory and its resolved view. Pure: the same inputs always answer
 * the same settings, files and view, which is what keeps the page and the launch in agreement. */
/** Resource lists copied from the base settings (`prompts`, `themes`) keep their meaning: their
 * relative paths resolved from the base agent directory, not from the generated one. */
const absoluteResourceList = (value: unknown, base: EnvironmentBasePaths): unknown =>
  Array.isArray(value)
    ? value.map((entry) => (typeof entry === "string" ? absoluteResourcePath(entry, base) : entry))
    : value;

export const planEnvironment = (input: PlanEnvironmentInput): EnvironmentGenerationPlan => {
  const { harnessProfile: profile, base, dir } = input;
  const extensions = planExtensions(profile, base, input.scopeBase);
  const skills = planSkills(profile, base, input.scopeBase);
  const packages = planPackages(profile, base, input.scopeBase);
  const mcp = planMcp(profile, base);

  const settings: Record<string, unknown> = { ...base.settings };
  for (const key of ["prompts", "themes"] as const) {
    if (settings[key] !== undefined) settings[key] = absoluteResourceList(settings[key], base.paths);
  }
  const model = profile.fields.model === undefined ? undefined : splitModel(profile.fields.model);
  if (model !== undefined) {
    if (model.provider !== undefined) settings["defaultProvider"] = model.provider;
    settings["defaultModel"] = model.id;
  }
  if (profile.fields.effort !== undefined) settings["defaultThinkingLevel"] = profile.fields.effort;
  if (profile.fields.enabledModels !== undefined) {
    settings["enabledModels"] = [...profile.fields.enabledModels];
  }
  settings["extensions"] = [...extensions.entries];
  settings["skills"] = [...skills.entries];
  settings["packages"] = [...packages.entries];

  const baseServers = mcpServersOf(base.mcp);
  const selectedServers = Object.fromEntries(mcp.entries.map((name) => [name, baseServers[name]]));
  const mcpJson = { ...base.mcp, mcpServers: selectedServers };

  const instructions =
    profile.fields.instructions !== undefined
      ? { origin: "profile" as const, text: profile.fields.instructions }
      : base.agentsMd !== undefined
        ? { origin: "base" as const, text: base.agentsMd }
        : { origin: "none" as const };

  const warnings = dedupeWarnings([
    ...profile.warnings,
    ...extensions.warnings,
    ...skills.warnings,
    ...packages.warnings,
    ...mcp.warnings,
  ]);

  return {
    dir,
    settingsJson: `${JSON.stringify(settings, null, 2)}\n`,
    mcpJson: `${JSON.stringify(mcpJson, null, 2)}\n`,
    ...(instructions.text === undefined ? {} : { agentsMd: instructions.text }),
    sharedState: [
      ...SHARED_STATE_NAMES.map(({ name, kind }) => ({
        name,
        kind,
        target: normalizePath(joinPath(base.paths.agentDir, name)),
      })),
      // The base's override applies only when the profile leaves instructions to the base.
      ...(instructions.origin === "profile" || base.agentsOverride !== true
        ? []
        : [
            {
              name: "AGENTS.override.md",
              kind: "file" as const,
              target: normalizePath(joinPath(base.paths.agentDir, "AGENTS.override.md")),
            },
          ]),
    ],
    view: {
      key: profile.key,
      id: profile.id,
      label: profile.label,
      source: profile.source,
      ...(profile.sourceLabel === undefined ? {} : { sourceLabel: profile.sourceLabel }),
      harness: profile.harness,
      chain: profile.chain,
      generatedDir: dir,
      ...(model === undefined ? {} : { model }),
      ...(profile.fields.effort === undefined ? {} : { effort: profile.fields.effort }),
      ...(profile.fields.enabledModels === undefined ? {} : { enabledModels: profile.fields.enabledModels }),
      instructions,
      sections: {
        extensions: { mode: effectiveMode(profile.fields.extensions), items: extensions.items },
        skills: { mode: effectiveMode(profile.fields.skills), items: skills.items },
        packages: { mode: effectiveMode(profile.fields.packages), items: packages.items },
        mcp: { mode: effectiveMode(profile.fields.mcp), items: mcp.items },
      },
      warnings,
    },
  };
};

/** Resolve a subagent profile's relative include/exclude paths against the profile file's scope,
 * leaving names alone. The merged profile keeps its own paths relative to the profile file. */
export const resolveOverlayPaths = (
  fields: HarnessProfileFields,
  scopeBase: string | undefined,
  homeDir: string,
): HarnessProfileFields => {
  const section = (
    value: HarnessProfileSection,
    pathLike: (entry: string) => boolean,
  ): HarnessProfileSection => ({
    ...(value.mode === undefined ? {} : { mode: value.mode }),
    include: value.include.map((entry) =>
      pathLike(entry) ? (resolvePathEntry(entry, scopeBase, homeDir) ?? entry) : entry,
    ),
    exclude: value.exclude.map((entry) =>
      pathLike(entry) ? (resolvePathEntry(entry, scopeBase, homeDir) ?? entry) : entry,
    ),
  });
  return {
    ...fields,
    extensions: section(fields.extensions, isPathEntry),
    skills: section(fields.skills, isPathEntry),
    packages: section(fields.packages, isPackagePathEntry),
  };
};
