/** The harness server wiring against isolated config and state: the files, the resolved views,
 * the change's selectors, regeneration on save, and cleanup. */
import { afterAll, expect, test } from "bun:test";
import { lstat, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Change } from "@corvi/changes/record";
import type { HarnessProfileSummaryDto } from "@corvi/contracts/harness-profiles";
import { HARNESSES } from "../src/harnesses/registry.ts";
import { corviExtensionDir, pi as piHarness } from "@corvi/pi-harness/node";
import {
  describeHarnessProfileError,
  mergeHarnessProfileFiles,
  type HarnessProfileDiscovery,
} from "@corvi/agents/harness-profile-discovery";
import {
  harnessProfileFieldsOf,
  parseSubagentProfileFile,
  type SubagentProfile,
} from "@corvi/agents/subagent-profile";
import { Effect, Result } from "effect";
import { stateDir } from "@corvi/configuration/node";
import { applyPatch } from "../src/change/model.ts";
import { removeEnvironmentState } from "../src/harnesses/server/cleanup.ts";
import {
  harnessProfileLaunchByKey,
  harnessWindowCommand,
  openHarnessWindow,
  subagentHarnessProfileLaunch,
  userHarnessProfileLaunch,
} from "../src/harnesses/server/env.ts";
import { currentAvailabilityInputs, defaultHarness } from "../src/harnesses/server/availability.ts";
import { harnessProfileChoices } from "../src/harnesses/server/choices.ts";
import { regenerateAffected } from "../src/harnesses/server/regenerate.ts";
import {
  harnessProfileDiscoveryFor,
  resolveSubagentHarnessProfile,
  programProfileKey,
  selectedHarnessProfileKey,
} from "../src/harnesses/server/selection.ts";
import { harnessProfileSummaryFor, harnessProfilesFor } from "../src/harnesses/server/views.ts";

const harnessProfilesListWithViews = (
  change: Change,
  views: boolean,
): ReturnType<typeof harnessProfilesFor> => harnessProfilesFor(change, { views });
import {
  configPath,
  reloadConfigSync,
  settingsOf as readEffective,
  workspaceOf,
} from "../src/workspace/server/index.ts";
import { changeDir } from "../src/change/server/index.ts";
import { readChange, writeChange } from "../src/change/server/store.ts";
import { createInstance, readInstance, type SubagentRecord } from "@corvi/agents/node";
import { listSubagents, showSubagent } from "../src/subagents/server/instances.ts";
import { SubagentPresenceLive, type SubagentPresence } from "../src/subagents/server/presence.ts";
import {
  captureErrors,
  checkoutsOf,
  gitRepo,
  runEffect,
  runSh,
  testTempDir,
  withEnv,
  commitIn,
} from "./helpers.ts";

/** These tests set the process's config and agent directories: the file that runs after this one
 * must see whatever it had before, not a removed temp dir. */
const previousConfig = process.env.CORVI_CONFIG;
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const own = await testTempDir("harnesses");
const changesRoot = join(own, "changes");
const agentDir = join(own, "agent");
process.env.CORVI_CONFIG = join(own, "config.json");
process.env.PI_CODING_AGENT_DIR = agentDir;
await mkdir(join(agentDir, "extensions", "footer"), { recursive: true });
await mkdir(join(agentDir, "skills", "spiega"), { recursive: true });
await writeFile(join(agentDir, "extensions", "footer", "index.ts"), "export {};\n");
await writeFile(join(agentDir, "skills", "spiega", "SKILL.md"), "# spiega\n");
await writeFile(join(agentDir, "settings.json"), "{}\n");
await writeFile(
  configPath(),
  `${JSON.stringify(
    {
      changesRoot,
      harnessProfileDefaults: {
        user: "workspace:harnesses/review-env",
        subagents: "workspace:harnesses/review-env",
      },
    },
    null,
    2,
  )}\n`,
);

const CHANGE_ID = "harness-change";
/** The change's workspace's folder (the default workspace's): where its harness profiles live. */
const ownerDir = (): string => join(dirname(configPath()), "workspaces", "default");
const change = {
  id: CHANGE_ID,
  branch: CHANGE_ID,
  checkouts: [],
  workspace: "default",
  state: "Implementation",
  createdAt: "2026-01-01T00:00:00.000Z",
} as Change;

await mkdir(join(ownerDir(), "harnesses"), { recursive: true });

/** The change on disk, so the file API's regeneration can find it. The effective changes root is
 * the isolated one (the environment wins over the file), not the path in this test's config. */
const writeChangeRecord = async (): Promise<void> => {
  const root = readEffective(workspaceOf(change)).changesRoot;
  await mkdir(join(root, CHANGE_ID), { recursive: true });
  await writeFile(
    join(root, CHANGE_ID, "change.json"),
    `${JSON.stringify(
      {
        id: CHANGE_ID,
        branch: CHANGE_ID,
        workspace: "default",
        state: "Implementation",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      null,
      2,
    )}\n`,
  );
};

const reviewHarness = (extra: string): string =>
  ["---", "label: Review environment", "basedOnHarnessProfile: pi-bare", extra, "---", "notes"]
    .filter((line) => line !== "")
    .join("\n");

/** Run a subagent view, with the terminal host's own presence. */
const runView = <A, E>(effect: Effect.Effect<A, E, SubagentPresence>): Promise<A> =>
  runEffect(Effect.provide(effect, SubagentPresenceLive));

/** One parsed subagent profile, for the resolution tests. */
const profileOf = (text: string): SubagentProfile => {
  const parsed = parseSubagentProfileFile(text);
  if (Result.isFailure(parsed)) throw new Error(parsed.failure.reasons.join("; "));
  return parsed.success;
};

/** A harness profile file of the workspace's, written as an editor would: by its name in the
 * kind's folder. */
const writeHarnessProfileFile = (file: {
  readonly scope: "workspace";
  readonly id: string;
  readonly text: string;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* Effect.promise(async () => {
      await mkdir(join(ownerDir(), "harnesses"), { recursive: true });
      await writeFile(join(ownerDir(), "harnesses", `${file.id}.harness.md`), file.text);
    });
    // What the file API does after a save of a typed harness file.
    yield* regenerateAffected([`workspace:harnesses/${file.id}`]);
  });

const readSettings = async (dir: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(join(dir, "settings.json"), "utf8")) as Record<string, unknown>;

test("the resolved list shows the chain, sections, warnings and the change's selection", async () => {
  reloadConfigSync();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("skills: { mode: none, include: [spiega] }"),
    }),
  );
  const listed = await runEffect(harnessProfilesFor(change));
  expect(listed.selection).toEqual({
    userDefault: "workspace:harnesses/review-env",
    subagentDefault: "workspace:harnesses/review-env",
  });
  const found = listed.harnessProfiles.find((harness) => harness.key === "workspace:harnesses/review-env");
  expect(found?.problem).toBeUndefined();
  expect(found?.view?.chain.map((link) => link.id)).toEqual(["harnesses/review-env", "pi-bare", "pi"]);
  expect(found?.view?.generatedDir).toBe(
    join(stateDir(), "harnesses", CHANGE_ID, "workspace", "default", "harnesses-x2freview-env"),
  );
  expect(found?.view?.sections.extensions.items.find((item) => item.byCorvi === true)?.state).toBe(
    "included",
  );
  expect(found?.view?.sections.skills.items.find((item) => item.name === "spiega")?.state).toBe("included");
  expect(found?.view?.sections.skills.items.find((item) => item.name === "spiega")?.location).toBe("skills");
});

