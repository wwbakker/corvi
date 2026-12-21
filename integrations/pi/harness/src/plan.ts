/** What a resolved profile becomes as a pi agent directory — pure, over a base agent directory
 * already read.
 *
 * The plan is the single answer the launch writes and the Harnesses page shows: the same
 * `EnvironmentGenerationPlan` carries the generated `settings.json`, `mcp.json` and `AGENTS.md`, the
 * shared-state links, and the resolved view (chain, every extension/skill/package/MCP server with
 * its effective state and why, and the warnings). Page and launch cannot disagree because they
 * are one call.
 *
 * Pi 1.6.0 notes the generator encodes:
 *
 * - a generated agent directory discovers neither `<agent-dir>/extensions` nor
 *   `<agent-dir>/skills`; listing a directory or an item adds it;
 * - `~/.agents/skills` is always discovered from HOME, so an agent-directory-only selection
 *   turns it off with `!<home>/.agents/skills/*` and re-adds an included skill with `+<path>`;
 * - `-<absolute path>` removes an exact discovered item, `!<glob>` a set;
 * - `!**` followed by `+path` does not work, so the section is disabled with `!<dir>/*`.
 *
 * The base agent directory contributes what a default Pi start would: the entries under its
 * `extensions/` and `skills/`, the `packages` in its `settings.json`, the servers in its
 * `mcp.json`, and its `AGENTS.md`. Corvi's own extension is added by every profile unless the
 * file excludes it by the name `corvi`.
 *
 * Paths use `/` on purpose: Corvi's server runs on macOS and Linux, and this module stays free of
 * `node:path` so the browser can import the view types.
 */
import type { ResolvedHarnessProfile } from "@corvi/agents/harness-profile-discovery";
import { normalizePath } from "@corvi/agents/paths";
import {
  SHARED_STATE_NAMES,
  type EnvironmentBase,
  type EnvironmentBasePaths,
  type EnvironmentGenerationPlan,
} from "./environmentTypes.ts";
import type { CorviSkill } from "@corvi/agents/skills";
import { absoluteResourcePath, planExtensions, planSkills, planPackages, planMcp } from "./sections.ts";
import { joinPath, effectiveMode, dedupeWarnings } from "./paths.ts";

export { packageNameOf } from "./sections.ts";
export {
  CORVI_EXTENSION_NAME,
  SHARED_STATE_NAMES,
  type EnvironmentBase,
  type EnvironmentBasePaths,
  type EnvironmentCatalogs,
  type EnvironmentDirectoryItem,
  type EnvironmentGenerationPlan,
  type EnvironmentPackageItem,
  type EnvironmentSharedState,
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
  /** Every Corvi skill the pane could get; the profile's skills section picks from them. */
  readonly corviSkills?: readonly CorviSkill[];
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
  const skills = planSkills(profile, base, input.scopeBase, input.corviSkills);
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
