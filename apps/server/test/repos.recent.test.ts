import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { recentRepositories } from "../src/workspace/server/index.ts";
import type { Workspace } from "@corvi/configuration/config";
import { runEffect, testTempDir, withRuntimeConfig } from "./helpers.ts";

/**
 * The repository browser's recent strip: the repositories a workspace's changes used, most
 * recently active change first, each once, and only those that are still a checkout. Derived
 * from the change records, so these tests hand it records and a filesystem, nothing else.
 */
let tmp: string;
const personal: Workspace = { id: "personal", name: "Personal" };
const client: Workspace = { id: "client", name: "Client" };

const repo = (name: string): string => join(tmp, name);
type ChangeLike = {
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly workspace?: string;
  readonly checkouts?: readonly { readonly path: string }[];
};
const change = (createdAt: string, paths: string[], workspace?: string): ChangeLike => ({
  createdAt,
  workspace,
  checkouts: paths.map((path) => ({ path })),
});

beforeAll(async () => {
  tmp = await testTempDir("recent");
  for (const name of ["alpha", "beta", "gamma", "delta"])
    await mkdir(join(tmp, name, ".git"), { recursive: true });
  // A worktree keeps .git as a file, and it is still a repository.
  await mkdir(join(tmp, "worktree"), { recursive: true });
  await writeFile(join(tmp, "worktree", ".git"), "gitdir: elsewhere\n");
  // A directory that is no longer a checkout, and one that is gone altogether.
  await mkdir(join(tmp, "plain"), { recursive: true });
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const recent = (changes: ChangeLike[], workspace: Workspace): Promise<string[]> =>
  withRuntimeConfig({ workspaces: [personal, client] }, async () =>
    (await runEffect(recentRepositories(changes, workspace))).entries.map((e) => e.name),
  );

test("recentRepositories: most recently active change first, each repository once", async () => {
  const changes = [
    change("2026-12-01T00:00:00.000Z", [repo("alpha"), repo("beta")]),
    change("2026-12-03T00:00:00.000Z", [repo("gamma"), repo("alpha")]),
    change("2026-12-02T00:00:00.000Z", [repo("worktree")]),
  ];
  expect(await recent(changes, personal)).toEqual(["gamma", "alpha", "worktree", "beta"]);
});

test("recentRepositories: a change started or finished later counts from then, not from its creation", async () => {
  const changes = [
    // Created first, but started last: the work on it is the newest.
    { ...change("2026-11-01T00:00:00.000Z", [repo("alpha")]), startedAt: "2026-12-05T00:00:00.000Z" },
    change("2026-12-03T00:00:00.000Z", [repo("beta")]),
    // Started before beta was created, finished after it.
    {
      ...change("2026-11-02T00:00:00.000Z", [repo("gamma")]),
      startedAt: "2026-11-03T00:00:00.000Z",
      completedAt: "2026-12-04T00:00:00.000Z",
    },
    // An older fact never pulls a change back behind its own creation.
    { ...change("2026-12-02T00:00:00.000Z", [repo("delta")]), startedAt: "2026-11-01T00:00:00.000Z" },
  ];
  expect(await recent(changes, personal)).toEqual(["alpha", "gamma", "beta", "delta"]);
});

test("recentRepositories: only the workspace's own changes, and a change without one is the default's", async () => {
  const changes = [
    change("2026-12-01T00:00:00.000Z", [repo("alpha")]),
    change("2026-12-02T00:00:00.000Z", [repo("beta")], "personal"),
    change("2026-12-03T00:00:00.000Z", [repo("gamma")], "client"),
  ];
  expect(await recent(changes, personal)).toEqual(["beta", "alpha"]);
  expect(await recent(changes, client)).toEqual(["gamma"]);
});

test("recentRepositories: a path that is no longer a checkout is not offered", async () => {
  const changes = [
    change("2026-12-02T00:00:00.000Z", [repo("plain"), repo("gone")]),
    change("2026-12-01T00:00:00.000Z", [repo("delta")]),
    change("2026-11-30T00:00:00.000Z", []),
    { createdAt: "2026-11-29T00:00:00.000Z" },
  ];
  expect(await recent(changes, personal)).toEqual(["delta"]);
  const entries = await withRuntimeConfig({ workspaces: [personal] }, () =>
    runEffect(recentRepositories(changes, personal)),
  );
  expect(entries.entries).toEqual([{ path: repo("delta"), name: "delta", isRepo: true }]);
});

test("recentRepositories: at most eight", async () => {
  const names = Array.from({ length: 10 }, (_, i) => `many-${i}`);
  for (const name of names) await mkdir(join(tmp, name, ".git"), { recursive: true });
  const changes = names.map((name, i) =>
    change(`2026-11-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`, [repo(name)]),
  );
  expect(await recent(changes, personal)).toEqual(names.slice(2).reverse());
});