test("saving a harness profile file regenerates the environment the change selected", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  expect(selectedHarnessProfileKey(change, await runEffect(harnessProfileDiscoveryFor(change)), "user")).toBe(
    "workspace:harnesses/review-env",
  );
  const first = await runEffect(userHarnessProfileLaunch(change));
  if (first.dir === undefined) throw new Error("expected a generated Pi environment");
  expect((await readSettings(first.dir))["extensions"]).toEqual([corviExtensionDir()]);

  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("extensions: { mode: none, include: [footer] }"),
    }),
  );
  const regenerated = await readSettings(first.dir);
  // The save regenerated the directory the launch had used: the included base extension is now
  // listed, with Corvi's own extension after it.
  expect(regenerated["extensions"]).toEqual([join(agentDir, "extensions", "footer"), corviExtensionDir()]);
});

test("a shell pane still starts when its user harness is turned off: only a harness start is refused", async () => {
  const before = await readFile(configPath(), "utf8");
  await writeFile(configPath(), JSON.stringify({ ...JSON.parse(before), disabledHarnesses: ["pi"] }));
  reloadConfigSync();
  try {
    expect(
      selectedHarnessProfileKey(change, await runEffect(harnessProfileDiscoveryFor(change)), "user"),
    ).toBe("workspace:harnesses/review-env");
    const launched = await runEffect(userHarnessProfileLaunch(change));
    expect(launched.key).toBe("workspace:harnesses/review-env");
  } finally {
    await writeFile(configPath(), before);
    reloadConfigSync();
  }
});

test("a harness key that disappeared is a clear refusal", async () => {
  const missing = { ...change, userHarnessProfile: "workspace:gone" } as Change;
  await expect(runEffect(userHarnessProfileLaunch(missing))).rejects.toThrow(/workspace:gone/);
});

test("a subagent profile with no base follows the settings default; its own base and the change selector win in that order", async () => {
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "base-one",
      text: "---\nlabel: Base one\nbasedOnHarnessProfile: pi-bare\n---\n",
    }),
  );
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "base-two",
      text: "---\nlabel: Base two\nbasedOnHarnessProfile: pi-bare\n---\n",
    }),
  );
  // The settings chain names workspace:review-env for subagents; the profile names only the program.
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const discovery = await runEffect(harnessProfileDiscoveryFor(change));
  const plain = profileOf("---\nlabel: Plain\nharness: pi\n---\nDo it.");
  const byDefault = resolveSubagentHarnessProfile({
    change,
    discovery,
    profile: plain,
    overlay: harnessProfileFieldsOf(plain),
  });
  expect("success" in byDefault && byDefault.success.resolved.key).toBe("workspace:harnesses/review-env");
  expect("success" in byDefault && byDefault.success.source).toBe("default");

  const based = profileOf("---\nlabel: Based\nbasedOnHarnessProfile: base-one\n---\nDo it.");
  const byProfile = resolveSubagentHarnessProfile({
    change: { ...change, subagentHarnessProfile: "workspace:harnesses/base-two" },
    discovery,
    profile: based,
    overlay: harnessProfileFieldsOf(based),
  });
  expect("success" in byProfile && byProfile.success.resolved.key).toBe("workspace:harnesses/base-one");
  expect("success" in byProfile && byProfile.success.source).toBe("profile");

  const byChange = resolveSubagentHarnessProfile({
    change: { ...change, subagentHarnessProfile: "workspace:harnesses/base-two" },
    discovery,
    profile: plain,
    overlay: harnessProfileFieldsOf(plain),
  });
  expect("success" in byChange && byChange.success.resolved.key).toBe("workspace:harnesses/base-two");
  expect("success" in byChange && byChange.success.source).toBe("change");
});

test("a checkout's subagent profile reads its base from its own checkout, not another's", async () => {
  const env = (label: string): string => `---\nlabel: ${label}\nharness: pi\n---\n`;
  const pi = await readFile(join(piHarness.builtinProfiles, "pi.harness.md"), "utf8");
  const discovery = mergeHarnessProfileFiles(
    [
      { id: "pi", source: "builtin", text: pi },
      { id: "env", source: "repository", origin: "api", text: env("API env") },
      { id: "env", source: "repository", origin: "web", text: env("Web env") },
    ],
    HARNESSES.catalog,
  );
  const based = profileOf("---\nlabel: Based\nbasedOnHarnessProfile: env\n---\nDo it.");
  const decide = (profileFile?: {
    source: "repository";
    origin: string;
  }): ReturnType<typeof resolveSubagentHarnessProfile> =>
    resolveSubagentHarnessProfile({
      change,
      discovery,
      profile: based,
      ...(profileFile === undefined ? {} : { profileFile }),
      overlay: harnessProfileFieldsOf(based),
    });
  const fromWeb = decide({ source: "repository", origin: "web" });
  expect(Result.isSuccess(fromWeb) && fromWeb.success.resolved.key).toBe("repository:web:env");
  // Read from nowhere in particular, the name is two checkouts' and names neither.
  const fromNowhere = decide();
  expect(Result.isFailure(fromNowhere) && fromNowhere.failure.kind).toBe("ambiguous-harness-profile");
});

test("with no default configured, a program runs the workspace's copy of its built-in while that works", async () => {
  const shipped = (id: string): string => `---\nlabel: ${id}\nharness: ${id}\n---\n`;
  const withCopy = (...copies: readonly (readonly [string, string])[]): HarnessProfileDiscovery =>
    mergeHarnessProfileFiles(
      [
        ...["pi", "claude"].map((id) => ({ id, source: "builtin" as const, text: shipped(id) })),
        ...copies.map(([id, text]) => ({ id, source: "workspace" as const, origin: "default", text })),
      ],
      HARNESSES.catalog,
    );
  expect(programProfileKey(withCopy(), "claude")).toBe("builtin:claude");
  const copied = withCopy(["claude", shipped("claude")], ["pi", shipped("pi")]);
  expect(programProfileKey(copied, "claude")).toBe("workspace:claude");
  // A change with nothing chosen starts it, and so does a subagent that names only the program.
  const before = await readFile(configPath(), "utf8");
  await writeFile(configPath(), JSON.stringify({ changesRoot }));
  reloadConfigSync();
  try {
    const program = defaultHarness(currentAvailabilityInputs(workspaceOf(change))).harness.id;
    const copies = withCopy([program, shipped(program)]);
    expect(selectedHarnessProfileKey(change, copies, "user")).toBe(`workspace:${program}`);
    const profile = profileOf("---\nlabel: C\nharness: claude\n---\nDo it.");
    const decided = resolveSubagentHarnessProfile({ change, discovery: copied, profile });
    expect(Result.isSuccess(decided) && decided.success.resolved.key).toBe("workspace:claude");
  } finally {
    await writeFile(configPath(), before);
    reloadConfigSync();
  }
  // Turned off, of another harness, or not reading, it is no stand-in: the built-in answers.
  for (const text of [
    "---\nlabel: Off\nenabled: false\n---\n",
    "---\nlabel: Other\nbasedOnHarnessProfile: builtin:pi\n---\n",
    "---\nlabel: Broken\nbasedOnHarnessProfile: gone\n---\n",
    "no frontmatter",
  ])
    expect(programProfileKey(withCopy(["claude", text]), "claude")).toBe("builtin:claude");
});

test("a profile that asks for opencode in a pi default gets opencode's built-in, with a note", async () => {
  const discovery = await runEffect(harnessProfileDiscoveryFor(change));
  const opencode = profileOf("---\nlabel: OC\nharness: opencode\n---\nDo it.");
  const decision = resolveSubagentHarnessProfile({
    change,
    discovery,
    profile: opencode,
    overlay: harnessProfileFieldsOf(opencode),
  });
  if (Result.isFailure(decision)) throw new Error(describeHarnessProfileError(decision.failure));
  expect(decision.success.resolved.key).toBe("builtin:opencode");
  expect(decision.success.resolved.harness).toBe("opencode");
  expect(decision.success.source).toBe("default");
  expect(decision.success.note).toContain("builtin:opencode");
});

