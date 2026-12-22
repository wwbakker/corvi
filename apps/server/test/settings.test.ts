import { test, expect, beforeAll, afterAll, afterEach } from "bun:test";
import { rm, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MASK,
  problems,
  settingsViewSync,
  writeSettings,
  type Settings,
} from "../src/settings/server/index.ts";
import { runtimeConfig, reloadConfigSync, type Config } from "../src/workspace/server/index.ts";
import {
  ConfigFile,
  DEFAULT_ORCHESTRATOR_COOLDOWN_SECONDS,
  DEFAULT_ORCHESTRATOR_MAX_ACTIVE,
} from "@corvi/contracts/config";
import { Effect } from "effect";
import { TOOLING } from "../src/capabilities/os.ts";
import { watchConfigFile } from "../src/settings/server/configWatch.ts";
import { configFileSignature, updateConfigFile } from "../src/workspace/server/index.ts";
import { captureErrors, runEffect, testTempDir, waitFor, withEnv } from "./helpers.ts";
/**
 * The settings page writes the file the whole program reads, so the two things worth testing are
 * that a bad value never reaches it and that a good one takes effect without a restart. The
 * validation is on the server because the file is hand-editable too: rules in the browser only
 * would be rules that half the ways in ignore.
 */
let tmp: string;
let file: string;
const originalConfig = process.env.CORVI_CONFIG;
// Other test files point CORVI_ROOT at their own temporary directory, and the environment beats
// the file by design — with it set, a written changesRoot would correctly have no effect and
// this file would be testing the override instead.
const originalRoot = process.env.CORVI_ROOT;
beforeAll(async () => {
  tmp = await testTempDir("settings");
  file = join(tmp, "runtimeConfig().json");
  process.env.CORVI_CONFIG = file;
  delete process.env.CORVI_ROOT;
  reloadConfigSync();
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
  if (originalConfig === undefined) delete process.env.CORVI_CONFIG;
  else process.env.CORVI_CONFIG = originalConfig;
  if (originalRoot !== undefined) process.env.CORVI_ROOT = originalRoot;
  // Other tests share this process, and a config left pointing at a deleted file is a test that
  // fails somewhere else for a reason nobody can see.
  reloadConfigSync();
});
afterEach(() => {
  delete process.env.CORVI_WORKTREE_COPY;
});
test("what cannot be written", () => {
  expect(problems({ changesRoot: "changes" })).toEqual(["changesRoot must be an absolute path"]);
  // `~` is a path the program can resolve, so it is one the page may offer.
  expect(problems({ changesRoot: "~/changes" })).toEqual([]);
  // The repositories directory is a path like any other: the browser is unbounded, so nothing
  // bounds it, but a relative one still has nowhere to start.
  expect(problems({ repositoriesDirectory: "Repos" })).toEqual([
    "repositoriesDirectory must be an absolute path",
  ]);
  expect(problems({ repositoriesDirectory: "~/Repos" })).toEqual([]);
  expect(problems({ workspaces: [{ id: "a b", name: "Spaces" }] })).toEqual([
    'workspace id "a b" must be a word',
  ]);
  expect(
    problems({
      workspaces: [
        { id: "client", name: "Client" },
        { id: "client", name: "Twice" },
      ],
    }),
  ).toEqual(['two workspaces share the id "client"']);
  expect(problems({ workspaces: [{ id: "client", name: "" }] })).toEqual(['workspace "client" has no name']);
  // A directory copied into a worktree is a name next to the code, never a way out of it.
  expect(problems({ worktreeCopy: ["../.ssh"] })).toEqual([
    '"../.ssh" is not a directory name next to the code',
  ]);
  expect(problems({ worktreeCopy: [".idea", ".bsp"] })).toEqual([]);
  expect(
    problems({ workspaces: [{ id: "c", name: "C", settings: { env: { "not a name": "x" } } }] }),
  ).toEqual(['C: "not a name" is not an environment variable name']);
  // The global env map follows the same rule, without a workspace's prefix.
  expect(problems({ env: { "not a name": "x" } })).toEqual([
    '"not a name" is not an environment variable name',
  ]);
  // A context's own repositories directory follows the same rule as the global one.
  expect(
    problems({ workspaces: [{ id: "c", name: "C", settings: { repositoriesDirectory: "relative" } }] }),
  ).toEqual(["C: repositoriesDirectory must be an absolute path"]);
  expect(
    problems({ workspaces: [{ id: "c", name: "C", settings: { repositoriesDirectory: "~/Repos/acme" } }] }),
  ).toEqual([]);
});
test("writing takes effect without a restart, and refuses what is wrong", async () => {
  const next: Settings = {
    changesRoot: join(tmp, "changes"),
    worktreeCopy: [".idea"],
    workspaces: [
      { id: "client", name: "Client", settings: { extensionSettings: { jira: { project: "PROJ" } } } },
      { id: "own", name: "My own", settings: { extensions: ["github", "git"] } },
    ],
  };
  await runEffect(writeSettings(next));
  // The object every module imported, not a copy of it: that is what "no restart" means.
  expect(runtimeConfig().changesRoot).toBe(join(tmp, "changes"));
  expect(runtimeConfig().worktreeCopy).toEqual([".idea"]);
  expect(runtimeConfig().workspaces.map((w) => w.id)).toEqual(["client", "own"]);
  // The shapes the page wrote land on the object every module reads, untouched.
  expect(runtimeConfig().workspaces[0]!.settings?.extensionSettings).toEqual({ jira: { project: "PROJ" } });
  expect(runtimeConfig().workspaces[1]!.settings?.extensions).toEqual(["github", "git"]);
  await expect(runEffect(writeSettings({ workspaces: [{ id: "", name: "Nameless" }] }))).rejects.toThrow(
    /no id/,
  );
  // Refused means unchanged, not half written.
  expect(reloadConfigSync().workspaces.map((w) => w.id)).toEqual(["client", "own"]);
});
test("a save clears every setting the page did not send, and keeps what Corvi does not own", async () => {
  // Every setting Corvi knows, set at the global level. Typed as all of them, so a new setting
  // fails to compile here until it is added — and then this test checks it can be cleared.
  const everySetting: Required<Omit<Settings, "devices" | "scriptsAndPromptsSplit">> = {
    changesRoot: join(tmp, "changes"),
    archiveRoot: join(tmp, "archive"),
    repositoriesDirectory: join(tmp, "repositories"),
    notificationSound: false,
    notifications: { "agent.done": "toast" },
    contextMenu: false,
    terminalLinkClick: "external",
    pageLinkClick: "none",
    planTemplate: "# Plan",
    defaultWorkflow: "feature",
    harnessProfileDefaults: { user: "builtin:claude", subagents: "builtin:claude" },
    orchestratorMaxActive: 5,
    orchestratorMaxOpen: 7,
    orchestratorCooldownSeconds: 10,
    orchestratorHarnessProfile: "builtin:claude",
    worktreeCopy: [".idea"],
    extensions: ["git"],
    extensionSettings: { jira: { project: "PROJ" } },
    env: { CORVI_TEST: "1" },
    remoteAccess: { enabled: true, port: 4999 },
    disabledHarnesses: ["opencode"],
    runner: {},
    pools: [{ name: "host", target: { backend: "host" }, active: 1, total: 2 }],
    poolCooldownSeconds: 10,
    containerVariables: { NPM_TOKEN: "x" },
    workspaces: [{ id: "client", name: "Client" }],
  };
  const device = { id: "d1", name: "Laptop", tokenHash: "abc", createdAt: "2026-01-01T00:00:00.000Z" };
  // The fixture covers the schema: no setting is left out of what is cleared.
  const bookkeeping = ["devices", "scriptsAndPromptsSplit"];
  expect(Object.keys(everySetting).sort()).toEqual(
    Object.keys(ConfigFile.fields)
      .filter((key) => !bookkeeping.includes(key))
      .sort(),
  );
  await Bun.write(
    file,
    JSON.stringify({
      ...everySetting,
      devices: [device],
      globalFilesRetired: true,
      scriptsAndPromptsSplit: true,
      typedFilesConverted: true,
      somethingNewer: 1,
    }),
  );
  reloadConfigSync();
  expect(runtimeConfig().orchestratorMaxActive).toBe(5);

  // The page cleared everything: every setting undefined, which the wire drops, and the
  // workspaces an empty list, which it keeps (a write without them leaves them alone).
  const cleared = {
    ...Object.fromEntries(Object.keys(everySetting).map((key) => [key, undefined])),
    workspaces: [],
  };
  await runEffect(writeSettings(JSON.parse(JSON.stringify(cleared)) as Settings));

  const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  // Corvi's own bookkeeping survives, and so do the keys it does not know: a newer version's, and
  // the records of conversions it no longer does. No setting does.
  expect(Object.keys(written).sort()).toEqual([
    "devices",
    "globalFilesRetired",
    "scriptsAndPromptsSplit",
    "somethingNewer",
    "typedFilesConverted",
    "workspaces",
  ]);
  expect(written.workspaces).toEqual([]);
  expect(written.devices).toEqual([device]);
  expect(written.globalFilesRetired).toBe(true);
  // And the settings in effect are the defaults again, without a restart.
  expect(runtimeConfig().orchestratorMaxActive).toBe(DEFAULT_ORCHESTRATOR_MAX_ACTIVE);
  expect(runtimeConfig().notificationSound).toBe(true);
  expect(runtimeConfig().env).toEqual({});
  expect(runtimeConfig().extensions).toBeUndefined();
  expect(runtimeConfig().harnessProfileDefaults).toEqual({});
  expect(runtimeConfig().remoteAccess.enabled).toBe(false);
  expect(runtimeConfig().contextMenu).toBe(true);
  expect(runtimeConfig().terminalLinkClick).toBe("tab");
  expect(runtimeConfig().pageLinkClick).toBe("tab");
  expect(runtimeConfig().planTemplate).toBe("# ");
  expect(runtimeConfig().defaultWorkflow).toBe("");
  expect(runtimeConfig().worktreeCopy).toEqual(TOOLING);
  expect(runtimeConfig().orchestratorMaxOpen).toBeUndefined();
  expect(runtimeConfig().orchestratorCooldownSeconds).toBe(DEFAULT_ORCHESTRATOR_COOLDOWN_SECONDS);
  expect(runtimeConfig().orchestratorHarnessProfile).toBe("");
  expect(runtimeConfig().pools).toEqual([]);
  expect(runtimeConfig().poolCooldownSeconds).toBe(60);
  expect(runtimeConfig().extensionSettings?.jira?.project).toBeUndefined();
  expect(runtimeConfig().changesRoot).not.toBe(join(tmp, "changes"));
  expect(runtimeConfig().archiveRoot).not.toBe(join(tmp, "archive"));
  expect(runtimeConfig().repositoriesDirectory).not.toBe(join(tmp, "repositories"));
});
test("saving the page's draft unchanged loses nothing: no setting, no secret, no token", async () => {
  // The page starts its draft from the view's file — secrets and remote tokens masked, the devices
  // redacted — and sends it back as JSON. A write clears every known key it leaves out, so this
  // round trip is what keeps a save of an untouched page from being a loss.
  const stored = {
    changesRoot: join(tmp, "changes"),
    archiveRoot: join(tmp, "archive"),
    repositoriesDirectory: join(tmp, "repositories"),
    notificationSound: false,
    notifications: { "agent.done": "toast" },
    contextMenu: false,
    terminalLinkClick: "external",
    pageLinkClick: "none",
    planTemplate: "# Plan",
    defaultWorkflow: "feature",
    harnessProfileDefaults: { user: "builtin:claude", subagents: "builtin:claude" },
    orchestratorMaxActive: 5,
    orchestratorMaxOpen: 7,
    orchestratorCooldownSeconds: 10,
    orchestratorHarnessProfile: "builtin:claude",
    worktreeCopy: [".idea"],
    extensions: ["git", "jira"],
    extensionSettings: { jira: { server: "https://x.example", token: "root-secret" } },
    env: { CORVI_TEST: "1" },
    remoteAccess: { enabled: false, port: 4999 },
    disabledHarnesses: ["opencode"],
    workspaces: [
      {
        id: "client",
        name: "Client",
        settings: { extensionSettings: { jira: { token: "client-secret" } } },
      },
      {
        id: "away",
        name: "Away",
        remote: { url: "https://corvi.example", workspace: "main", token: "device-token" },
      },
    ],
    devices: [{ id: "d1", name: "Laptop", tokenHash: "abc", createdAt: "2026-01-01T00:00:00.000Z" }],
    scriptsAndPromptsSplit: true,
    runner: { backend: "container", container: "node" },
    pools: [{ name: "host", target: { backend: "host" }, active: 2, total: 6 }],
    poolCooldownSeconds: 30,
    containerVariables: { NPM_TOKEN: "registry-secret" },
    somethingNewer: 1,
  } satisfies Settings & { somethingNewer: number };
  // Every setting Corvi knows is in it, so a new one is covered here from the day it is added.
  expect(Object.keys(stored).sort()).toEqual([...Object.keys(ConfigFile.fields), "somethingNewer"].sort());
  await Bun.write(file, JSON.stringify(stored));
  reloadConfigSync();

  const draft = JSON.parse(JSON.stringify(settingsViewSync().file)) as Settings;
  // What the page holds is masked: the round trip is not passing because nothing was hidden.
  expect(draft.extensionSettings?.["jira"]?.["token"]).toBe(MASK);
  expect(draft.workspaces?.[1]?.remote?.token).toBe(MASK);
  expect(draft.containerVariables?.["NPM_TOKEN"]).toBe(MASK);
  expect(JSON.stringify(draft)).not.toContain("secret");
  await runEffect(writeSettings(draft));

  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(stored);
  // The tests after this one start from a file with no decisions in it.
  await Bun.write(file, "{}");
  reloadConfigSync();
});
test("a save from the page drops the container profiles an earlier version kept, at both scopes", async () => {
  const old = { node: { image: "node:24", env: { NPM_TOKEN: "old-secret" } } };
  await Bun.write(
    file,
    JSON.stringify({ containers: old, workspaces: [{ id: "w", name: "W", settings: { containers: old } }] }),
  );
  reloadConfigSync();
  const draft = JSON.parse(JSON.stringify(settingsViewSync().file)) as Settings;
  expect(JSON.stringify(draft)).not.toContain("secret");
  await runEffect(writeSettings(draft));
  expect(await readFile(file, "utf8")).not.toContain("containers");
  await Bun.write(file, "{}");
  reloadConfigSync();
});
test("silencing notifications is a decision the file keeps; absent means sound", async () => {
  // The default is on, and only the decision to silence is written down, so an untouched file
  // stays a page of decisions rather than a dump of defaults.
  expect(reloadConfigSync().notificationSound).toBe(true);
  await runEffect(writeSettings({ notificationSound: false }));
  expect(runtimeConfig().notificationSound).toBe(false);
  const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  expect(written.notificationSound).toBe(false);
  // Handing it back to the default is writing nothing, which is what the page sends when the
  // box is ticked again.
  await runEffect(writeSettings({ notificationSound: undefined }));
  expect(runtimeConfig().notificationSound).toBe(true);
  const cleared = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  expect("notificationSound" in cleared).toBe(false);
});
test("each save keeps the file it replaces as config.json.bak", async () => {
  await runEffect(writeSettings({ notificationSound: true }));
  await runEffect(writeSettings({ notificationSound: false }));
  // The replaced version, exactly as it was — one generation, owner-only.
  const backup: { notificationSound?: boolean } = JSON.parse(await readFile(`${file}.bak`, "utf8"));
  expect(backup.notificationSound).toBe(true);
  expect((await stat(`${file}.bak`)).mode & 0o777).toBe(0o600);
});
test("the file keeps what it had, including fields the core no longer names", async () => {
  // A legacy-only config file: the flat jira fields left the schema when the extension took them
  // over, so a settings-page write must carry them through the preserve decode rather than drop
  // them. This is the round-trip proof for those fields.
  await Bun.write(
    file,
    JSON.stringify({
      somethingNewer: 1,
      jiraAssignee: "me@example.com",
      jiraStartTransition: "Start",
      jiraDoneTransition: "Ready for release",
    }),
  );
  await runEffect(writeSettings({ notificationSound: false }));
  const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  // A key we do not know about was put there by hand, for a version of Corvi that does.
  expect(written.somethingNewer).toBe(1);
  // The write changed only what it meant to; the unknown jira fields survive intact.
  expect(written.jiraAssignee).toBe("me@example.com");
  expect(written.jiraStartTransition).toBe("Start");
  expect(written.jiraDoneTransition).toBe("Ready for release");
  expect(written.notificationSound).toBe(false);
});
test("a key the file no longer has does not survive a reload", async () => {
  // The one config object is refilled with Object.assign, so a key the new file does not mention
  // would stay readable from the previous file — a legacy field the page emptied, say. The
  // reload must drop what the file dropped, or the settings page cannot undo a hand edit.
  await Bun.write(file, JSON.stringify({ jiraDoneTransition: "Ready for release" }));
  reloadConfigSync();
  expect((runtimeConfig() as { jiraDoneTransition?: string }).jiraDoneTransition).toBe("Ready for release");
  await Bun.write(file, JSON.stringify({}));
  reloadConfigSync();
  expect("jiraDoneTransition" in runtimeConfig()).toBe(false);
});
test("a workspace key the core no longer names survives a settings save", async () => {
  // The loader passes an unknown workspace key through untouched, and the page writes the
  // workspace back as it read it.
  await Bun.write(
    file,
    JSON.stringify({
      workspaces: [{ id: "client", name: "Client", jira: { project: "LEGACY", board: "B" } }],
    }),
  );
  reloadConfigSync();
  const readBack = (): unknown => (runtimeConfig().workspaces[0] as { jira?: unknown }).jira;
  expect(readBack()).toEqual({ project: "LEGACY", board: "B" });
  await runEffect(writeSettings({ workspaces: [runtimeConfig().workspaces[0]!] }));
  const written = JSON.parse(await readFile(file, "utf8")) as {
    workspaces: Record<string, unknown>[];
  };
  // The unknown key rode through the save.
  expect(written.workspaces[0]!.jira).toEqual({ project: "LEGACY", board: "B" });
  expect(readBack()).toEqual({ project: "LEGACY", board: "B" });
});
test("the config file keeps prototype-named keys across a save", async () => {
  // Written as text so `__proto__` is an own key, as JSON.parse gives it; a JSON-literal test
  // helper would set the prototype instead and hide the bug.
  await Bun.write(
    file,
    `{"notificationSound":true,"constructor":{"a":1},"toString":"keep-me",` +
      `"__proto__":{"polluted":"yes"},"extra":1}`,
  );
  reloadConfigSync();
  await runEffect(writeSettings({ notificationSound: false }));
  const at = (value: Record<string, unknown>, key: string): unknown => value[key];
  const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  expect(Object.hasOwn(written, "constructor")).toBe(true);
  expect(at(written, "constructor")).toEqual({ a: 1 });
  expect(Object.hasOwn(written, "toString")).toBe(true);
  expect(at(written, "toString")).toBe("keep-me");
  expect(Object.hasOwn(written, "__proto__")).toBe(true);
  expect(at(written, "__proto__")).toEqual({ polluted: "yes" });
  expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
  expect(written.notificationSound).toBe(false);
});
test("a setting the environment overrides is reported as locked", async () => {
  process.env.CORVI_WORKTREE_COPY = ".idea";
  reloadConfigSync();
  const view = settingsViewSync();
  expect(view.overridden.worktreeCopy).toBe("CORVI_WORKTREE_COPY");
  expect(view.effective.worktreeCopy).toEqual([".idea"]);
  expect(view.path).toBe(file);
  // The default is offered back, so a page can undo a change to the list.
  expect(view.toolingDefault).toContain(".bsp");
});
test("the repositories directory's environment override wins, and the page is told", async () => {
  try {
    await withEnv({ CORVI_REPOSITORIES_DIRECTORY: "/tmp/env-repos" }, () => {
      reloadConfigSync();
      const view = settingsViewSync();
      expect(view.overridden.repositoriesDirectory).toBe("CORVI_REPOSITORIES_DIRECTORY");
      expect(view.effective.repositoriesDirectory).toBe("/tmp/env-repos");
    });
  } finally {
    // One config object, shared with the rest of this file: put the file's answer back.
    reloadConfigSync();
  }
});
test("an extension setting the environment overrides is reported as locked too", () =>
  withEnv({ CORVI_JIRA_ASSIGNEE: "me@example.com" }, () => {
    const view = settingsViewSync();
    // The jira extension's own declaration travels to the page, and the one field whose
    // environment variable is set is locked by name. The site comes first — it is what the rest
    // of the section is about — and the token is the one secret at both levels.
    const jira = view.extensions.find((e) => e.name === "jira");
    // One declaration list renders at both scopes: the site first — it is what the rest of the
    // section is about — and the token is the one secret.
    expect(jira?.settings.map((f) => f.key)).toEqual([
      "server",
      "email",
      "project",
      "board",
      "token",
      "tokenEnv",
      "assignee",
      "startTransition",
      "doneTransition",
    ]);
    expect(jira?.settings.filter((f) => f.secret).map((f) => f.key)).toEqual(["token"]);
    expect(view.overriddenExtensions.jira).toEqual({ assignee: "CORVI_JIRA_ASSIGNEE" });
  }));
