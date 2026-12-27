import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ProjectDetailDto, ProjectListDto } from "@corvi/contracts/projects";

import { projectsRoutes } from "../src/projects/routes.ts";
import { rememberEnv, routeFetchOf, runSh, testTempDir, useOwnConfig } from "./helpers.ts";

/** Projects over their routes, on real folders: `PROJECT.md` is the whole record, so every assertion
 * about an edit reads the file. */

const fetchRoute = routeFetchOf(projectsRoutes);
let root: string;
let restore: () => void;
let config: string;

beforeAll(async () => {
  restore = rememberEnv("CORVI_PROJECTS", "CORVI_CONFIG");
  root = await testTempDir("projects");
  process.env.CORVI_PROJECTS = root;
  config = await useOwnConfig("projects-config", {
    workspaces: [
      { id: "work", name: "Work" },
      { id: "home", name: "Home" },
      { id: "far", name: "Far", remote: { url: "http://127.0.0.1:9", workspace: "default" } },
    ],
  });
});

afterAll(async () => {
  restore();
  await rm(root, { recursive: true, force: true });
  await rm(config, { recursive: true, force: true });
});

const send = (method: string, path: string, body?: unknown): Promise<Response> =>
  fetchRoute(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

const create = async (body: object, workspace = "work"): Promise<ProjectDetailDto> => {
  const response = await send("POST", `/api/projects?workspace=${workspace}`, body);
  expect(response.status).toBe(201);
  return (await response.json()) as ProjectDetailDto;
};

const read = async (id: string): Promise<ProjectDetailDto> =>
  (await (await send("GET", `/api/projects/${id}?workspace=work`)).json()) as ProjectDetailDto;

const list = async (workspace: string): Promise<ProjectListDto["projects"]> =>
  ((await (await send("GET", `/api/projects?workspace=${workspace}`)).json()) as ProjectListDto).projects;

const errorOf = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: string }).error;

/** A project folder somebody made by hand. */
const byHand = async (id: string, text: string): Promise<string> => {
  const folder = join(root, "work", id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "PROJECT.md"), text);
  return join(folder, "PROJECT.md");
};

test("a project is a folder with PROJECT.md, its own repository and a first commit", async () => {
  const project = await create({
    title: "House style: notes",
    repositories: ["/code/app", " /code/app ", "~/site"],
    about: "How we write.",
  });
  expect(project).toMatchObject({
    id: "house-style-notes",
    workspace: "work",
    path: join(root, "work", "house-style-notes"),
    title: "House style: notes",
    repositories: ["/code/app", join(homedir(), "site")],
    archived: false,
    history: { uncommitted: 0, latest: { subject: "Create House style: notes" } },
  });
  const text = await readFile(join(project.path, "PROJECT.md"), "utf8");
  expect(text).toContain("\n---\n\nHow we write.\n");
  expect((await runSh(["git", "rev-parse", "--show-toplevel"], project.path)).stdout.trim()).toEndWith(
    "/work/house-style-notes",
  );
  // A workspace has its own projects.
  expect((await list("work")).map((entry) => entry.id)).toContain("house-style-notes");
  expect(await list("home")).toEqual([]);
});

test("a taken name, a title that names no folder and a relative repository are refused", async () => {
  await create({ title: "Taken" });
  const taken = await send("POST", "/api/projects?workspace=work", { title: "taken!" });
  expect(taken.status).toBe(409);
  expect(await errorOf(taken)).toContain("choose another title");
  // The same name in another workspace is another project.
  await create({ title: "Taken" }, "home");
  expect((await send("POST", "/api/projects?workspace=work", { title: "  " })).status).toBe(400);
  expect((await send("POST", "/api/projects?workspace=work", { title: "!!!" })).status).toBe(400);
  const relative = await send("POST", "/api/projects?workspace=work", {
    title: "Relative",
    repositories: ["code/app"],
  });
  expect(relative.status).toBe(400);
  expect((await list("work")).map((entry) => entry.id)).not.toContain("relative");
});

