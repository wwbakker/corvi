import { describe, expect, test } from "bun:test";

import type {
  HarnessProfileSection,
  HarnessProfileSkillsSection,
} from "@corvi/agents/harness-profile-fields";
import type { CorviSkill } from "@corvi/agents/skills";
import {
  generatedEnvironmentDir,
  harnessProfileScopeRoot,
  resolveOverlayPaths,
} from "@corvi/agents/environment-generation";
import {
  CORVI_EXTENSION_NAME,
  packageNameOf,
  planEnvironment,
  type EnvironmentBase,
  type EnvironmentGenerationPlan,
} from "../src/plan.ts";
import type { ResolvedHarnessProfile } from "@corvi/agents/harness-profile-discovery";

const section = (partial: Partial<HarnessProfileSection> = {}): HarnessProfileSection => ({
  include: [],
  exclude: [],
  ...partial,
});

const harnessProfileOf = (overrides: {
  readonly key?: string;
  readonly id?: string;
  readonly source?: ResolvedHarnessProfile["source"];
  readonly origin?: string;
  readonly harness?: ResolvedHarnessProfile["harness"];
  readonly fields?: Partial<ResolvedHarnessProfile["fields"]>;
}): ResolvedHarnessProfile => {
  const id = overrides.id ?? "review";
  const source = overrides.source ?? "workspace";
  const key = overrides.key ?? `${source}:${id}`;
  return {
    key,
    id,
    label: "Review",
    source,
    ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
    harness: overrides.harness ?? "pi",
    fields: {
      extensions: section(),
      skills: section(),
      packages: section(),
      mcp: section(),
      ...overrides.fields,
    },
    chain: [{ key, id, label: "Review", source }],
    warnings: [],
  };
};

const BASE: EnvironmentBase = {
  paths: {
    agentDir: "/home/u/.pi/agent",
    extensionsDir: "/home/u/.pi/agent/extensions",
    skillsDir: "/home/u/.pi/agent/skills",
    homeDir: "/home/u",
    homeSkillsDir: "/home/u/.agents/skills",
    corviExtension: "/repo/integrations/pi/src",
  },
  present: { extensionsDir: true, skillsDir: true },
  settings: {
    theme: "dark",
    prompts: ["./prompts/review.md", "!./prompts/old.md", "npm:ignored"],
    themes: ["/absolute/theme.json"],
  },
  mcp: { mcpServers: { docs: { url: "https://docs" }, noise: { command: "noise" } } },
  agentsMd: "base rules",
  catalogs: {
    extensions: [
      { name: "footer", path: "/home/u/.pi/agent/extensions/footer/index.ts", location: "extensions" },
      { name: "noisy", path: "/home/u/.pi/agent/extensions/noisy.ts", location: "extensions" },
    ],
    skills: [
      { name: "mine", path: "/home/u/.pi/agent/skills/mine", location: "skills" },
      { name: "spiega", path: "/home/u/.agents/skills/spiega", location: "agents-skills" },
    ],
    packages: [
      { name: "footer-pkg", source: "npm:footer-pkg@1.2.0", entry: "npm:footer-pkg@1.2.0" },
      { name: "tools", source: "./tools", entry: "./tools" },
      {
        name: "@scope/thing",
        source: "npm:@scope/thing@2",
        entry: { source: "npm:@scope/thing@2", extensions: ["x"] },
      },
    ],
    mcp: ["docs", "noise"],
  },
};

const plan = (
  harness: ResolvedHarnessProfile,
  overrides: { readonly base?: EnvironmentBase; readonly scopeBase?: string } = {},
): EnvironmentGenerationPlan =>
  planEnvironment({
    harnessProfile: harness,
    dir: "/state/harnesses/change/workspace/review",
    base: overrides.base ?? BASE,
    ...(overrides.scopeBase === undefined ? {} : { scopeBase: overrides.scopeBase }),
  });

const settingsOf = (planned: EnvironmentGenerationPlan): Record<string, unknown> =>
  JSON.parse(planned.settingsJson) as Record<string, unknown>;