test("the extensions' own settings round-trip, strings and string lists", async () => {
  await runEffect(
    writeSettings({
      extensionSettings: {
        jira: { assignee: "me@example.com" },
        "azure-devops": { environments: ["dev", "accept"], pipeline: ["build-", "deploy-"] },
      },
    }),
  );
  const written = JSON.parse(await readFile(file, "utf8")) as {
    extensionSettings?: Config["extensionSettings"];
  };
  expect(written.extensionSettings).toEqual({
    jira: { assignee: "me@example.com" },
    "azure-devops": { environments: ["dev", "accept"], pipeline: ["build-", "deploy-"] },
  });
  // The core carries the bag without looking inside: the object every module holds by
  // reference has it, untouched.
  expect(runtimeConfig().extensionSettings).toEqual(written.extensionSettings);
  // A later save keeps what the extensions wrote, and clearing a field means unset: the empty
  // string goes, the list stays.
  await runEffect(
    writeSettings({
      extensionSettings: {
        jira: { assignee: "" },
        "azure-devops": { environments: ["dev", "accept"] },
      },
    }),
  );
  const again = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  expect(again.extensionSettings).toEqual({
    "azure-devops": { environments: ["dev", "accept"] },
  });
});
test("a declared secret never reaches the page, and not retyping it keeps it", async () => {
  await runEffect(
    writeSettings({
      extensionSettings: { jira: { server: "https://x.example", token: "root-secret" } },
      workspaces: [
        {
          id: "client",
          name: "Client",
          settings: { extensionSettings: { jira: { token: "client-secret" } } },
        },
      ],
    }),
  );
  const view = settingsViewSync();
  // The mask where a secret is stored, at both levels, in the file and in what is in effect.
  expect(view.file.extensionSettings?.["jira"]?.["token"]).toBe(MASK);
  expect(view.effective.extensionSettings?.["jira"]?.["token"]).toBe(MASK);
  expect(view.file.workspaces?.[0]?.settings?.extensionSettings?.["jira"]?.["token"]).toBe(MASK);
  expect(view.effective.workspaces?.[0]?.settings?.extensionSettings?.["jira"]?.["token"]).toBe(MASK);
  // The running config still holds the real one: the redaction copies rather than mutating the
  // object every request is reading.
  expect(runtimeConfig().extensionSettings?.["jira"]?.["token"]).toBe("root-secret");
  expect(runtimeConfig().workspaces[0]?.settings?.extensionSettings?.["jira"]?.["token"]).toBe(
    "client-secret",
  );
  // A save that sends the mask back — a page that edited anything else — keeps what is stored.
  await runEffect(writeSettings(view.file));
  expect(runtimeConfig().extensionSettings?.["jira"]?.["token"]).toBe("root-secret");
  expect(runtimeConfig().workspaces[0]?.settings?.extensionSettings?.["jira"]?.["token"]).toBe(
    "client-secret",
  );
  const kept = await readFile(file, "utf8");
  expect(kept).toContain("root-secret");
  expect(kept).not.toContain(MASK);
  // A retyped token replaces it, and an emptied field falls back to the environment.
  await runEffect(writeSettings({ extensionSettings: { jira: { token: "new-secret" } } }));
  expect(runtimeConfig().extensionSettings?.["jira"]?.["token"]).toBe("new-secret");
  await runEffect(writeSettings({ extensionSettings: { jira: { token: "" } } }));
  expect(runtimeConfig().extensionSettings?.["jira"]?.["token"]).toBeUndefined();
});
test("a mask for a secret nothing is stored in is not written as one", async () => {
  // A page open before the token existed sends the mask for a field the file does not have; what
  // it must not do is make the mask the token.
  await runEffect(writeSettings({ extensionSettings: { jira: { server: "https://x.example" } } }));
  await runEffect(
    writeSettings({ extensionSettings: { jira: { server: "https://x.example", token: MASK } } }),
  );
  expect(runtimeConfig().extensionSettings?.["jira"]?.["token"]).toBeUndefined();
  expect(await readFile(file, "utf8")).not.toContain(MASK);
});
test("the settings file is written for its owner alone", async () => {
  await runEffect(writeSettings({ extensionSettings: { jira: { token: "hunter2" } } }));
  // It may hold a token, and a mode that depended on whether it happened to would flap.
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("a hand edit of the file is applied without a restart, and a broken one is not", async () => {
  await runEffect(writeSettings({ changesRoot: join(tmp, "from-the-page") }));
  expect(runtimeConfig().changesRoot).toBe(join(tmp, "from-the-page"));
  using errors = captureErrors();
  const realLog = console.log;
  console.log = () => undefined;
  try {
    await runEffect(
      Effect.scoped(
        Effect.gen(function* () {
          // An edit made after the config was loaded and before the watch started is applied too.
          const loaded = configFileSignature();
          yield* Effect.promise(() =>
            writeFile(file, JSON.stringify({ changesRoot: join(tmp, "while-starting") })),
          );
          yield* watchConfigFile({ loaded, intervalMs: 20 });
          yield* Effect.promise(() =>
            waitFor(
              "the edit made while starting to be applied",
              async () => runtimeConfig().changesRoot === join(tmp, "while-starting"),
            ),
          );
          const edit = (text: string): Effect.Effect<void> => Effect.promise(() => writeFile(file, text));
          const settled = (what: string, check: () => boolean): Effect.Effect<void> =>
            Effect.promise(() => waitFor(what, async () => check()));

          // An editor's save: nothing but the file says so.
          yield* edit(JSON.stringify({ changesRoot: join(tmp, "by-hand") }));
          yield* settled(
            "the hand edit to be applied",
            () => runtimeConfig().changesRoot === join(tmp, "by-hand"),
          );

          // A half-saved file is not "nothing configured": what runs stays as it was, and it is said once.
          yield* edit('{ "changesRoot": ');
          yield* settled("the broken file to be noticed", () => errors.lines.length > 0);
          yield* Effect.sleep("80 millis");
          expect(errors.lines).toHaveLength(1);
          expect(errors.lines[0]).toContain("cannot be read as a config file");
          expect(runtimeConfig().changesRoot).toBe(join(tmp, "by-hand"));

          // Fixed, it is applied.
          yield* edit(JSON.stringify({ changesRoot: join(tmp, "fixed-by-hand") }));
          yield* settled(
            "the fixed file to be applied",
            () => runtimeConfig().changesRoot === join(tmp, "fixed-by-hand"),
          );
        }),
      ),
    );
  } finally {
    console.log = realLog;
  }
});

test("the writer refuses anything that is not an object, and leaves the file as it was", async () => {
  await runEffect(writeSettings({ changesRoot: join(tmp, "kept") }));
  const before = await readFile(file, "utf8");
  for (const notAConfig of [undefined, null, ["changesRoot"], "text"]) {
    const failure: unknown = await runEffect(updateConfigFile(() => notAConfig as never)).then(
      () => undefined,
      (error: unknown) => error,
    );
    // The file boundary wraps what the writer threw; the reason is its cause.
    expect(String((failure as { readonly cause?: unknown } | undefined)?.cause)).toContain(
      "refusing to write a config file that is not an object",
    );
  }
  expect(await readFile(file, "utf8")).toBe(before);
  // The writer still works after a refusal.
  await runEffect(writeSettings({ changesRoot: join(tmp, "after") }));
  expect(runtimeConfig().changesRoot).toBe(join(tmp, "after"));
});
