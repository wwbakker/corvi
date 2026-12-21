import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { settingsContainerProfileChoices } from "../src/terminals/server/containerProfiles.ts";
import { runEffect, useOwnConfig } from "./helpers.ts";

/**
 * What Settings › Workers offers as container profiles: at the global level the built-ins whatever
 * a workspace does with them, then each workspace's own; for a workspace, what that workspace has.
 */
const config = await useOwnConfig("container-profile-choices", {
  workspaces: [
    { id: "default", name: "Default" },
    { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "w" } },
  ],
});
const profiles = join(config, "workspaces", "default", "containers");
await mkdir(profiles, { recursive: true });
// The workspace has a `default` of its own, turned off (which answers the bare name there), and a
// profile of its own.
await writeFile(join(profiles, "default.container.md"), "---\nlabel: Mine\nimage: x\nenabled: false\n---\n");
await writeFile(join(profiles, "node.container.md"), "---\nlabel: Node\nimage: node:24\n---\n");

test("the global picker always offers the built-ins, and then each local workspace's own", async () => {
  const global = await runEffect(settingsContainerProfileChoices(undefined));
  expect(global.map((one) => [one.reference, one.key, one.label])).toEqual([
    ["default", "builtin:default", "Corvi's own (Node, git, the agent programs)"],
    ["node", "workspace:containers/node", "Node"],
  ]);
  // At the global level the built-in's bare name names it.
  expect(global[0]?.names).toEqual(["default", "builtin:default"]);
});

test("a workspace's picker offers what it has; a remote one's, the built-ins", async () => {
  const own = await runEffect(settingsContainerProfileChoices("default"));
  // The built-in is still there by its key; the workspace's own `default` is off, so not offered.
  expect(own.map((one) => [one.reference, one.key])).toEqual([
    ["builtin:default", "builtin:default"],
    ["node", "workspace:containers/node"],
  ]);
  // What a stored reference may say of each: the built-in's bare name answers the workspace's own
  // file there; the workspace's is named by its name, path and key, each with or without a source.
  expect(own.map((one) => one.names)).toEqual([
    ["builtin:default"],
    ["node", "containers/node", "workspace:node", "workspace:containers/node"],
  ]);
  const remote = await runEffect(settingsContainerProfileChoices("far"));
  expect(remote.map((one) => one.key)).toEqual(["builtin:default"]);
});