test("mode all inherits the base directories, packages and MCP servers, and adds Corvi", () => {
  const planned = plan(harnessProfileOf({}));
  const settings = settingsOf(planned);
  expect(settings["theme"]).toBe("dark");
  expect(settings["prompts"]).toEqual([
    "/home/u/.pi/agent/prompts/review.md",
    "!/home/u/.pi/agent/prompts/old.md",
    "/home/u/.pi/agent/npm:ignored",
  ]);
  expect(settings["themes"]).toEqual(["/absolute/theme.json"]);
  expect(settings["extensions"]).toEqual(["/home/u/.pi/agent/extensions", "/repo/integrations/pi/src"]);
  expect(settings["skills"]).toEqual(["/home/u/.pi/agent/skills"]);
  expect(settings["packages"]).toEqual([
    "npm:footer-pkg@1.2.0",
    "/home/u/.pi/agent/tools",
    { source: "npm:@scope/thing@2", extensions: ["x"] },
  ]);
  expect(JSON.parse(planned.mcpJson)).toEqual({
    mcpServers: { docs: { url: "https://docs" }, noise: { command: "noise" } },
  });
  expect(planned.agentsMd).toBe("base rules");

  const extensions = planned.view.sections.extensions;
  expect(extensions.mode).toBe("all");
  expect(extensions.items.map((item) => [item.name, item.state, item.origin])).toEqual([
    ["footer", "included", "inherited"],
    ["noisy", "included", "inherited"],
    [CORVI_EXTENSION_NAME, "included", "added-by-corvi"],
  ]);
  expect(extensions.items.at(-1)?.byCorvi).toBe(true);
  expect(planned.view.sections.skills.items.map((item) => item.location)).toEqual([
    "skills",
    "agents-skills",
  ]);
});

test("the state files Pi writes are planned as state files, the user's own files as files", () => {
  const kinds = new Map(plan(harnessProfileOf({})).sharedState.map((state) => [state.name, state.kind]));
  for (const name of ["auth.json", "mcp-auth.json", "models-store.json", "trust.json"]) {
    expect(kinds.get(name)).toBe("state-file");
  }
  for (const name of ["models.json", "keybindings.json", "SYSTEM.md", "APPEND_SYSTEM.md"]) {
    expect(kinds.get(name)).toBe("file");
  }
  expect(kinds.get("sessions")).toBe("directory");
});

test("base settings resource entries are inherited, and builtin entries survive mode none", () => {
  const base: EnvironmentBase = {
    ...BASE,
    settings: {
      ...BASE.settings,
      extensions: ["-builtin:llama.cpp", "./extra.ts"],
      skills: ["./shared-skill"],
    },
  };
  const all = plan(harnessProfileOf({}), { base });
  expect(settingsOf(all)["extensions"]).toEqual([
    "/home/u/.pi/agent/extra.ts",
    "-builtin:llama.cpp",
    "/home/u/.pi/agent/extensions",
    "/repo/integrations/pi/src",
  ]);
  expect(settingsOf(all)["skills"]).toEqual(["/home/u/.pi/agent/shared-skill", "/home/u/.pi/agent/skills"]);
  expect(all.view.sections.extensions.items.find((item) => item.name === "builtin:llama.cpp")).toMatchObject({
    state: "excluded",
    location: "builtin",
  });

  const none = plan(
    harnessProfileOf({
      fields: { extensions: section({ mode: "none" }), skills: section({ mode: "none" }) },
    }),
    { base },
  );
  // Mode none drops the base paths but never a base builtin: entry.
  expect(settingsOf(none)["extensions"]).toEqual(["-builtin:llama.cpp", "/repo/integrations/pi/src"]);
  expect(settingsOf(none)["skills"]).toEqual(["!/home/u/.agents/skills/*"]);
});

