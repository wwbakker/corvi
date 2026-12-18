/**
 * The shipped files read where they ship: a workspace with no files of its own lists every kind's
 * built-ins, and each is named by its name (a flat file's path is its name) and by its
 * `builtin:` key. Nothing is copied anywhere for that.
 */
import { afterAll, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { Change } from "@corvi/changes/record";
import { resolveReference, type ScopedFileInput } from "@corvi/markdown/scoped";
import { promptDiscoveryFor } from "../src/scripts-and-prompts/server/run.ts";
import { discoverFor } from "../src/change-workflow/server/workflow.ts";
import { harnessProfileDiscoveryFor } from "../src/harnesses/server/selection.ts";
import { discoveryFor as subagentDiscoveryFor } from "../src/subagents/server/run.ts";
import { reloadConfigSync } from "../src/workspace/server/index.ts";
import { rememberEnv, runEffect, testTempDir } from "./helpers.ts";

const restoreEnv = rememberEnv("CORVI_CONFIG");
const own = await testTempDir("builtins-in-place");
process.env.CORVI_CONFIG = join(own, "config.json");
reloadConfigSync();

afterAll(async () => {
  restoreEnv();
  reloadConfigSync();
  await rm(own, { recursive: true, force: true });
});

const change = {
  id: "BUILTINS-IN-PLACE",
  branch: "builtins-in-place",
  workspace: "default",
  checkouts: [],
  state: "Implementation",
  createdAt: "2026-01-01T00:00:00.000Z",
  formatVersion: 2,
} as unknown as Change;

/** The key a reference names among some discovered files, or undefined. */
const named = (
  files: readonly (ScopedFileInput & { readonly key: string })[],
  reference: string,
): string | undefined => {
  const match = resolveReference(
    files.map((file) => ({ file, key: file.key })),
    reference,
  );
  return match.kind === "one" ? match.entry.key : undefined;
};

test("a workspace with no files of its own lists and names the shipped files of every kind", async () => {
  const prompts = await runEffect(promptDiscoveryFor(change));
  const harnesses = await runEffect(harnessProfileDiscoveryFor(change));
  const subagents = await runEffect(subagentDiscoveryFor(change));
  const workflows = await runEffect(discoverFor(change));
  const kinds = [
    { name: "brief", listed: prompts.entries, all: prompts.all },
    { name: "workflow", listed: prompts.entries, all: prompts.all },
    { name: "claude", listed: harnesses.profiles, all: harnesses.all },
    { name: "reviewer", listed: subagents.profiles, all: subagents.all },
    { name: "plan", listed: workflows.steps, all: workflows.allSteps },
    { name: "feature", listed: workflows.templates, all: workflows.allTemplates },
  ];
  for (const { name, listed, all } of kinds) {
    const key = `builtin:${name}`;
    expect(listed.filter((one) => one.id === name).map((one) => one.key)).toEqual([key]);
    expect(named(all, name)).toBe(key);
    expect(named(all, key)).toBe(key);
  }
  // Read in place: the config directory holds no copy of any of them.
  const left = await readdir(own).catch(() => [] as string[]);
  expect(left.filter((entry) => entry !== "config.json")).toEqual([]);
});