test("a created subagent follows the default environment, not the built-in's skills", async () => {
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("extensions: { mode: none }\nskills: { mode: none }"),
    }),
  );
  await mkdir(join(ownerDir(), "subagents"), { recursive: true });
  await writeFile(
    join(ownerDir(), "subagents", "plain-worker.subagent.md"),
    "---\nlabel: Plain worker\nharness: pi\n---\nDo it.\n",
  );
  const record: SubagentRecord = {
    id: "plain-sub",
    changeId: change.id,
    profile: "workspace:subagents/plain-worker",
    label: "Plain",
    harness: "pi",
    createdBy: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  };
  await runEffect(createInstance(changeDir(change), record));
  const launched = await runEffect(subagentHarnessProfileLaunch(change, record));
  if (launched.dir === undefined) throw new Error("expected an environment");
  const settings = await readSettings(launched.dir);
  // The default profile loads no base skills and no base extensions: only Corvi's own extension.
  expect(settings["extensions"]).toEqual([corviExtensionDir()]);
  expect((settings["skills"] as string[]).some((entry) => entry.includes(join(agentDir, "skills")))).toBe(
    false,
  );
});

test("a harness key written before the vocabulary split is not a pin", async () => {
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "review-env",
      text: reviewHarness("extensions: { mode: none }\nskills: { mode: none }"),
    }),
  );
  await mkdir(join(ownerDir(), "subagents"), { recursive: true });
  await writeFile(
    join(ownerDir(), "subagents", "legacy-pin.subagent.md"),
    "---\nlabel: Legacy pin\nharness: pi\n---\nDo it.\n",
  );
  // The old field said `builtin:pi`; the profile names no base, so the settings default answers.
  const dir = join(changeDir(change), "subagents", "legacy-pin-sub");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "session.json"),
    JSON.stringify({
      id: "legacy-pin-sub",
      changeId: change.id,
      profile: "workspace:subagents/legacy-pin",
      label: "Legacy pin",
      harnessKey: "builtin:pi",
      harness: "pi",
      createdBy: "user",
      createdAt: "2026-01-01T00:00:00.000Z",
      log: [],
    }),
  );
  const read = await runEffect(readInstance(changeDir(change), "legacy-pin-sub"));
  if (read === null) throw new Error("expected the record to read");
  expect(read.harnessProfileKey).toBeUndefined();
  const launched = await runEffect(subagentHarnessProfileLaunch(change, read));
  if (launched.dir === undefined) throw new Error("expected an environment");
  expect((await readSettings(launched.dir))["extensions"]).toEqual([corviExtensionDir()]);
  // The views name the profile that start ran in, not only the program, and pin nothing.
  expect(launched.key).toBe("workspace:harnesses/review-env");
  const shown = await runView(showSubagent(change, "legacy-pin-sub"));
  expect(shown.harnessProfileKey).toBeUndefined();
  expect(shown.currentHarnessProfileKey).toBe("workspace:harnesses/review-env");
  expect(shown.currentHarnessProfileFrom).toBe("default");
  const listed = await runView(listSubagents(change));
  expect(listed.find((one) => one.id === "legacy-pin-sub")?.currentHarnessProfileKey).toBe(
    "workspace:harnesses/review-env",
  );
});

test("a subagent's view names what its next start runs in and what decided it, or why it would be refused", async () => {
  await writeChangeRecord();
  await runEffect(writeHarnessProfileFile({ scope: "workspace", id: "review-env", text: reviewHarness("") }));
  await mkdir(join(ownerDir(), "subagents"), { recursive: true });
  await writeFile(
    join(ownerDir(), "subagents", "plain.subagent.md"),
    "---\nlabel: Plain\nharness: pi\n---\nDo it.\n",
  );
  const write = async (id: string, pin?: string): Promise<void> => {
    const dir = join(changeDir(change), "subagents", id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "session.json"),
      JSON.stringify({
        id,
        changeId: change.id,
        profile: "workspace:harnesses/plain",
        label: "Plain",
        ...(pin === undefined ? {} : { harnessProfileKey: pin, harnessProfileFrom: "change" }),
        harness: "pi",
        createdBy: "user",
        createdAt: "2026-01-01T00:00:00.000Z",
        log: [],
      }),
    );
  };
  await write("view-pinned", "builtin:pi-bare");
  await write("view-unpinned");

  // A pin is shown as the pin; nothing is re-decided for it.
  const pinned = await runView(showSubagent(change, "view-pinned"));
  expect(pinned.harnessProfileKey).toBe("builtin:pi-bare");
  expect(pinned.currentHarnessProfileKey).toBeUndefined();
  expect(pinned.currentHarnessProfileProblem).toBeUndefined();

  // A selector set after creation decides the unpinned one, and the view says so.
  const selected = await runView(
    showSubagent({ ...change, subagentHarnessProfile: "workspace:harnesses/review-env" }, "view-unpinned"),
  );
  expect(selected.currentHarnessProfileKey).toBe("workspace:harnesses/review-env");
  expect(selected.currentHarnessProfileFrom).toBe("change");

  // A selector that no longer resolves: the view says why the next start will be refused.
  const refused = await runView(
    showSubagent({ ...change, subagentHarnessProfile: "workspace:gone" }, "view-unpinned"),
  );
  expect(refused.currentHarnessProfileKey).toBeUndefined();
  expect(refused.currentHarnessProfileProblem).toContain("workspace:gone");
});

test("a subagent's pinned harness wins, and a pin that disappeared names itself", async () => {
  const discovery = await runEffect(harnessProfileDiscoveryFor(change));
  const record = (harnessProfileKey: string): Pick<SubagentRecord, "harness" | "harnessProfileKey"> => ({
    harness: "pi",
    harnessProfileKey,
  });
  const pinned = resolveSubagentHarnessProfile({
    change,
    discovery,
    record: record("builtin:pi-bare"),
  });
  expect("success" in pinned && pinned.success.resolved.key).toBe("builtin:pi-bare");

  const gone = resolveSubagentHarnessProfile({ change, discovery, record: record("workspace:gone") });
  expect("failure" in gone && gone.failure.kind).toBe("unknown-harness-profile");
});

test("a subagent profile naming a program Corvi does not have says so, configured default or not", async () => {
  const discovery = await runEffect(harnessProfileDiscoveryFor(change));
  // `harness:` names a program; a profile's name there is the mistake this reports.
  const mistaken = profileOf("---\nlabel: Mistaken\nharness: review-env\n---\nDo it.");
  for (const subject of [change, { ...change, workspace: "no-defaults-here" }]) {
    const resolved = resolveSubagentHarnessProfile({
      change: subject,
      discovery,
      profile: mistaken,
      overlay: harnessProfileFieldsOf(mistaken),
    });
    expect("failure" in resolved && resolved.failure.kind).toBe("unknown-harness");
  }
});

test("the change's selectors are patched and cleared", () => {
  const patched = applyPatch(change, {
    userHarnessProfile: "workspace:harnesses/review-env",
    subagentHarnessProfile: "repository:orders/api:worker",
  });
  expect(patched.userHarnessProfile).toBe("workspace:harnesses/review-env");
  expect(patched.subagentHarnessProfile).toBe("repository:orders/api:worker");

  const cleared = applyPatch(patched, { userHarnessProfile: null, subagentHarnessProfile: "" });
  expect(cleared.userHarnessProfile).toBeUndefined();
  expect(cleared.subagentHarnessProfile).toBeUndefined();

  // Leaving a selector out of a patch leaves it alone.
  expect(applyPatch(patched, { title: "Renamed" }).userHarnessProfile).toBe("workspace:harnesses/review-env");
});

