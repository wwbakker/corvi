import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  rootQuery,
  type DeletionAssessment,
  type FileContent,
  type FilePlaced,
  type FileRootRef,
  type TreeListing,
} from "@corvi/contracts/files";

import { PROJECT_FILE } from "@corvi/contracts/projects";

import { filesRoutes } from "../src/files/routes.ts";
import { projectsRoutes } from "../src/projects/routes.ts";
import { rememberEnv, routeFetchOf, runSh, testTempDir, useOwnConfig } from "./helpers.ts";

/** The file API on a project's folder: the rules of a checkout, since a project is a repository, and one
 * of its own, for the file that makes it a project. */

const fetchRoute = routeFetchOf({ ...filesRoutes, ...projectsRoutes });
const ROOT: FileRootRef = { _tag: "project", workspace: "work", project: "notes" };
let tmp: string;
let folder: string;
let config: string;
let restore: () => void;

const send = (route: string, method: string, body: object): Promise<Response> =>
  fetchRoute(route, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
const get = (route: string, query = "", method = "GET", root = ROOT): Promise<Response> =>
  fetchRoute(`/api/files${route}?${rootQuery(root).toString()}&${query}`, { method });
const named = (file: string): string => `file=${encodeURIComponent(file)}`;
const names = async (dir = ""): Promise<readonly string[]> =>
  ((await (await get("/list", `dir=${dir}`)).json()) as TreeListing).entries.map((entry) => entry.path);
const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;
const gone = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    () => true,
  );

