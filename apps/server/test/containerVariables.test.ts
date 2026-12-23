import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { containerVariables, setContainerVariable } from "../src/settings/server/containerVariables.ts";
import { configPath } from "../src/workspace/server/index.ts";
import { runEffect, useOwnConfig, writeTestConfig } from "./helpers.ts";

/** The values a container profile's variables have, set beside the profile: whose they are, and that a
 * value goes in and never comes out. */
await useOwnConfig("container-variables");

const stored = async (): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(configPath(), "utf8")) as Record<string, unknown>;

test("a value is the workspace's own, over the one every workspace has", async () => {
  writeTestConfig({
    containerVariables: { SHARED: "all" },
    workspaces: [
      { id: "home", name: "Home" },
      { id: "client", name: "Client", settings: { containerVariables: { NPM_TOKEN: "theirs" } } },
    ],
  });
  const set = await runEffect(setContainerVariable({ workspace: "home", name: "SHARED", value: "mine" }));
  expect(set).toEqual({ own: ["SHARED"], shared: ["SHARED"] });
  expect(await stored()).toMatchObject({
    containerVariables: { SHARED: "all" },
    workspaces: [
      { id: "home", settings: { containerVariables: { SHARED: "mine" } } },
      { id: "client", settings: { containerVariables: { NPM_TOKEN: "theirs" } } },
    ],
  });
  expect(await runEffect(setContainerVariable({ workspace: "home", name: "SHARED" }))).toEqual({
    own: [],
    shared: ["SHARED"],
  });
  expect(runEffect(containerVariables("nowhere"))).rejects.toThrow('there is no workspace "nowhere"');
});

test("the only workspace, configured nowhere, sets and forgets its own", async () => {
  writeTestConfig({});
  expect(
    await runEffect(setContainerVariable({ workspace: "default", name: "NPM_TOKEN", value: "x" })),
  ).toEqual({ own: ["NPM_TOKEN"], shared: [] });
  expect((await stored())["containerVariables"]).toEqual({ NPM_TOKEN: "x" });
  expect(await runEffect(setContainerVariable({ workspace: "default", name: "NPM_TOKEN" }))).toEqual({
    own: [],
    shared: [],
  });
});
