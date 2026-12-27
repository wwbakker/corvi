import { expect, test } from "bun:test";

import { orchestratorHarnessProfileKey } from "../src/harnesses/server/env.ts";
import { awaitStatusChange } from "../src/orchestrator/server/await.ts";
import { createProject } from "../src/projects/server/store.ts";
import { orchestratorStatus } from "../src/orchestrator/server/status.ts";
import { orchestratorSettings, writeOrchestratorSettings } from "../src/orchestrator/server/settings.ts";
import { writeSettings } from "../src/settings/server/index.ts";
import {
  configFileIntact,
  readFileSync,
  runtimeConfig,
  workspaceById,
} from "../src/workspace/server/index.ts";
import { runEffect, withEnv, writeTestConfig } from "./helpers.ts";

/**
 * The Orchestrator tab's settings: the caps, the cooldown and the harness profile, read and
 * written at one workspace's own level. A value is the workspace's; null hands it back to the
 * global level; a value the settings' rules refuse writes nothing.
 */

test("the tab's settings are the workspace's own, over the global ones, and null inherits again", async () => {
  writeTestConfig({
    orchestratorMaxActive: 5,
    harnessProfileDefaults: { user: "workspace:everyday" },
    workspaces: [{ id: "work", name: "Work", settings: { env: { KEEP: "me" } } }],
  });
  const before = await runEffect(orchestratorSettings(workspaceById("work")));
  expect(before).toEqual({
    workspace: "work",
    own: {},
    effective: { maxActive: 5, cooldownSeconds: 60, harnessProfile: "workspace:everyday" },
  });

  const written = await runEffect(
    writeOrchestratorSettings(workspaceById("work"), {
      maxActive: 2,
      maxOpen: 4,
      cooldownSeconds: 0,
      harnessProfile: "workspace:opus",
    }),
  );
  expect(written.own).toEqual({
    maxActive: 2,
    maxOpen: 4,
    cooldownSeconds: 0,
    harnessProfile: "workspace:opus",
  });
  expect(written.effective).toEqual({
    maxActive: 2,
    maxOpen: 4,
    cooldownSeconds: 0,
    harnessProfile: "workspace:opus",
  });
  expect(await runEffect(orchestratorHarnessProfileKey(workspaceById("work")))).toBe("workspace:opus");
  // Only the orchestrator's keys moved: the workspace's other settings are as they were.
  expect(readFileSync().workspaces?.[0]?.settings).toEqual({
    env: { KEEP: "me" },
    orchestratorMaxActive: 2,
    orchestratorMaxOpen: 4,
    orchestratorCooldownSeconds: 0,
    orchestratorHarnessProfile: "workspace:opus",
  });

  const cleared = await runEffect(
    writeOrchestratorSettings(workspaceById("work"), {
      maxActive: null,
      maxOpen: null,
      harnessProfile: null,
    }),
  );
  expect(cleared.own).toEqual({ cooldownSeconds: 0 });
  expect(cleared.effective).toEqual({
    maxActive: 5,
    cooldownSeconds: 0,
    harnessProfile: "workspace:everyday",
  });
});

test("a value the settings refuse writes nothing, and a workspace the file does not list is added to it", async () => {
  writeTestConfig({});
  const workspace = workspaceById("default");
  await expect(runEffect(writeOrchestratorSettings(workspace, { maxActive: 0 }))).rejects.toThrow(
    "orchestratorMaxActive must be a whole number, at least 1",
  );
  await expect(runEffect(writeOrchestratorSettings(workspace, { cooldownSeconds: -1 }))).rejects.toThrow(
    "orchestratorCooldownSeconds must be a whole number, 0 or more",
  );
  expect(readFileSync().workspaces).toBeUndefined();

  const written = await runEffect(writeOrchestratorSettings(workspace, { maxOpen: 3 }));
  expect(written.own).toEqual({ maxOpen: 3 });
  expect(readFileSync().workspaces?.map((entry) => entry.id)).toEqual([workspace.id]);
});

test("the settings page clears a global orchestrator number with null, and the write drops it", async () => {
  writeTestConfig({ orchestratorMaxActive: 2, orchestratorMaxOpen: 4, orchestratorCooldownSeconds: 10 });
  expect(runtimeConfig().orchestratorMaxOpen).toBe(4);
  // As the page saves: the draft's other keys as they are, the cleared ones as null.
  await runEffect(
    writeSettings({
      orchestratorMaxActive: null,
      orchestratorMaxOpen: null,
      orchestratorCooldownSeconds: null,
      orchestratorHarnessProfile: "",
    }),
  );
  // Everything was cleared: the file is an empty object, still JSON, not the text "undefined".
  expect(await runEffect(configFileIntact())).toBe(true);
  const file = readFileSync();
  expect(file).not.toHaveProperty("orchestratorMaxActive");
  expect(file).not.toHaveProperty("orchestratorMaxOpen");
  expect(file).not.toHaveProperty("orchestratorCooldownSeconds");
  expect(file).not.toHaveProperty("orchestratorHarnessProfile");
  expect(runtimeConfig().orchestratorMaxActive).toBe(3);
  expect(runtimeConfig()).not.toHaveProperty("orchestratorMaxOpen");
  expect(runtimeConfig().orchestratorCooldownSeconds).toBe(60);
});

test("a workspace's last orchestrator setting cleared leaves no empty settings, and a remote workspace is refused", async () => {
  writeTestConfig({
    workspaces: [
      { id: "work", name: "Work", settings: { orchestratorMaxOpen: 2 } },
      { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "w" } },
    ],
  });
  await runEffect(writeOrchestratorSettings(workspaceById("work"), { maxOpen: null }));
  expect(readFileSync().workspaces?.find((entry) => entry.id === "work")).toEqual({
    id: "work",
    name: "Work",
  });

  await expect(runEffect(writeOrchestratorSettings(workspaceById("far"), { maxOpen: 2 }))).rejects.toThrow(
    "is hosted on another server",
  );
  expect(readFileSync().workspaces?.find((entry) => entry.id === "far")).not.toHaveProperty("settings");
});

test("a parked wait wakes when the workspace's own cap is written, not only at its horizon", async () => {
  writeTestConfig({ workspaces: [{ id: "parked", name: "Parked" }] });
  await withEnv({ CORVI_ORCHESTRATOR_AWAIT_MS: "10000", CORVI_ORCHESTRATOR_RECHECK_MS: "50" }, async () => {
    // The wait is given the revision read before the write, so the write is a change to it
    // whether it lands before the wait's first read or while it is parked.
    const { id } = await runEffect(createProject("parked", { title: "Parked" }));
    const before = await runEffect(orchestratorStatus(workspaceById("parked"), id));
    const started = Date.now();
    const parked = runEffect(awaitStatusChange(workspaceById("parked"), id, before.revision));
    await runEffect(writeOrchestratorSettings(workspaceById("parked"), { maxActive: 1 }));
    const answer = await parked;
    expect(answer.outcome).toBe("changed");
    expect(answer.status.maxActive).toBe(1);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