test("an edit changes its field and leaves the file as written", async () => {
  const path = await byHand(
    "kept",
    "---\n# whose it is\nowner: me\ntitle: Kept # the name\nrepositories: [/code/a]\n---\n\nThe text.\n",
  );
  const before = await read("kept");
  expect(before.repositories).toEqual(["/code/a"]);
  const edited = await send("PATCH", "/api/projects/kept?workspace=work", {
    revision: before.revision,
    title: "Renamed",
    archived: true,
  });
  expect(edited.status).toBe(200);
  expect(await edited.json()).toMatchObject({ id: "kept", title: "Renamed", archived: true });
  expect(await readFile(path, "utf8")).toBe(
    "---\n# whose it is\nowner: me\ntitle: Renamed # the name\nrepositories: [ /code/a ]\narchived: true\n---\n\nThe text.\n",
  );
  // Back out of the archive leaves no trace of it.
  const { revision } = await read("kept");
  await send("PATCH", "/api/projects/kept?workspace=work", { revision, archived: false });
  expect(await readFile(path, "utf8")).not.toContain("archived");
});

test("an edit made against an older version is refused, and only one of two at once lands", async () => {
  const path = await byHand("raced", "---\ntitle: Raced\n---\n");
  const { revision } = await read("raced");
  const both = await Promise.all(
    ["One", "Two"].map((title) => send("PATCH", "/api/projects/raced?workspace=work", { revision, title })),
  );
  expect(both.map((response) => response.status).sort()).toEqual([200, 409]);
  const text = await readFile(path, "utf8");
  const stale = await send("PATCH", "/api/projects/raced?workspace=work", { revision, title: "Three" });
  expect(stale.status).toBe(409);
  expect(await readFile(path, "utf8")).toBe(text);
});

test("a PROJECT.md that does not read is listed with its problem and is not rewritten", async () => {
  const broken = "---\ntitle: [unclosed\n---\ntext\n";
  const path = await byHand("broken", broken);
  await byHand("untitled", "---\nrepositories: []\n---\n");
  await byHand("plain", "No block at all.\n");
  const listed = await list("work");
  for (const id of ["broken", "untitled", "plain"]) {
    const project = listed.find((entry) => entry.id === id);
    expect(project?.title).toBe(id);
    expect(project?.problem).toContain("PROJECT.md");
  }
  const { revision } = await read("broken");
  const edit = await send("PATCH", "/api/projects/broken?workspace=work", { revision, title: "Fixed" });
  expect(edit.status).toBe(400);
  expect(await errorOf(edit)).toContain("Correct the file first");
  expect(await readFile(path, "utf8")).toBe(broken);
  // A field that is missing can be given.
  const untitled = await read("untitled");
  const given = await send("PATCH", "/api/projects/untitled?workspace=work", {
    revision: untitled.revision,
    title: "Titled",
  });
  expect(((await given.json()) as ProjectDetailDto).problem).toBeUndefined();
});

test("a folder without the file, a path that leaves the folder and an unknown workspace are a 404", async () => {
  await mkdir(join(root, "work", "just-a-folder"), { recursive: true });
  expect((await list("work")).map((entry) => entry.id)).not.toContain("just-a-folder");
  for (const id of ["just-a-folder", "nowhere", "..%2Fhome%2Ftaken", "..", ".git"])
    expect((await send("GET", `/api/projects/${id}?workspace=work`)).status).toBe(404);
  // Not the first workspace, as an unnamed one is.
  expect((await send("POST", "/api/projects?workspace=wrok", { title: "Lost" })).status).toBe(404);
  const remote = await send("GET", "/api/projects?workspace=far");
  expect(remote.status).toBe(400);
  expect(await errorOf(remote)).toContain("hosted on another server");
});