test("mode none lists only what is included, plus Corvi and the included home skill", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        extensions: section({ mode: "none" }),
        skills: section({ mode: "none", include: ["spiega"] }),
      },
    }),
  );
  const settings = settingsOf(planned);
  expect(settings["extensions"]).toEqual(["/repo/integrations/pi/src"]);
  expect(settings["skills"]).toEqual(["!/home/u/.agents/skills/*", "+/home/u/.agents/skills/spiega"]);
  const skills = planned.view.sections.skills;
  expect(skills.items.map((item) => [item.name, item.state, item.origin])).toEqual([
    ["mine", "excluded", "excluded"],
    ["spiega", "included", "included"],
  ]);
});

test("excluding a discovered item is shown, and removes it in mode all", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        extensions: section({ exclude: ["noisy"] }),
        skills: section({ exclude: ["spiega", "mine"] }),
        mcp: section({ exclude: ["noise"] }),
      },
    }),
  );
  const settings = settingsOf(planned);
  expect(settings["extensions"]).toEqual([
    "/home/u/.pi/agent/extensions",
    "/repo/integrations/pi/src",
    "-/home/u/.pi/agent/extensions/noisy.ts",
  ]);
  expect(settings["skills"]).toEqual([
    "/home/u/.pi/agent/skills",
    "-/home/u/.pi/agent/skills/mine",
    "-/home/u/.agents/skills/spiega",
  ]);
  expect(JSON.parse(planned.mcpJson)).toEqual({ mcpServers: { docs: { url: "https://docs" } } });
  expect(planned.view.sections.extensions.items.find((item) => item.name === "noisy")?.state).toBe(
    "excluded",
  );
  expect(planned.view.sections.skills.items.map((item) => [item.name, item.origin])).toEqual([
    ["mine", "excluded"],
    ["spiega", "excluded"],
  ]);
});

test("built-in extensions pass through as builtin: names, and an exclusion always applies", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        extensions: section({
          mode: "none",
          include: ["builtin:llama.cpp", "builtin:todo"],
          exclude: ["builtin:todo"],
        }),
      },
    }),
  );
  expect(settingsOf(planned)["extensions"]).toEqual([
    "/repo/integrations/pi/src",
    "+builtin:llama.cpp",
    "-builtin:todo",
  ]);
  expect(planned.view.warnings).toEqual([]);
  expect(
    planned.view.sections.extensions.items
      .filter((item) => item.location === "builtin")
      .map((item) => [item.name, item.state]),
  ).toEqual([
    ["builtin:llama.cpp", "included"],
    ["builtin:todo", "excluded"],
  ]);
});

test("builtin:mcp stays on in Corvi whoever turns it off, and the profile is told", () => {
  // It serves Corvi's own tools (corvi mcp): excluded by the profile, or by the base settings.
  const byProfile = plan(harnessProfileOf({ fields: { extensions: section({ exclude: ["builtin:mcp"] }) } }));
  const base: EnvironmentBase = {
    ...BASE,
    settings: { ...BASE.settings, extensions: ["-builtin:mcp"] },
  };
  const byBase = plan(harnessProfileOf({}), { base });
  for (const planned of [byProfile, byBase]) {
    const entries = settingsOf(planned)["extensions"] as string[];
    expect(entries).toContain("+builtin:mcp");
    expect(entries).not.toContain("-builtin:mcp");
    expect(planned.view.sections.extensions.items.find((item) => item.name === "builtin:mcp")).toMatchObject({
      state: "included",
      origin: "added-by-corvi",
    });
    expect(planned.view.warnings).toEqual([
      expect.objectContaining({ kind: "kept-by-corvi", section: "extensions", name: "builtin:mcp" }),
    ]);
  }
});

test("builtin:mcp turned back on by the base or the profile is no override and no warning", () => {
  const offThenOn: EnvironmentBase = {
    ...BASE,
    settings: { ...BASE.settings, extensions: ["-builtin:mcp", "+builtin:mcp"] },
  };
  const offInBase: EnvironmentBase = {
    ...BASE,
    settings: { ...BASE.settings, extensions: ["-builtin:mcp"] },
  };
  for (const planned of [
    plan(harnessProfileOf({}), { base: offThenOn }),
    plan(harnessProfileOf({ fields: { extensions: section({ include: ["builtin:mcp"] }) } }), {
      base: offInBase,
    }),
  ]) {
    expect(planned.view.warnings).toEqual([]);
    expect(planned.view.sections.extensions.items.find((item) => item.name === "builtin:mcp")).toMatchObject({
      state: "included",
      origin: "included",
    });
  }
});

