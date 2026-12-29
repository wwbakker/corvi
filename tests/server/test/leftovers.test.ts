/** What lies in the folder of the changes and belongs to none: found, and deleted without losing work. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "../src/api.ts";
import { changeWith, commit, worktree } from "../src/checkouts.ts";
import { git, repository } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const corvi = suite("suite-leftovers", { config: { extensions: ["leftovers"] } });
const { api } = corvi;

let shop = "";
beforeAll(async () => {
  shop = await repository(corvi.root(), "shop");
});

const LIST = "/api/ext/leftovers/list";
const at = (...path: string[]): string => join(corvi.root(), "changes", ...path);
type Leftover = { name: string; path: string; kilobytes: number; entries: object[] };
const list = async (): Promise<Leftover[]> => (await api.get(LIST)).body;
const names = async (): Promise<string[]> => (await list()).map(({ name }) => name);
const remove = (name: string): Promise<Answer> => api.delete(`${LIST}/${encodeURIComponent(name)}`);
const page = async (): Promise<unknown> =>
  (await api.get("/api/pages")).body.pages.find(({ id }: { id: string }) => id === "leftovers");
/** Lose the record of a change, so that its folder belongs to none. */
const orphan = (id: string): Promise<void> => rm(at(id, "change.json"));

test("a folder without a change is left over, and only then is there a page for it", async () => {
  const shown = { id: "leftovers", title: "Leftovers", extension: "leftovers" };
  await changeWith(api, "ALIVE", worktree(shop));
  expect(await list()).toEqual([]);
  expect(await page()).toEqual({ ...shown, empty: true });

  await corvi.write("changes/SMALL/notes.txt", "x");
  await corvi.write("changes/LARGE/target/build.jar", "x".repeat(300_000));
  await corvi.write("changes/a file", "x");
  expect(await page()).toEqual({ ...shown, empty: false });
  // The largest first: that is what someone is here for.
  expect(await list()).toEqual([
    {
      name: "LARGE",
      path: at("LARGE"),
      kilobytes: expect.any(Number),
      entries: [{ name: "target", directory: true }],
    },
    {
      name: "SMALL",
      path: at("SMALL"),
      kilobytes: expect.any(Number),
      entries: [{ name: "notes.txt", directory: false }],
    },
  ]);
  expect((await list())[0]!.kilobytes).toBeGreaterThanOrEqual(290);

  const stream = await corvi.events();
  await stream.next(({ event }) => event === "open");
  const heard = stream.received.length;
  const removed = await remove("LARGE");
  expect(removed.status).toBe(200);
  expect(removed.body.map(({ name }: Leftover) => name)).toEqual(["SMALL"]);
  expect(existsSync(at("LARGE"))).toBe(false);
  await stream.next(({ event }) => event === "changes", heard);
  expect((await remove("SMALL")).body).toEqual([]);
  expect(await page()).toEqual({ ...shown, empty: true });
  // Someone else was first.
  expect((await remove("SMALL")).status).toBe(200);
});

// macOS has no such names.
test.skipIf(process.platform === "darwin")(
  "a folder with a file name that is no UTF-8 is deleted too",
  async () => {
    await corvi.write("changes/ODD/notes.txt", "x");
    // As an old Windows program or a zip file can leave one.
    await writeFile(Buffer.concat([Buffer.from(`${at("ODD")}/caf`), Buffer.from([0xe9])]), "x");
    expect(await names()).toContain("ODD");
    expect((await remove("ODD")).status).toBe(200);
    expect(existsSync(at("ODD"))).toBe(false);
  },
);

test("a finished change leaves nothing over", async () => {
  await changeWith(api, "DONE", worktree(shop));
  expect((await api.post("/api/changes/DONE/cancel", {})).status).toBe(200);
  expect(await names()).not.toContain("DONE");
});

test("a change is not deleted this way, nor anything outside the folder of the changes", async () => {
  await corvi.write("outside/kept.txt", "x");
  for (const name of ["ALIVE", "../outside", "ALIVE/../../outside"])
    expect([name, (await remove(name)).status]).toEqual([name, 400]);
  expect(existsSync(at("ALIVE", "shop"))).toBe(true);
  expect(existsSync(join(corvi.root(), "outside", "kept.txt"))).toBe(true);
});

test("a worktree in it is named as one, and its repository forgets it", async () => {
  await changeWith(api, "TREE", worktree(shop));
  await orphan("TREE");
  const [left] = await list();
  expect(left?.entries).toContainEqual({ name: "shop", directory: true, git: "worktree" });
  expect((await remove("TREE")).status).toBe(200);
  expect(await git(shop, "worktree", "list")).not.toContain("TREE");
  // The branch stays, and can have a worktree again.
  await changeWith(api, "TREE", worktree(shop));
  expect(await git(at("TREE", "shop"), "branch", "--show-current")).toBe("TREE");
});

test("a clone in it gives its commits to its repository before it goes", async () => {
  await changeWith(api, "CLONE", worktree(shop, { kind: "clone" }));
  await commit(at("CLONE", "shop"), { "work.txt": "work\n" }, "only in the clone");
  await orphan("CLONE");
  const [left] = await list();
  expect(left?.entries).toContainEqual({ name: "shop", directory: true, git: "repository" });
  expect((await remove("CLONE")).status).toBe(200);
  expect(existsSync(at("CLONE"))).toBe(false);
  expect(await git(shop, "log", "-1", "--format=%s", "CLONE")).toBe("only in the clone");
});

test("a clone that cannot give its commits away stops it, and nothing is deleted", async () => {
  await changeWith(api, "KEPT", worktree(shop, { kind: "clone" }));
  await commit(at("KEPT", "shop"), { "work.txt": "work\n" });
  await git(at("KEPT", "shop"), "config", "corvi.source", join(corvi.root(), "nowhere"));
  await orphan("KEPT");
  expect((await remove("KEPT")).status).toBe(400);
  expect(existsSync(at("KEPT", "shop", "work.txt"))).toBe(true);
  expect(await names()).toEqual(["KEPT"]);
});