test("a workspace default applies only to changes in that workspace", async () => {
  reloadConfigSync();
  const before = await readFile(configPath(), "utf8");
  await writeFile(
    configPath(),
    `${JSON.stringify(
      {
        changesRoot,
        harnessProfileDefaults: { user: "builtin:pi" },
        workspaces: [
          {
            id: "other",
            name: "Other",
            settings: { harnessProfileDefaults: { user: "workspace:harnesses/review-env" } },
          },
          { id: "default", name: "Default" },
        ],
      },
      null,
      2,
    )}\n`,
  );
  reloadConfigSync();
  try {
    const elsewhere = { ...change, workspace: "default" } as Change;
    expect(
      selectedHarnessProfileKey(elsewhere, await runEffect(harnessProfileDiscoveryFor(elsewhere)), "user"),
    ).toBe("builtin:pi");
    const there = { ...change, workspace: "other" } as Change;
    expect(selectedHarnessProfileKey(there, await runEffect(harnessProfileDiscoveryFor(there)), "user")).toBe(
      "workspace:harnesses/review-env",
    );
  } finally {
    await writeFile(configPath(), before);
    reloadConfigSync();
  }
});

test("settings stored as harnessDefaults are read as harness profile defaults", async () => {
  const before = await readFile(configPath(), "utf8");
  await writeFile(
    configPath(),
    `${JSON.stringify({ changesRoot, harnessDefaults: { user: "workspace:harnesses/legacy-env" } }, null, 2)}\n`,
  );
  reloadConfigSync();
  try {
    expect(readEffective(workspaceOf(change)).harnessProfileDefaults).toEqual({
      user: "workspace:harnesses/legacy-env",
    });
  } finally {
    await writeFile(configPath(), before);
    reloadConfigSync();
  }
});

test("a change.json written before the split is read into the new selectors, and rewritten on save", async () => {
  await writeChangeRecord();
  const path = join(changeDir(change), "change.json");
  const current = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(
    path,
    `${JSON.stringify(
      { ...current, userHarness: "workspace:harnesses/legacy-env", subagentHarness: "builtin:pi-bare" },
      null,
      2,
    )}\n`,
  );
  const read = await runEffect(readChange(CHANGE_ID));
  if (read === null) throw new Error("expected the record to read");
  expect(read.userHarnessProfile).toBe("workspace:harnesses/legacy-env");
  expect(read.subagentHarnessProfile).toBe("builtin:pi-bare");
  await runEffect(writeChange(read));
  const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  expect(stored["userHarnessProfile"]).toBe("workspace:harnesses/legacy-env");
  expect(stored["userHarness"]).toBeUndefined();
});