test("without Corvi's extension, an exclusion of builtin:mcp simply applies", () => {
  const planned = plan(
    harnessProfileOf({ fields: { extensions: section({ exclude: ["corvi", "builtin:mcp"] }) } }),
  );
  const entries = settingsOf(planned)["extensions"] as string[];
  expect(entries).toContain("-builtin:mcp");
  expect(entries).not.toContain("+builtin:mcp");
  expect(planned.view.warnings).toEqual([]);
});

test("a harness can exclude Corvi's extension, and the view says it did", () => {
  const planned = plan(harnessProfileOf({ fields: { extensions: section({ exclude: ["corvi"] }) } }));
  expect(settingsOf(planned)["extensions"]).toEqual(["/home/u/.pi/agent/extensions"]);
  const corvi = planned.view.sections.extensions.items.find((item) => item.byCorvi === true);
  expect(corvi?.state).toBe("excluded");
  expect(corvi?.origin).toBe("excluded");
});

test("an exclusion wins over an include in the same section", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        extensions: section({ mode: "none", include: ["footer"], exclude: ["footer"] }),
        skills: section({ mode: "none", include: ["spiega"], exclude: ["spiega"] }),
      },
    }),
  );
  const settings = settingsOf(planned);
  expect(settings["extensions"]).toEqual(["/repo/integrations/pi/src"]);
  expect(settings["skills"]).toEqual(["!/home/u/.agents/skills/*"]);
  expect(planned.view.sections.skills.items.find((item) => item.name === "spiega")?.state).toBe("excluded");
});

test("model, effort, enabledModels and instructions go into the generated files", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        model: "mistral/deepseek-v4-1-flash-1017",
        effort: "low",
        enabledModels: ["deepseek/flash", "zai/glm-5.3-flash"],
        instructions: "harness rules\n",
      },
    }),
  );
  const settings = settingsOf(planned);
  expect(settings["defaultProvider"]).toBe("mistral");
  expect(settings["defaultModel"]).toBe("deepseek-v4-1-flash-1017");
  expect(settings["defaultThinkingLevel"]).toBe("low");
  expect(settings["enabledModels"]).toEqual(["deepseek/flash", "zai/glm-5.3-flash"]);
  expect(planned.agentsMd).toBe("harness rules\n");
  expect(planned.view.instructions).toEqual({ origin: "profile", text: "harness rules\n" });
  expect(planned.view.model).toEqual({ provider: "mistral", id: "deepseek-v4-1-flash-1017" });
});

test("instructions: absent inherits the base, empty replaces it with nothing", () => {
  const inherited = plan(harnessProfileOf({ fields: { instructions: undefined } }));
  expect(inherited.view.instructions.origin).toBe("base");
  expect(inherited.agentsMd).toBe("base rules");

  const empty = plan(harnessProfileOf({ fields: { instructions: "" } }));
  expect(empty.view.instructions).toEqual({ origin: "profile", text: "" });
  expect(empty.agentsMd).toBe("");

  const none = plan(harnessProfileOf({ fields: {} }), {
    base: { ...BASE, agentsMd: undefined },
  });
  expect(none.view.instructions.origin).toBe("none");
  expect(none.agentsMd).toBeUndefined();
});

test("packages and MCP: mode none selects by name, unknown names warn", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        packages: section({ mode: "none", include: ["@scope/thing"] }),
        mcp: section({ mode: "none", include: ["docs"], exclude: ["gone"] }),
      },
    }),
  );
  expect(settingsOf(planned)["packages"]).toEqual([{ source: "npm:@scope/thing@2", extensions: ["x"] }]);
  expect(JSON.parse(planned.mcpJson)).toEqual({ mcpServers: { docs: { url: "https://docs" } } });
  expect(planned.view.warnings.map((warning) => warning.kind === "unknown-name" && warning.name)).toEqual([
    "gone",
  ]);
});

