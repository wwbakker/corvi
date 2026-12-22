import { expect, test } from "bun:test";
import { settingsFor } from "@corvi/configuration/settings";
import { linkClickOf } from "@corvi/contracts/config";
import { extensionEnabled, extensionsFor } from "@corvi/configuration/workspaces";
import type { Config, SettingsOverrides, Workspace } from "@corvi/configuration/config";
import { ENV_OVERRIDES } from "../src/settings/server/legacySettings.ts";

/**
 * The one precedence chain, over every setting key and at both scopes: an environment variable
 * wins at every scope, then the workspace's value, then the global one, then the default (which
 * the resolved config already carries). The table drives `settingsFor`, which is what every
 * reader goes through; the chain's own four levels are `resolveSetting`'s, exercised here
 * through the same calls.
 *
 * The one exception to the chain is a `secret` setting, whose `env` is a fallback rather than an
 * override: a stored token beats it. That rule lives with the reader that owns the credential —
 * `apps/server/test/jira.flows.test.ts` ("a workspace that names its own token variable…") is where it is
 * proved.
 */

const globalConfig: Config = {
  changesRoot: "/global/changes",
  archiveRoot: "/global/archive",
  repositoriesDirectory: "/global/repos",
  notificationSound: true,
  notifications: {},
  contextMenu: true,
  terminalLinkClick: "tab",
  pageLinkClick: "external",
  planTemplate: "global template",
  defaultWorkflow: "",
  harnessProfileDefaults: { user: "workspace:review", subagents: "workspace:worker" },
  orchestratorMaxActive: 3,
  orchestratorCooldownSeconds: 60,
  orchestratorHarnessProfile: "",
  worktreeCopy: [".global"],
  extensions: ["jira"],
  extensionSettings: { jira: { project: "GLOBAL" } },
  env: { GH_CONFIG_DIR: "/global/gh", GIT_AUTHOR_NAME: "Global" },
  devices: [],
  remoteAccess: { enabled: false, port: 4110 },
  disabledHarnesses: [],
  runner: {},
  pools: [{ name: "host", target: {}, active: 1, total: 2 }],
  poolCooldownSeconds: 60,
  containerVariables: {},
  workspaces: [],
};

const workspaceOf = (settings: SettingsOverrides | undefined): Workspace => ({
  id: "ws",
  name: "Ws",
  settings,
});

/** Every scalar or list setting: what the workspace says wins, and what it does not say
 * inherits the global level. */
const leafCases: {
  key: keyof SettingsOverrides;
  global: SettingsOverrides[keyof SettingsOverrides];
  own: SettingsOverrides[keyof SettingsOverrides];
}[] = [
  { key: "changesRoot", global: "/global/changes", own: "/ws/changes" },
  { key: "archiveRoot", global: "/global/archive", own: "/ws/archive" },
  { key: "repositoriesDirectory", global: "/global/repos", own: "/ws/repos" },
  { key: "notificationSound", global: true, own: false },
  { key: "contextMenu", global: true, own: false },
  { key: "terminalLinkClick", global: "tab", own: "none" },
  { key: "pageLinkClick", global: "external", own: "tab" },
  { key: "planTemplate", global: "global template", own: "ws template" },
  { key: "worktreeCopy", global: [".global"], own: [".ws"] },
  { key: "orchestratorMaxActive", global: 3, own: 1 },
  // Zero is a value, not silence: a workspace that turns the cooldown off beats the global 60.
  { key: "orchestratorCooldownSeconds", global: 60, own: 0 },
  { key: "orchestratorHarnessProfile", global: "", own: "workspace:opus" },
  // A whole list: a workspace that lifts the limits says so with an empty one.
  { key: "pools", global: [{ name: "host", target: {}, active: 1, total: 2 }], own: [] },
  { key: "poolCooldownSeconds", global: 60, own: 0 },
];