test("saving a harness regenerates a harness a dialog window opened but the change did not select", async () => {
  reloadConfigSync();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "dialog-env",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const opened = await runEffect(harnessProfileLaunchByKey(change, "workspace:harnesses/dialog-env"));
  if (opened.dir === undefined) throw new Error("expected a generated environment");
  expect((await readSettings(opened.dir))["extensions"]).toEqual([corviExtensionDir()]);

  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "dialog-env",
      text: reviewHarness("extensions: { mode: none, include: [footer] }"),
    }),
  );
  expect((await readSettings(opened.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
});

test("the wizard's choices include a chosen repository's harnesses, and summaries skip views", async () => {
  const repo = join(own, "orders-api");
  await mkdir(join(repo, ".corvi", "harnesses"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "harnesses", "repo-env.harness.md"),
    "---\nlabel: Repo environment\nbasedOnHarnessProfile: pi\n---\n",
  );
  await writeFile(
    join(repo, ".corvi", "harnesses", "loose.harness.md"),
    "---\nlabel: Loose environment\nbasedOnHarnessProfile: pi\n---\n",
  );
  await runSh(["git", "init"], repo);
  await runSh(["git", "add", ".corvi/harnesses/repo-env.harness.md"], repo);
  await commitIn(repo, "harness");
  const choices = await runEffect(
    harnessProfileChoices({ repositories: [repo], trackedRepositories: [repo] }),
  );
  expect(choices.harnessProfiles.map((harness) => harness.key)).toContain(
    "repository:orders-api:harnesses/repo-env",
  );
  expect(choices.harnessProfiles.every((harness) => harness.view === undefined)).toBe(true);
  // Only the tracked file is offered: an untracked harness would be absent from a fresh worktree.
  expect(choices.harnessProfiles.map((harness) => harness.id)).not.toContain("harnesses/loose");
  // An in-place checkout resolves an untracked harness at launch, so it is offered unfiltered.
  const inPlace = await runEffect(harnessProfileChoices({ repositories: [repo] }));
  expect(inPlace.harnessProfiles.map((harness) => harness.id)).toContain("harnesses/loose");

  reloadConfigSync();
  const listed = await runEffect(harnessProfilesListWithViews(change, false));
  expect(listed.harnessProfiles.every((harness) => harness.view === undefined)).toBe(true);
});

test("every list marks a built-in the workspace's copy hides, and only that", async () => {
  // On the change's branch: that is the checkout a change reads.
  const repo = await gitRepo(own, "shadowing", { branch: CHANGE_ID });
  const shared = join("harnesses", "shared-env.harness.md");
  const text = "---\nlabel: Shared\nbasedOnHarnessProfile: builtin:pi\n---\n";
  const copy = join(ownerDir(), "claude.harness.md");
  await mkdir(join(repo, ".corvi", "harnesses"), { recursive: true });
  await writeFile(join(repo, ".corvi", shared), text);
  await writeFile(join(ownerDir(), shared), text);
  await writeFile(copy, "---\nlabel: Our Claude\nharness: claude\n---\n");
  try {
    const within = { ...change, checkouts: checkoutsOf([repo], [repo]) } as Change;
    const choices = await runEffect(harnessProfileChoices({ repositories: [repo], workspace: "default" }));
    const listed = await runEffect(harnessProfilesListWithViews(within, false));
    for (const { harnessProfiles } of [choices, listed]) {
      const hidden = harnessProfiles.filter((one) => one.hidden === true).map((one) => one.key);
      expect(hidden).toEqual(["builtin:claude"]);
      expect(harnessProfiles.map((one) => one.key)).toContain("workspace:claude");
    }
    // Asked for by key, each says so; a workspace's profile a repository's hides is no built-in.
    const one = async (key: string): Promise<HarnessProfileSummaryDto | undefined> =>
      (await runEffect(harnessProfileSummaryFor(within, key, { views: false }))).harnessProfiles[0];
    expect((await one("builtin:claude"))?.hidden).toBe(true);
    const workspaces = await one("workspace:harnesses/shared-env");
    expect(workspaces?.label).toBe("Shared");
    expect(workspaces?.hidden).toBeUndefined();
    expect(listed.harnessProfiles.map((found) => found.key)).not.toContain("workspace:harnesses/shared-env");
  } finally {
    await rm(copy);
    await rm(join(ownerDir(), shared));
  }
});

test("a harness profile turned off is marked off in every list, and still resolves as a base", async () => {
  await writeFile(
    join(ownerDir(), "harnesses", "resting-base.harness.md"),
    "---\nlabel: Resting base\nbasedOnHarnessProfile: pi\nenabled: false\n---\n",
  );
  await writeFile(
    join(ownerDir(), "harnesses", "on-top.harness.md"),
    "---\nlabel: On top\nbasedOnHarnessProfile: resting-base\n---\n",
  );
  const choices = await runEffect(harnessProfileChoices({ repositories: [], workspace: "default" }));
  const resting = choices.harnessProfiles.find(
    (harness) => harness.key === "workspace:harnesses/resting-base",
  );
  expect(resting).toMatchObject({ enabled: false, harness: "pi" });
  expect(resting?.problem).toBeUndefined();
  // The profile built on it resolves through it, and is on.
  const onTop = choices.harnessProfiles.find((harness) => harness.key === "workspace:harnesses/on-top");
  expect(onTop?.problem).toBeUndefined();
  expect(onTop?.enabled).toBeUndefined();

  reloadConfigSync();
  const listed = await runEffect(harnessProfilesListWithViews(change, false));
  expect(
    listed.harnessProfiles.find((harness) => harness.key === "workspace:harnesses/resting-base")?.enabled,
  ).toBe(false);
  await rm(join(ownerDir(), "harnesses", "resting-base.harness.md"));
  await rm(join(ownerDir(), "harnesses", "on-top.harness.md"));
});

test("the harness window route translates sentinels and runs the harness's own agent", async () => {
  using errors = captureErrors();
  reloadConfigSync();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "oc-env",
      text: "---\nlabel: Open environment\nbasedOnHarnessProfile: opencode\nmodel: zai/glm-5.3\n---\n",
    }),
  );
  const opened: {
    directory: string;
    command: string;
    harness?: string;
    agent?: string;
    envDir?: string;
    intent?: "activate" | "background";
    env?: Readonly<Record<string, string>>;
  }[] = [];
  const fake = async (
    _changeId: string,
    directory: string,
    command: string,
    options: {
      readonly harness?: string;
      readonly agent?: string;
      readonly envDir?: string;
      readonly intent?: "activate" | "background";
      readonly env?: Readonly<Record<string, string>>;
    },
  ): Promise<string> => {
    opened.push({ directory, command, ...options });
    return "w-test";
  };
  await runEffect(
    openHarnessWindow(
      change,
      { harnessProfile: "workspace:harnesses/oc-env", directory: "change" },
      fake as never,
    ),
  );
  expect(opened[0]?.directory).toBe(changeDir(change));
  expect(opened[0]?.envDir).toBe(changeDir(change));
  expect(opened[0]?.command).toContain("exec opencode");
  // opencode 2 has no model flag: the window's own config layer names it.
  expect(opened[0]?.command).not.toContain("--model");
  expect(JSON.parse(opened[0]?.env?.OPENCODE_CONFIG_CONTENT ?? "{}")).toMatchObject({ model: "zai/glm-5.3" });
  expect(opened[0]?.harness).toBe("workspace:harnesses/oc-env");
  expect(opened[0]?.agent).toBe("opencode");
  expect(opened[0]?.intent).toBe("activate");

  opened.length = 0;
  await runEffect(
    openHarnessWindow(change, { harnessProfile: "builtin:pi", directory: "current" }, fake as never),
  );
  expect(opened[0]?.directory).toBe(changeDir(change));
  expect(opened[0]?.command).toBe("exec pi");
  expect(opened[0]?.agent).toBe("pi");

  opened.length = 0;
  await runEffect(
    openHarnessWindow(change, { harnessProfile: "builtin:antigravity", directory: "change" }, fake as never),
  );
  expect(opened[0]?.harness).toBe("builtin:antigravity");
  expect(opened[0]?.agent).toBe("antigravity");

  // A change whose workflow sends questions through Corvi: claude starts without its own question
  // tool. (The pane's `CORVI_QUESTIONS`, which offers the inbox tool, is set for every pane of the
  // change when it opens: `tests/integration/app/inboxPush.test.ts`.)
  const workflowFile = join(changeDir(change), "workflow.yaml");
  await mkdir(changeDir(change), { recursive: true });
  await writeFile(
    workflowFile,
    [
      "label: Feature",
      "questions: corvi",
      "start: plan",
      "steps:",
      "  - id: plan",
      "    label: Plan",
      "edges:",
      "  - from: plan",
      "current: plan",
      "status: running",
      "history: []",
      "",
    ].join("\n"),
  );
  for (const [profile, command] of [
    ["builtin:pi", "exec pi"],
    ["builtin:claude", "exec claude --disallowedTools AskUserQuestion"],
  ] as const) {
    opened.length = 0;
    await withEnv({ CLAUDE_CONFIG_DIR: join(own, "claude-asking") }, () =>
      runEffect(openHarnessWindow(change, { harnessProfile: profile, directory: "change" }, fake as never)),
    );
    expect(opened[0]?.command).toBe(command);
  }
  // Where it delegates is read from the same file.
  await writeFile(
    workflowFile,
    (await readFile(workflowFile, "utf8")).replace("questions: corvi", "subagents: none"),
  );
  opened.length = 0;
  await withEnv({ CLAUDE_CONFIG_DIR: join(own, "claude-asking") }, () =>
    runEffect(
      openHarnessWindow(change, { harnessProfile: "builtin:claude", directory: "change" }, fake as never),
    ),
  );
  expect(opened[0]?.command).toBe("exec claude --disallowedTools Agent,Workflow");
  // Without the setting the change is left to its harness.
  await rm(workflowFile);
  opened.length = 0;
  await withEnv({ CLAUDE_CONFIG_DIR: join(own, "claude-asking") }, () =>
    runEffect(
      openHarnessWindow(change, { harnessProfile: "builtin:claude", directory: "change" }, fake as never),
    ),
  );
  expect(opened[0]?.command).toBe("exec claude");

  // claude has no flag that trusts its directory: the changes root is trusted in its
  // configuration (here a directory of this test's own, not made yet) before the window opens.
  const claudeConfig = join(own, "claude-config");
  const trustedIn = async (): Promise<readonly string[]> => {
    const config = JSON.parse(await readFile(join(claudeConfig, ".claude.json"), "utf8"));
    return Object.entries(config.projects as Record<string, { hasTrustDialogAccepted?: boolean }>)
      .filter(([, project]) => project.hasTrustDialogAccepted === true)
      .map(([path]) => path);
  };
  await withEnv({ CLAUDE_CONFIG_DIR: claudeConfig }, async () => {
    opened.length = 0;
    await runEffect(
      openHarnessWindow(change, { harnessProfile: "builtin:claude", directory: "change" }, fake as never),
    );
    expect(opened[0]?.agent).toBe("claude");
    expect(await trustedIn()).toEqual([await realpath(dirname(changeDir(change)))]);

    // A configuration Corvi cannot read as JSON is left alone, and the window still opens.
    await writeFile(join(claudeConfig, ".claude.json"), "{ half");
    opened.length = 0;
    await runEffect(
      openHarnessWindow(change, { harnessProfile: "builtin:claude", directory: "change" }, fake as never),
    );
    expect(opened[0]?.agent).toBe("claude");
    expect(await readFile(join(claudeConfig, ".claude.json"), "utf8")).toBe("{ half");
  });

  // An Omarchy `claude` dispatcher sets CLAUDE_CONFIG_DIR only when it runs claude: its helper is
  // asked for the account, and trust goes into that account's configuration. A helper that fails
  // is logged, and the default configuration (`.claude.json` in the claude's HOME) is trusted.
  const bin = join(own, "omarchy", "agent-accounts", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const helper = join(bin, "omarchy-agent-account-home");
  const account = join(own, "omarchy-account");
  const home = join(own, "omarchy-home");
  const omarchy = { HOME: home, CLAUDE_CONFIG_DIR: undefined, PATH: `${bin}:${process.env.PATH ?? ""}` };
  const changesRoot = await realpath(dirname(changeDir(change)));
  const launchClaude = (): Promise<void> =>
    withEnv(omarchy, async () => {
      opened.length = 0;
      await runEffect(
        openHarnessWindow(change, { harnessProfile: "builtin:claude", directory: "change" }, fake as never),
      );
      expect(opened[0]?.agent).toBe("claude");
    });
  await writeFile(helper, `#!/bin/sh\nprintf '%s\\n' '${account}'\n`, { mode: 0o755 });
  await launchClaude();
  const accountConfig = JSON.parse(await readFile(join(account, ".claude.json"), "utf8"));
  expect(Object.keys(accountConfig.projects)).toEqual([changesRoot]);
  expect(await lstat(join(home, ".claude.json")).catch(() => "missing")).toBe("missing");

  await writeFile(helper, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  await launchClaude();
  const homeConfig = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
  expect(Object.keys(homeConfig.projects)).toEqual([changesRoot]);
  // The two failures above are all it reported: saving the opencode profile had nothing to regenerate.
  expect(errors.lines).toEqual([
    expect.stringMatching(
      /^could not trust .* for claude: .*\.claude\.json is not valid JSON; left as it is$/,
    ),
    expect.stringMatching(
      /^could not look up claude's account for .*: omarchy-agent-account-home claude failed/,
    ),
  ]);
});