test("unknown include names warn once per section, and paths resolve against the scope root", () => {
  const planned = plan(
    harnessProfileOf({
      source: "repository",
      origin: "orders",
      key: "repository:orders:review",
      fields: {
        extensions: section({ mode: "none", include: ["ghost", "./extensions/local"] }),
        skills: section({ include: ["missing", "../shared-skills"] }),
      },
    }),
    { scopeBase: "/work/orders" },
  );
  const settings = settingsOf(planned);
  expect(settings["extensions"]).toEqual(["/work/orders/extensions/local", "/repo/integrations/pi/src"]);
  expect(settings["skills"]).toEqual(["/home/u/.pi/agent/skills", "/work/shared-skills"]);
  const unknown = planned.view.warnings.filter((warning) => warning.kind === "unknown-name");
  expect(unknown.map((warning) => [warning.section, warning.name])).toEqual([
    ["extensions", "ghost"],
    ["skills", "missing"],
  ]);
  const file = planned.view.sections.extensions.items.find((item) => item.location === "file");
  expect(file?.path).toBe("/work/orders/extensions/local");
});

test("an unknown name from another section says where it belongs", () => {
  const planned = plan(
    harnessProfileOf({
      fields: {
        extensions: section({ mode: "none", include: ["spiega"] }),
        skills: section({ mode: "none", include: ["ghost"] }),
      },
    }),
  );
  const messages = planned.view.warnings.map((warning) =>
    warning.kind === "unknown-name" ? warning.message : "",
  );
  expect(messages).toContain('"spiega" is a skill, not an extension — list it under skills.include');
  expect(messages).toContain(
    `no skills named "ghost" in the base agent directory, ~/.agents/skills or Corvi's skills`,
  );
});

test("skills include works for a name under ~/.agents/skills in mode none", () => {
  const planned = plan(
    harnessProfileOf({ fields: { skills: section({ mode: "none", include: ["spiega"] }) } }),
  );
  // The auto-discovered home skills are disabled with the glob, then the included one is re-added.
  expect(settingsOf(planned)["skills"]).toEqual([
    "!/home/u/.agents/skills/*",
    "+/home/u/.agents/skills/spiega",
  ]);
  expect(planned.view.sections.skills.items.find((item) => item.name === "spiega")?.state).toBe("included");
});

test("a relative path with no scope root is a warning, not a guess", () => {
  const planned = plan(
    harnessProfileOf({
      source: "builtin",
      key: "builtin:pi",
      fields: { extensions: section({ mode: "none", include: ["./x"] }) },
    }),
  );
  expect(planned.view.warnings.map((warning) => warning.kind)).toEqual(["unresolved-path"]);
  expect(settingsOf(planned)["extensions"]).toEqual(["/repo/integrations/pi/src"]);
});

test("the generated directory has no colons and cannot escape the state tree", () => {
  const dir = generatedEnvironmentDir("/state/", "change:1", {
    source: "repository",
    origin: "orders/api",
    id: "../review",
  });
  expect(dir).toBe("/state/harnesses/change-x3a1/repository/orders-x2fapi/-x2e.-x2freview");
  expect(dir).not.toContain(":");
  expect(dir.startsWith("/state/harnesses/")).toBe(true);
  expect(generatedEnvironmentDir("/state", "c", { source: "builtin", id: "pi" })).toBe(
    "/state/harnesses/c/builtin/pi",
  );
  // Two ids that differ only by punctuation cannot clobber one another.
  expect(generatedEnvironmentDir("/state", "c", { source: "workspace", id: "review env" })).not.toBe(
    generatedEnvironmentDir("/state", "c", { source: "workspace", id: "review-env" }),
  );
});