beforeAll(async () => {
  restore = rememberEnv("CORVI_PROJECTS", "CORVI_CONFIG");
  tmp = await testTempDir("file-api-projects");
  process.env.CORVI_PROJECTS = tmp;
  config = await useOwnConfig("file-api-projects-config", {
    workspaces: [
      { id: "work", name: "Work" },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  });
  expect((await send("/api/projects?workspace=work", "POST", { title: "Notes" })).status).toBe(201);
  folder = join(tmp, "work", "notes");
  await writeFile(join(folder, ".gitignore"), "out/\n");
  await mkdir(join(folder, "out"));
  await writeFile(join(folder, "out", "log.txt"), "ignored\n");
  await writeFile(join(tmp, "secret.txt"), "outside\n");
  await symlink(join(tmp, "secret.txt"), join(folder, "escape.txt"));
});

afterAll(async () => {
  restore();
  await rm(tmp, { recursive: true, force: true });
  await rm(config, { recursive: true, force: true });
});

test("its files are listed as git has them, made, saved against their revision, moved and deleted", async () => {
  expect(await names()).toEqual([".gitignore", "escape.txt", "PROJECT.md"]);
  const made = await send("/api/files/create", "POST", { root: ROOT, file: "ideas/one.md", content: "a\n" });
  expect(((await made.json()) as FilePlaced).file).toBe("ideas/one.md");
  expect(await names("ideas")).toEqual(["ideas/one.md"]);
  const ignored = await send("/api/files/create", "POST", { root: ROOT, file: "out/two.txt" });
  expect(((await ignored.json()) as FilePlaced).ignored).toBe(true);

  const read = (await (await get("/read", named("ideas/one.md"))).json()) as FileContent;
  if (read._tag !== "Text") throw new Error("the file is text");
  const save = (text: string): Promise<Response> =>
    send("/api/files/save", "PUT", { root: ROOT, file: "ideas/one.md", text, baseRevision: read.revision });
  expect((await save("b\n")).status).toBe(200);
  expect((await save("c\n")).status).toBe(409);
  expect(await readFile(join(folder, "ideas", "one.md"), "utf8")).toBe("b\n");

  expect(
    (await send("/api/files/move", "POST", { root: ROOT, from: "ideas/one.md", to: "first.md" })).status,
  ).toBe(200);
  // What a delete would lose is git's answer: a file it has never seen is lost.
  const asked = (await (await get("/deletion", named("first.md"))).json()) as DeletionAssessment;
  expect(asked.lost).toEqual([{ path: "first.md", reason: "untracked" }]);
  await runSh(["git", "add", "first.md"], folder);
  const staged = (await (await get("/deletion", named("first.md"))).json()) as DeletionAssessment;
  expect(staged.lost).toEqual([]);
  expect((await get("", `${named("first.md")}&revision=${staged.revision}`, "DELETE")).status).toBe(200);
  expect(await gone(join(folder, "first.md"))).toBe(true);
});

test("nothing outside the folder is reached, nor its .git", async () => {
  for (const file of ["../../secret.txt", "/etc/hostname", "escape.txt", ".git/config"])
    expect((await get("/read", named(file))).status).toBe(400);
  const write = await send("/api/files/create", "POST", { root: ROOT, file: "../stray/PROJECT.md" });
  expect(write.status).toBe(400);
  for (const project of ["nowhere", "../work/notes", ".."])
    expect((await get("/list", "", "GET", { _tag: "project", workspace: "work", project })).status).toBe(404);
});

test("PROJECT.md is edited here, and stays where it is", async () => {
  const refused = await send("/api/files/move", "POST", { root: ROOT, from: "PROJECT.md", to: "old.md" });
  expect(refused.status).toBe(400);
  expect(await errorOf(refused)).toContain("archive the project instead");
  expect((await get("/deletion", named("PROJECT.md"))).status).toBe(400);
  expect(
    (await send("/api/files/save", "PUT", { root: ROOT, file: "PROJECT.md", text: "---\ntitle: Now\n---\n" }))
      .status,
  ).toBe(200);
  const project = await fetchRoute("/api/projects/notes?workspace=work");
  expect(await project.json()).toMatchObject({ id: "notes", title: "Now" });
});

test("a project made by hand inside another repository shows and moves its own files alone", async () => {
  await runSh(["git", "init", "--quiet"], tmp);
  const byHand = join(tmp, "work", "by-hand");
  await mkdir(byHand);
  await writeFile(join(byHand, PROJECT_FILE), "---\ntitle: By hand\n---\n");
  await writeFile(join(byHand, "a.md"), "a\n");
  const root: FileRootRef = { _tag: "project", workspace: "work", project: "by-hand" };
  const { entries } = (await (await get("/list", "dir=", "GET", root)).json()) as TreeListing;
  expect(entries.map((entry) => entry.path).toSorted()).toEqual([PROJECT_FILE, "a.md"]);
  expect(await gone(join(byHand, ".git"))).toBe(false);
  await runSh(["git", "add", "a.md"], byHand);
  const moved = await send("/api/files/move", "POST", { root, from: "a.md", to: "b.md", git: true });
  expect(moved.status).toBe(200);
  expect((await runSh(["git", "ls-files"], byHand)).stdout.trim()).toBe("b.md");
  expect((await runSh(["git", "ls-files"], tmp)).stdout.trim()).toBe("");
});

test("a workspace that is not here has no files here, whatever folders there are", async () => {
  for (const [workspace, status] of [
    ["far", 400],
    ["unknown", 404],
  ] as const) {
    await mkdir(join(tmp, workspace, "notes"), { recursive: true });
    await writeFile(join(tmp, workspace, "notes", PROJECT_FILE), "---\ntitle: Notes\n---\n");
    const root: FileRootRef = { _tag: "project", workspace, project: "notes" };
    expect((await get("/read", named(PROJECT_FILE), "GET", root)).status).toBe(status);
  }
});

test("an archived project's files are read and not written", async () => {
  const { revision } = (await (await fetchRoute("/api/projects/notes?workspace=work")).json()) as {
    revision: string;
  };
  const archived = await send("/api/projects/notes?workspace=work", "PATCH", { revision, archived: true });
  expect(archived.status).toBe(200);
  const before = await readFile(join(folder, PROJECT_FILE), "utf8");
  expect((await get("/read", named(PROJECT_FILE))).status).toBe(200);
  const saved = await send("/api/files/save", "PUT", { root: ROOT, file: PROJECT_FILE, text: "gone" });
  expect(await errorOf(saved)).toContain("archived");
  expect((await send("/api/files/create", "POST", { root: ROOT, file: "new.md" })).ok).toBe(false);
  expect((await get("", named(".gitignore"), "DELETE")).ok).toBe(false);
  expect(await readFile(join(folder, PROJECT_FILE), "utf8")).toBe(before);
  expect(await gone(join(folder, ".gitignore"))).toBe(false);
});