test("a window that must report is refused on agy or opencode without its plugin; pi needs none", async () => {
  reloadConfigSync();
  const dirs = { opencode: join(own, "reporter-opencode"), antigravity: join(own, "reporter-agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  const opened: string[] = [];
  const fake = async (_owner: unknown, _directory: string, command: string): Promise<string> => {
    opened.push(command);
    return "w-test";
  };
  const start = { intent: "background", prompt: "Follow the workflow.", reporterDirs: dirs } as const;
  for (const [profile, fix] of [
    ["builtin:antigravity", "extension:install:antigravity"],
    ["builtin:opencode", "extension:install:opencode"],
  ] as const) {
    const refused = runEffect(
      openHarnessWindow(change, { harnessProfile: profile, directory: "change" }, fake as never, start),
    );
    await expect(refused).rejects.toThrow(/never tell Corvi whether it is working/);
    await expect(refused).rejects.toThrow(new RegExp(fix));
  }
  expect(opened).toEqual([]);

  await runEffect(
    openHarnessWindow(change, { harnessProfile: "builtin:pi", directory: "change" }, fake as never, start),
  );
  expect(opened).toEqual(["exec pi -- 'Follow the workflow.'"]);

  // A window the user opens checks nothing: it is theirs to watch.
  opened.length = 0;
  await runEffect(
    openHarnessWindow(change, { harnessProfile: "builtin:antigravity", directory: "change" }, fake as never),
  );
  expect(opened).toHaveLength(1);
});

test("a prompted opencode window's first prompt is the plugin's when it is installed, else opencode's", async () => {
  reloadConfigSync();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "oc-first",
      text: "---\nlabel: First prompt\nbasedOnHarnessProfile: opencode\nmodel: zai/glm-5.3\n---\n",
    }),
  );
  const dirs = { opencode: join(own, "first-prompt-opencode"), antigravity: join(own, "first-prompt-agy") };
  await mkdir(dirs.opencode, { recursive: true });
  await mkdir(dirs.antigravity, { recursive: true });
  const entry = join(own, "first-prompt-plugin.ts");
  await writeFile(entry, "export default {};\n");
  await symlink(entry, join(dirs.opencode, "corvi.ts"));
  const opened: string[] = [];
  const fake = async (_owner: unknown, _directory: string, command: string): Promise<string> => {
    opened.push(command);
    return "w-test";
  };
  const open = (start: Parameters<typeof openHarnessWindow>[3]): Promise<unknown> =>
    runEffect(
      openHarnessWindow(
        change,
        { harnessProfile: "workspace:harnesses/oc-first", directory: "change" },
        fake as never,
        start,
      ),
    );

  await open({ intent: "background", prompt: "Follow the workflow.", reporterDirs: dirs });
  // The plugin submits it: the script takes it as its last argument, and opencode gets no `--prompt`.
  expect(opened[0]).toEndWith(` 'Follow the workflow.'`);
  expect(opened[0]).not.toContain("--prompt");
  const session = /'opencode' '(ses_[^']*)' '(\{[^']*\})'/.exec(opened[0] ?? "");
  expect(session?.[1]).toMatch(/^ses_[0-9a-f]{32}$/);
  expect(JSON.parse(session?.[2] ?? "{}")).toMatchObject({
    id: session?.[1],
    model: { providerID: "zai", id: "glm-5.3" },
  });

  // No extension directories to look in (none in tests): opencode's own `--prompt` submits it.
  await open({ intent: "activate", prompt: "Follow the workflow." });
  expect(opened[1]).toEndWith(` '--prompt' 'Follow the workflow.'`);
  // Each window gets a session of its own.
  expect(opened[1]).not.toContain(session?.[1] ?? "no session");
});

test("a harness window runs its agent, with opencode's private server and claude's model and effort", () => {
  const dir = "/work/change";
  expect(harnessWindowCommand({ harness: "pi", fields: {} as never }, { directory: dir })).toBe("exec pi");
  const command = harnessWindowCommand(
    { harness: "opencode", fields: { model: "zai/glm-5.3" } as never },
    { directory: dir, warningsLine: 'harness "oc": a warning' },
  );
  expect(command).toContain("exec opencode --standalone");
  expect(command).toContain("a warning");
  expect(harnessWindowCommand({ harness: "claude", fields: {} as never }, { directory: dir })).toBe(
    "exec claude",
  );
  expect(
    harnessWindowCommand(
      { harness: "claude", fields: { model: "opus", effort: "high" } as never },
      { directory: dir },
    ),
  ).toBe("exec claude --model 'opus' --effort 'high'");
  // A level claude does not accept is reported on the profile, not passed.
  expect(
    harnessWindowCommand({ harness: "claude", fields: { effort: "minimal" } as never }, { directory: dir }),
  ).toBe("exec claude");
});

test("a pane whose questions go through Corvi starts claude without its own question tool", () => {
  const claude = { harness: "claude", fields: { model: "opus" } as never } as const;
  // The flag takes a list, so it stands last before the `--` that begins the first message.
  expect(
    harnessWindowCommand(claude, { directory: "/w", prompt: "Start now", settings: { questions: "corvi" } }),
  ).toBe("exec claude --model 'opus' --disallowedTools AskUserQuestion -- 'Start now'");
  expect(harnessWindowCommand(claude, { directory: "/w", settings: { questions: "corvi" } })).toBe(
    "exec claude --model 'opus' --disallowedTools AskUserQuestion",
  );
  expect(harnessWindowCommand(claude, { directory: "/w", settings: { questions: "harness" } })).toBe(
    "exec claude --model 'opus'",
  );
  // The other harnesses have no such tool to take away: they are told through the tool's guidance.
  expect(
    harnessWindowCommand(
      { harness: "pi", fields: {} as never },
      { directory: "/w", settings: { questions: "corvi" } },
    ),
  ).toBe("exec pi");
});

test("claude starts without its own subagents where a workflow delegates to Corvi's or to none", () => {
  const started = (
    harness: "claude" | "pi",
    subagents: "corvi" | "harness" | "none",
    questions: "corvi" | "harness" = "harness",
  ): string =>
    harnessWindowCommand(
      { harness, fields: {} as never },
      { directory: "/w", prompt: "Go", settings: { questions, subagents } },
    );
  expect(started("claude", "corvi")).toBe("exec claude --disallowedTools Agent,Workflow -- 'Go'");
  expect(started("claude", "none")).toBe("exec claude --disallowedTools Agent,Workflow -- 'Go'");
  expect(started("claude", "harness")).toBe("exec claude -- 'Go'");
  // One flag carries both settings' tools.
  expect(started("claude", "corvi", "corvi")).toBe(
    "exec claude --disallowedTools AskUserQuestion,Agent,Workflow -- 'Go'",
  );
  // No flag for the others: opencode is denied its own in the pane's config, pi and agy are told.
  expect(started("pi", "none")).toBe("exec pi -- 'Go'");
});

test("a harness window started on a prompt takes it on its command line, quoted as one word", () => {
  const prompt = "Follow the change's workflow.\r\nRead it first.\u0007";
  // A carriage return becomes a newline and a control character is dropped; an apostrophe is quoted.
  const word = `'Follow the change'\\''s workflow.\nRead it first.'`;
  expect(harnessWindowCommand({ harness: "pi", fields: {} as never }, { directory: "/w", prompt })).toBe(
    `exec pi -- ${word}`,
  );
  expect(
    harnessWindowCommand(
      { harness: "pi", fields: {} as never },
      { directory: "/w", warningsLine: "a warning", prompt },
    ),
  ).toBe(`printf '%s\\n' 'a warning'; exec pi -- ${word}`);
  expect(
    harnessWindowCommand(
      { harness: "claude", fields: { model: "opus" } as never },
      { directory: "/w", prompt },
    ),
  ).toBe(`exec claude --model 'opus' -- ${word}`);
  expect(
    harnessWindowCommand({ harness: "antigravity", fields: {} as never }, { directory: "/w", prompt }),
  ).toBe(`exec agy '--settings' '{"trustedWorkspaces":["/w"]}' -i ${word}`);
  const opencode = harnessWindowCommand(
    { harness: "opencode", fields: {} as never },
    { directory: "/w", prompt },
  );
  expect(opencode.startsWith("exec opencode ")).toBe(true);
  expect(opencode.endsWith(` --prompt ${word}`)).toBe(true);
});

test("a prompted opencode window opens a session made with its model first", () => {
  const oc = { harness: "opencode" as const, fields: { model: "zai/glm-5.3" } as never };
  const viaPlugin = harnessWindowCommand(oc, {
    directory: "/w",
    prompt: "Fix it",
    newSession: { id: "ses_new", extensionInstalled: true },
    warningsLine: "careful",
  });
  expect(viaPlugin.startsWith(`printf '%s\\n' 'careful'; exec 'sh' '-c' `)).toBe(true);
  expect(viaPlugin).toContain("opencode api --standalone session.create");
  expect(viaPlugin).toEndWith(
    ` 'opencode' 'ses_new' '{"id":"ses_new","model":{"providerID":"zai","id":"glm-5.3"},"location":{"directory":"/w"}}' 'Fix it'`,
  );
  // Without the plugin, opencode's own `--prompt` submits it.
  expect(
    harnessWindowCommand(oc, {
      directory: "/w",
      prompt: "Fix it",
      newSession: { id: "ses_new", extensionInstalled: false },
    }),
  ).toEndWith(` '--prompt' 'Fix it'`);
  // Without a prompt, or when resuming, it opens as before.
  const plain = (options: object): string =>
    harnessWindowCommand(oc, {
      directory: "/w",
      newSession: { id: "ses_new", extensionInstalled: true },
      ...options,
    });
  expect(plain({})).toBe("exec opencode --standalone");
  expect(plain({ prompt: "Fix it", resumeSessionId: "ses_old" })).toBe(
    "exec opencode --standalone --session 'ses_old' --prompt 'Fix it'",
  );
});

test("an antigravity window runs agy with the window's directory trusted for the session", () => {
  // The directory is quoted for the shell like every other word, apostrophes included.
  expect(
    harnessWindowCommand({ harness: "antigravity", fields: {} as never }, { directory: "/work/it's" }),
  ).toBe(`exec agy '--settings' '{"trustedWorkspaces":["/work/it'\\''s"]}'`);
  expect(
    harnessWindowCommand(
      { harness: "antigravity", fields: { model: "gemini-4-neon", effort: "max" } as never },
      { directory: "/w" },
    ),
  ).toBe(`exec agy '--settings' '{"trustedWorkspaces":["/w"]}' '--model' 'gemini-4-neon' '--effort' 'max'`);
  // A level agy does not accept is reported on the profile, not passed.
  expect(
    harnessWindowCommand({ harness: "antigravity", fields: { effort: "off" } as never }, { directory: "/w" }),
  ).toBe(`exec agy '--settings' '{"trustedWorkspaces":["/w"]}'`);
});

test("save regeneration gates a subagent on its pinned harness's chain", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "gate-a",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "gate-b",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const record = (id: string, harnessProfileKey: string): SubagentRecord => ({
    id,
    changeId: change.id,
    profile: "workspace:subagents/none",
    label: id,
    harnessProfileKey,
    harness: "pi",
    createdBy: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  });
  const a = record("gate-sub-a", "workspace:harnesses/gate-a");
  const b = record("gate-sub-b", "workspace:harnesses/gate-b");
  await runEffect(createInstance(changeDir(change), a));
  await runEffect(createInstance(changeDir(change), b));

  const launchedA = await runEffect(subagentHarnessProfileLaunch(change, a));
  const launchedB = await runEffect(subagentHarnessProfileLaunch(change, b));
  if (launchedA.dir === undefined || launchedB.dir === undefined) {
    throw new Error("expected subagent environments");
  }
  expect((await readSettings(launchedA.dir))["extensions"]).toEqual([corviExtensionDir()]);

  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "gate-b",
      text: reviewHarness("extensions: { mode: none, include: [footer] }"),
    }),
  );
  // B's chain reaches the saved file, A's does not: only B is regenerated.
  expect((await readSettings(launchedB.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
  expect((await readSettings(launchedA.dir))["extensions"]).toEqual([corviExtensionDir()]);
});

test("a pinned subagent is regenerated when its own profile is saved, or when a folder moves", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "pinned-env",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const profileFile = join(ownerDir(), "subagents", "overlaid.subagent.md");
  const profileText = (extensions: string): string =>
    `---\nlabel: Overlaid\nharness: pi\nextensions: ${extensions}\n---\nDo it.\n`;
  await mkdir(dirname(profileFile), { recursive: true });
  await writeFile(profileFile, profileText("{ mode: none }"));
  const pinned: SubagentRecord = {
    id: "overlaid-sub",
    changeId: change.id,
    profile: "workspace:subagents/overlaid",
    label: "Overlaid",
    harnessProfileKey: "workspace:harnesses/pinned-env",
    harness: "pi",
    createdBy: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  };
  await runEffect(createInstance(changeDir(change), pinned));
  const launched = await runEffect(subagentHarnessProfileLaunch(change, pinned));
  if (launched.dir === undefined) throw new Error("expected an environment");
  expect((await readSettings(launched.dir))["extensions"]).toEqual([corviExtensionDir()]);

  // Its profile's fields overlay the pinned harness: saving the profile reaches its environment.
  await writeFile(profileFile, profileText("{ mode: none, include: [footer] }"));
  await runEffect(regenerateAffected(["workspace:subagents/overlaid"]));
  expect((await readSettings(launched.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
  // A folder moved may have held it: everything is regenerated.
  await writeFile(profileFile, profileText("{ mode: none }"));
  await runEffect(regenerateAffected("all"));
  expect((await readSettings(launched.dir))["extensions"]).toEqual([corviExtensionDir()]);
});

test("a legacy subagent record without a pinned key is still regenerated from its profile", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "legacy-env",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  await mkdir(join(ownerDir(), "subagents"), { recursive: true });
  await writeFile(
    join(ownerDir(), "subagents", "legacy-profile.subagent.md"),
    "---\nlabel: Legacy profile\nbasedOnHarnessProfile: legacy-env\n---\nDo it.\n",
  );
  const legacy: SubagentRecord = {
    id: "legacy-sub",
    changeId: change.id,
    profile: "workspace:subagents/legacy-profile",
    label: "Legacy",
    harness: "pi",
    createdBy: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    log: [],
  };
  await runEffect(createInstance(changeDir(change), legacy));
  const launched = await runEffect(subagentHarnessProfileLaunch(change, legacy));
  if (launched.dir === undefined) throw new Error("expected an environment");
  expect((await readSettings(launched.dir))["extensions"]).toEqual([corviExtensionDir()]);

  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "legacy-env",
      text: reviewHarness("extensions: { mode: none, include: [footer] }"),
    }),
  );
  expect((await readSettings(launched.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
});

test("archiving removes the change's generated harness tree", async () => {
  reloadConfigSync();
  const launch = await runEffect(userHarnessProfileLaunch(change));
  if (launch.dir === undefined) throw new Error("expected a generated Pi environment");
  expect((await lstat(launch.dir)).isDirectory()).toBe(true);
  await runEffect(removeEnvironmentState(CHANGE_ID));
  expect(await lstat(launch.dir).catch(() => undefined)).toBeUndefined();
});

test("a harness window resumes a session by its harness's own flag", () => {
  const resume = (harness: "pi" | "claude" | "opencode", model?: string): string =>
    harnessWindowCommand(
      { harness, fields: (model === undefined ? {} : { model }) as never },
      { directory: "/w", settings: { questions: "harness" }, resumeSessionId: "it's-1" },
    );
  expect(resume("pi")).toBe("exec pi --session 'it'\\''s-1'");
  expect(resume("claude", "opus")).toBe("exec claude --model 'opus' --resume 'it'\\''s-1'");
  expect(resume("opencode")).toBe("exec opencode --standalone --session 'it'\\''s-1'");
  // agy cannot resume by id: it is never handed one.
  expect(
    harnessWindowCommand(
      { harness: "antigravity", fields: {} as never },
      { directory: "/w", settings: { questions: "harness" }, resumeSessionId: "s" },
    ),
  ).toBe(`exec agy '--settings' '{"trustedWorkspaces":["/w"]}'`);
  // The resume stands before the first message and after the flags; the warning line still comes first.
  expect(
    harnessWindowCommand(
      { harness: "pi", fields: {} as never },
      {
        directory: "/w",
        warningsLine: "a warning",
        prompt: "go on",
        settings: { questions: "harness" },
        resumeSessionId: "s-1",
      },
    ),
  ).toBe("printf '%s\\n' 'a warning'; exec pi --session 's-1' -- 'go on'");
  expect(
    harnessWindowCommand(
      { harness: "claude", fields: {} as never },
      { directory: "/w", prompt: "go on", settings: { questions: "corvi" }, resumeSessionId: "s-1" },
    ),
  ).toBe("exec claude --disallowedTools AskUserQuestion --resume 's-1' -- 'go on'");
});

test("a resumed session opens in the directory it ran in, with a profile of its own harness", async () => {
  reloadConfigSync();
  const opened: { directory: string; command: string; agentSession: unknown }[] = [];
  const fake = async (
    _owner: unknown,
    directory: string,
    command: string,
    options: { readonly agentSession?: unknown },
  ): Promise<string> => {
    opened.push({ directory, command, agentSession: options.agentSession });
    return "w-test";
  };
  const worktree = join(changeDir(change), "corvi");
  await runEffect(
    openHarnessWindow(
      change,
      { harnessProfile: "builtin:pi", directory: worktree, resume: { harness: "pi", sessionId: "s-1" } },
      fake as never,
    ),
  );
  expect(opened).toEqual([
    {
      directory: worktree,
      command: "exec pi --session 's-1'",
      agentSession: { harness: "pi", sessionId: "s-1" },
    },
  ]);

  const refused = async (body: Parameters<typeof openHarnessWindow>[1]): Promise<string> => {
    const result = await Effect.runPromise(Effect.result(openHarnessWindow(change, body, fake as never)));
    return result._tag === "Failure" ? result.failure.message : "opened";
  };
  expect(
    await refused({
      harnessProfile: "builtin:pi",
      directory: worktree,
      resume: { harness: "claude", sessionId: "s-1" },
    }),
  ).toContain("cannot be resumed");
  for (const directory of [
    undefined,
    "current",
    "/somewhere/else",
    `${changeDir(change)}-more`,
    `${changeDir(change)}/../../etc`,
  ]) {
    expect(
      await refused({
        harnessProfile: "builtin:pi",
        ...(directory === undefined ? {} : { directory }),
        resume: { harness: "pi", sessionId: "s-1" },
      }),
    ).toContain("inside the change");
  }
  expect(opened).toHaveLength(1);
});

afterAll(async () => {
  await rm(own, { recursive: true, force: true });
  if (previousConfig === undefined) delete process.env.CORVI_CONFIG;
  else process.env.CORVI_CONFIG = previousConfig;
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  reloadConfigSync();
});

test("a moved harness profile refreshes the directory shells started before the move still use", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "before-move",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const pinned = { ...change, userHarnessProfile: "workspace:harnesses/before-move" } as Change;
  const first = await runEffect(userHarnessProfileLaunch(pinned));
  if (first.dir === undefined) throw new Error("expected a generated Pi environment");

  // The move, as the configuration API makes it: the file under its new name, then regeneration
  // told which profile it was.
  await rm(join(ownerDir(), "harnesses", "before-move.harness.md"));
  await writeFile(
    join(ownerDir(), "harnesses", "after-move.harness.md"),
    reviewHarness("extensions: { mode: none, include: [footer] }"),
  );
  await runEffect(
    regenerateAffected(
      ["workspace:harnesses/before-move", "workspace:harnesses/after-move"],
      [
        {
          from: { source: "workspace", origin: "default", id: "harnesses/before-move" },
          to: "workspace:harnesses/after-move",
        },
      ],
    ),
  );
  expect((await readSettings(first.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
  await rm(join(ownerDir(), "harnesses", "after-move.harness.md"));
});

test("saving a harness profile a change names by its key regenerates it, beside a twin of its name", async () => {
  reloadConfigSync();
  await writeChangeRecord();
  // A twin in a folder makes the bare name two files'; the change names the top one by key.
  const team = join(ownerDir(), "harnesses", "team");
  await mkdir(team, { recursive: true });
  await writeFile(join(team, "pinned-twin.harness.md"), reviewHarness("extensions: { mode: none }"));
  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "pinned-twin",
      text: reviewHarness("extensions: { mode: none }"),
    }),
  );
  const pinned = { ...change, userHarnessProfile: "workspace:harnesses/pinned-twin" } as Change;
  const first = await runEffect(userHarnessProfileLaunch(pinned));
  if (first.dir === undefined) throw new Error("expected a generated Pi environment");
  expect(first.dir).toContain(join("workspace", "default", "harnesses-x2fpinned-twin"));

  await runEffect(
    writeHarnessProfileFile({
      scope: "workspace",
      id: "pinned-twin",
      text: reviewHarness("extensions: { mode: none, include: [footer] }"),
    }),
  );
  expect((await readSettings(first.dir))["extensions"]).toEqual([
    join(agentDir, "extensions", "footer"),
    corviExtensionDir(),
  ]);
  await rm(team, { recursive: true });
  await rm(join(ownerDir(), "harnesses", "pinned-twin.harness.md"));
});