test("the scope root follows the harness's own scope", () => {
  const roots = {
    workspaces: [{ id: "personal", dir: "/config/workspaces/personal" }],
    repositories: [{ name: "orders", dir: "/work/orders" }],
  };
  expect(harnessProfileScopeRoot({ source: "workspace", origin: "personal" }, roots)).toBe(
    "/config/workspaces/personal",
  );
  expect(harnessProfileScopeRoot({ source: "repository", origin: "orders" }, roots)).toBe("/work/orders");
  expect(harnessProfileScopeRoot({ source: "builtin", origin: undefined }, roots)).toBeUndefined();
});

test("package path entries resolve relative to the file and are added", () => {
  const planned = plan(
    harnessProfileOf({
      source: "repository",
      origin: "orders",
      key: "repository:orders:review",
      fields: { packages: section({ mode: "none", include: ["./local-pkg"] }) },
    }),
    { scopeBase: "/work/orders" },
  );
  expect(settingsOf(planned)["packages"]).toEqual(["/work/orders/local-pkg"]);
  expect(planned.view.warnings).toEqual([]);
  const item = planned.view.sections.packages.items.find((entry) => entry.location === "file");
  expect(item?.path).toBe("/work/orders/local-pkg");
});

test("a package path that cannot resolve warns, and an exclusion wins over an include", () => {
  const unresolved = plan(
    harnessProfileOf({ fields: { packages: section({ mode: "none", include: ["./pkg"] }) } }),
  );
  expect(unresolved.view.warnings.map((warning) => warning.kind)).toEqual(["unresolved-path"]);

  const excluded = plan(
    harnessProfileOf({
      source: "repository",
      origin: "orders",
      key: "repository:orders:review",
      fields: {
        packages: section({ mode: "none", include: ["./pkg"], exclude: ["./pkg"] }),
      },
    }),
    { scopeBase: "/work/orders" },
  );
  expect(settingsOf(excluded)["packages"]).toEqual([]);
  expect(excluded.view.warnings).toEqual([]);
});

test("a profile overlay's relative paths resolve against the profile file's scope", () => {
  const overlay = resolveOverlayPaths(
    {
      extensions: { include: ["src/ext.ts"], exclude: [] },
      skills: { include: ["./skills/x"], exclude: [] },
      packages: { include: ["./pkg"], exclude: [] },
      mcp: { include: [], exclude: [] },
    },
    "/work/orders",
    "/home/u",
  );
  expect(overlay.extensions.include).toEqual(["/work/orders/src/ext.ts"]);
  expect(overlay.skills.include).toEqual(["/work/orders/skills/x"]);
  expect(overlay.packages.include).toEqual(["/work/orders/pkg"]);
});

test("package names come from the source, not its version or ref", () => {
  expect(packageNameOf("npm:pi-footer-wessel")).toBe("pi-footer-wessel");
  expect(packageNameOf("npm:pi-footer-wessel@1.2.3")).toBe("pi-footer-wessel");
  expect(packageNameOf("npm:@scope/thing@2")).toBe("@scope/thing");
  expect(packageNameOf("git:github.com/example/pi-tools@v1")).toBe("pi-tools");
  expect(packageNameOf("https://github.com/example/pi-tools")).toBe("pi-tools");
  expect(packageNameOf("./tools")).toBe("tools");
});