for (const { key, global, own } of leafCases) {
  test(`${key}: the workspace's value wins, and silence inherits the global one`, () => {
    // The suite's own environment overrides some of these keys by design (CORVI_ROOT and
    // friends); with one set, the variable wins at every scope and this case would be testing
    // that instead. Put it aside for the duration.
    const variable = ENV_OVERRIDES[key];
    const before = variable ? process.env[variable] : undefined;
    if (variable) delete process.env[variable];
    try {
      // The workspace overrides it…
      const overridden = settingsFor(globalConfig, workspaceOf({ [key]: own }), ENV_OVERRIDES);
      expect<unknown>(overridden[key]).toEqual(own);
      // …and a workspace that says nothing gets the global level's answer.
      const inherited = settingsFor(globalConfig, workspaceOf({}), ENV_OVERRIDES);
      expect<unknown>(inherited[key]).toEqual(global);
      // The global scope is the same shape without a workspace in the way.
      expect<unknown>(settingsFor(globalConfig, undefined, ENV_OVERRIDES)[key]).toEqual(global);
    } finally {
      if (variable && before !== undefined) process.env[variable] = before;
    }
  });
}

test("an environment variable wins at every scope, and locks the field everywhere", () => {
  // The four keys the app names a variable for (ENV_OVERRIDES); the chain reads whatever names
  // it is handed, so this is the rule for every one of them.
  const withEnv: [keyof SettingsOverrides, string, string][] = [
    ["changesRoot", ENV_OVERRIDES.changesRoot!, "/env/changes"],
    ["archiveRoot", ENV_OVERRIDES.archiveRoot!, "/env/archive"],
    ["repositoriesDirectory", ENV_OVERRIDES.repositoriesDirectory!, "/env/repos"],
    ["worktreeCopy", ENV_OVERRIDES.worktreeCopy!, ".env1,.env2"],
  ];
  for (const [key, variable, raw] of withEnv) {
    const before = process.env[variable];
    process.env[variable] = raw;
    try {
      const expected = key === "worktreeCopy" ? [".env1", ".env2"] : raw;
      // Over a workspace that speaks…
      expect(settingsFor(globalConfig, workspaceOf({ [key]: ".ws" as never }), ENV_OVERRIDES)[key]).toEqual(
        expected,
      );
      // …and over the global level.
      expect(settingsFor(globalConfig, undefined, ENV_OVERRIDES)[key]).toEqual(expected);
    } finally {
      if (before === undefined) delete process.env[variable];
      else process.env[variable] = before;
    }
  }
});

test("harness defaults merge per kind: a workspace naming one keeps the other's global value", () => {
  const applied = settingsFor(
    globalConfig,
    workspaceOf({ harnessProfileDefaults: { user: "workspace:review" } }),
    ENV_OVERRIDES,
  );
  expect(applied.harnessProfileDefaults).toEqual({
    user: "workspace:review",
    subagents: "workspace:worker",
  });
  expect(settingsFor(globalConfig, workspaceOf({}), ENV_OVERRIDES).harnessProfileDefaults).toEqual(
    globalConfig.harnessProfileDefaults,
  );
});

test("the record-shaped settings resolve per key: the workspace's entries win, the rest inherit", () => {
  const applied = settingsFor(
    globalConfig,
    workspaceOf({ env: { GH_CONFIG_DIR: "/ws/gh" }, extensionSettings: { jira: { project: "WS" } } }),
    ENV_OVERRIDES,
  );
  // One key overridden, the other inherited — overriding one entry never clears the rest.
  expect(applied.env).toEqual({ GH_CONFIG_DIR: "/ws/gh", GIT_AUTHOR_NAME: "Global" });
  expect(applied.extensionSettings).toEqual({ jira: { project: "WS" } });

  // A workspace silent about them inherits both, whole.
  const inherited = settingsFor(globalConfig, workspaceOf({}), ENV_OVERRIDES);
  expect(inherited.env).toEqual(globalConfig.env);
  expect(inherited.extensionSettings).toEqual({ jira: { project: "GLOBAL" } });
});