describe("Corvi's skills, by the skills section's mode", () => {
  const corviSkills: readonly CorviSkill[] = [
    {
      key: "workspace:skills/review",
      id: "skills/review",
      name: "review",
      description: "Reviews.",
      source: "workspace",
      origin: "personal",
      path: "/config/workspaces/personal/skills/review",
    },
    {
      key: "repository:api:deploy",
      id: "deploy",
      name: "deploy",
      description: "Deploys.",
      source: "repository",
      origin: "api",
      path: "/work/api/.corvi/deploy",
    },
  ];
  const skillsOf = (skills: Partial<HarnessProfileSkillsSection>, scopeBase?: string): readonly unknown[] => {
    const planned = planEnvironment({
      harnessProfile: harnessProfileOf({ fields: { skills: { include: [], exclude: [], ...skills } } }),
      dir: "/state/harnesses/change/workspace/review",
      base: BASE,
      corviSkills,
      ...(scopeBase === undefined ? {} : { scopeBase }),
    });
    return settingsOf(planned)["skills"] as readonly unknown[];
  };
  const REVIEW = "/config/workspaces/personal/skills/review";
  const DEPLOY = "/work/api/.corvi/deploy";

  test("all: pi's own and Corvi's", () => {
    expect(skillsOf({})).toEqual(["/home/u/.pi/agent/skills", REVIEW, DEPLOY]);
    expect(skillsOf({ mode: "all" })).toEqual(["/home/u/.pi/agent/skills", REVIEW, DEPLOY]);
  });

  test("harness: pi's own only", () => {
    expect(skillsOf({ mode: "harness" })).toEqual(["/home/u/.pi/agent/skills"]);
  });

  test("corvi: Corvi's only, pi's own turned off", () => {
    expect(skillsOf({ mode: "corvi" })).toEqual(["!/home/u/.agents/skills/*", REVIEW, DEPLOY]);
  });

  test("none: neither", () => {
    expect(skillsOf({ mode: "none" })).toEqual(["!/home/u/.agents/skills/*"]);
  });

  test("include adds one back from a source that is off, of either kind", () => {
    expect(skillsOf({ mode: "none", include: ["review", "spiega"] })).toEqual([
      "!/home/u/.agents/skills/*",
      "+/home/u/.agents/skills/spiega",
      REVIEW,
    ]);
    expect(skillsOf({ mode: "harness", include: ["deploy"] })).toEqual(["/home/u/.pi/agent/skills", DEPLOY]);
  });

  test("exclude takes one out of a source that is on, of either kind", () => {
    expect(skillsOf({ exclude: ["deploy", "mine"] })).toEqual([
      "/home/u/.pi/agent/skills",
      "-/home/u/.pi/agent/skills/mine",
      REVIEW,
    ]);
    expect(skillsOf({ mode: "corvi", exclude: [REVIEW] })).toEqual(["!/home/u/.agents/skills/*", DEPLOY]);
  });

  test("a path entry relative to the profile's folder names Corvi's skills as their path does", () => {
    const scope = "/config/workspaces/personal";
    expect(skillsOf({ mode: "none", include: ["./skills/review"] }, scope)).toEqual([
      "!/home/u/.agents/skills/*",
      REVIEW,
    ]);
    // Not dropped from pi as a path of its own: it was never pi's.
    expect(skillsOf({ exclude: ["./skills/review"] }, scope)).toEqual(["/home/u/.pi/agent/skills", DEPLOY]);
    expect(skillsOf({ exclude: ["./skills"] }, scope)).toEqual(["/home/u/.pi/agent/skills", DEPLOY]);
    expect(skillsOf({ mode: "none", include: [REVIEW] })).toEqual(["!/home/u/.agents/skills/*", REVIEW]);
    // A folder holding only Corvi's skills is no item of pi's own in the view.
    const planned = planEnvironment({
      harnessProfile: harnessProfileOf({
        fields: { skills: { mode: "none", include: ["./skills"], exclude: [] } },
      }),
      dir: "/state/harnesses/change/workspace/review",
      base: BASE,
      corviSkills,
      scopeBase: scope,
    });
    expect(planned.view.sections.skills.items.filter((item) => item.location === "file")).toEqual([]);
  });

  test("the view lists Corvi's skills with where they come from, and a Corvi name is no unknown name", () => {
    const planned = planEnvironment({
      harnessProfile: harnessProfileOf({
        fields: { skills: { mode: "harness", include: ["review"], exclude: [] } },
      }),
      dir: "/state/harnesses/change/workspace/review",
      base: BASE,
      corviSkills,
    });
    const corvi = planned.view.sections.skills.items.filter((item) => item.location === "corvi-skills");
    expect(corvi.map((item) => [item.name, item.state, item.origin, item.source])).toEqual([
      ["review", "included", "included", "workspace:skills/review"],
      ["deploy", "excluded", "excluded", "repository:api:deploy"],
    ]);
    expect(planned.view.sections.skills.mode).toBe("harness");
    expect(planned.view.warnings).toEqual([]);
  });
});