test("the extensions list resolves down the same chain: the workspace's, the global's, all", () => {
  const listed = workspaceOf({ extensions: ["github"] });
  expect(settingsFor(globalConfig, listed, ENV_OVERRIDES).extensions).toEqual(["github"]);
  expect(settingsFor(globalConfig, workspaceOf({}), ENV_OVERRIDES).extensions).toEqual(["jira"]);
  // An empty list is a decision — none of them — where an absent one inherits.
  expect(settingsFor(globalConfig, workspaceOf({ extensions: [] }), ENV_OVERRIDES).extensions).toEqual([]);
  expect(
    settingsFor({ ...globalConfig, extensions: undefined }, undefined, ENV_OVERRIDES).extensions,
  ).toBeUndefined();

  // The enablement rule every surface asks: no list at all means every extension.
  expect(extensionEnabled(globalConfig, workspaceOf({}), "jira")).toBe(true);
  expect(extensionEnabled(globalConfig, workspaceOf({}), "github")).toBe(false);
  expect(extensionEnabled(globalConfig, workspaceOf({ extensions: ["github"] }), "github")).toBe(true);
  expect(extensionEnabled({ ...globalConfig, extensions: undefined }, workspaceOf({}), "anything")).toBe(
    true,
  );
  expect(extensionsFor(globalConfig, workspaceOf({}))).toEqual(["jira"]);
});

test("the harnesses turned off resolve as the extensions list does: a workspace's list replaces Global's", () => {
  const global = { ...globalConfig, disabledHarnesses: ["opencode"] };
  expect(settingsFor(global, workspaceOf({}), ENV_OVERRIDES).disabledHarnesses).toEqual(["opencode"]);
  // A workspace can turn one off for itself, or turn Global's back on.
  expect(
    settingsFor(global, workspaceOf({ disabledHarnesses: ["claude"] }), ENV_OVERRIDES).disabledHarnesses,
  ).toEqual(["claude"]);
  expect(
    settingsFor(global, workspaceOf({ disabledHarnesses: [] }), ENV_OVERRIDES).disabledHarnesses,
  ).toEqual([]);
  // An id is trimmed, and a blank one is no harness.
  expect(
    settingsFor(global, workspaceOf({ disabledHarnesses: [" claude "] }), ENV_OVERRIDES).disabledHarnesses,
  ).toEqual(["claude"]);
  expect(
    settingsFor(global, workspaceOf({ disabledHarnesses: [" ", "pi"] }), ENV_OVERRIDES).disabledHarnesses,
  ).toEqual(["pi"]);
});

test("orchestratorMaxOpen is no limit unless a level sets one, and the workspace's cap wins", () => {
  expect(settingsFor(globalConfig, workspaceOf({}), ENV_OVERRIDES)).not.toHaveProperty("orchestratorMaxOpen");
  const capped = { ...globalConfig, orchestratorMaxOpen: 5 };
  expect(settingsFor(capped, workspaceOf({}), ENV_OVERRIDES).orchestratorMaxOpen).toBe(5);
  expect(
    settingsFor(capped, workspaceOf({ orchestratorMaxOpen: 2 }), ENV_OVERRIDES).orchestratorMaxOpen,
  ).toBe(2);
  // A cleared value (null) is silence: the global cap applies.
  expect(
    settingsFor(capped, workspaceOf({ orchestratorMaxOpen: null }), ENV_OVERRIDES).orchestratorMaxOpen,
  ).toBe(5);
});

test("an empty or blank orchestrator harness profile is silence, and the global one applies", () => {
  const named = { ...globalConfig, orchestratorHarnessProfile: "workspace:everyday" };
  for (const blank of ["", "   "]) {
    expect(
      settingsFor(named, workspaceOf({ orchestratorHarnessProfile: blank }), ENV_OVERRIDES)
        .orchestratorHarnessProfile,
    ).toBe("workspace:everyday");
  }
  expect(
    settingsFor(named, workspaceOf({ orchestratorHarnessProfile: " workspace:opus " }), ENV_OVERRIDES)
      .orchestratorHarnessProfile,
  ).toBe("workspace:opus");
});

test("a link click Corvi does not know reads as not set in a workspace, and as the default globally", () => {
  const settings = settingsFor(
    globalConfig,
    workspaceOf({ terminalLinkClick: "sideways", pageLinkClick: "none" }),
    ENV_OVERRIDES,
  );
  expect(settings.terminalLinkClick).toBe("tab");
  expect(settings.pageLinkClick).toBe("none");
  expect(linkClickOf("sideways")).toBe("tab");
  expect(linkClickOf(undefined)).toBe("tab");
  expect(linkClickOf("external")).toBe("external");
});
