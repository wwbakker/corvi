import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { makeCorviClient } from "@corvi/client";
import type { ChangeWireDto } from "@corvi/contracts/api";
import { ChangeId } from "@corvi/contracts/changes";
import type { ProjectDetailDto, ProjectDto } from "@corvi/contracts/projects";

import type { Role } from "../../../apps/cli-and-mcp/src/change-context.ts";
import { MCP_SURFACE } from "../../../apps/cli-and-mcp/src/mcp/tools.ts";
import { operationNamed, perform, prepare } from "../../../apps/cli-and-mcp/src/operations/index.ts";
import { changeWorkflowRoutes } from "../../../apps/server/src/change-workflow/routes.ts";
import { changeRoutes } from "../../../apps/server/src/change/routes.ts";
import { currentDirOf } from "../../../apps/server/src/change/server/index.ts";
import { projectsRoutes } from "../../../apps/server/src/projects/routes.ts";
import { projectFolderOf } from "../../../apps/server/src/projects/server/changes.ts";
import { rememberEnv, routeFetchOf, runEffect, useOwnChangeRoot, withRuntimeConfig } from "../helpers.ts";

/**
 * A change in a project, through the routes and the operations agents and the command line share: made
 * in one, moved, taken out, and what the change says about it.
 */

const client = makeCorviClient({
  baseUrl: "http://127.0.0.1:4000",
  fetch: routeFetchOf({ ...changeRoutes, ...projectsRoutes, ...changeWorkflowRoutes }),
});

let tmp: string;
const restore = rememberEnv("CORVI_PROJECTS");
beforeAll(async () => {
  tmp = await useOwnChangeRoot("project-changes");
  process.env.CORVI_PROJECTS = join(tmp, "projects");
});
afterAll(async () => {
  restore();
  await rm(tmp, { recursive: true, force: true });
});

const WORKSPACES = {
  workspaces: [
    { id: "work", name: "Work" },
    { id: "home", name: "Home" },
  ],
};
const inWorkspaces = (body: () => Promise<void>): Promise<void> => withRuntimeConfig(WORKSPACES, body);

const run = async (role: Role, name: string, params: object): Promise<{ value: unknown; human: string }> => {
  const op = operationNamed(name);
  return perform(
    op,
    { client, role, env: {}, cwd: tmp, surface: MCP_SURFACE, rediscover: async () => {} },
    prepare(op, params, MCP_SURFACE),
  );
};
const NONE: Role = { role: "none" };
const recordOf = async (id: string): Promise<ChangeWireDto> =>
  JSON.parse(
    await readFile(join((await runEffect(currentDirOf(id)))!, "change.json"), "utf8"),
  ) as ChangeWireDto;

test("the project commands make, list and show one, from a workspace or from inside it", async () => {
  await inWorkspaces(async () => {
    const made = await run(NONE, "project.create", {
      title: "Long lived",
      repositories: ["repo-a"],
      about: "What outlives a change.",
      workspace: "work",
    });
    const project = made.value as ProjectDetailDto;
    // A relative path is the caller's: it is written out from where the command ran.
    expect(project.repositories).toEqual([join(tmp, "repo-a")]);
    expect(await readFile(join(project.path, "PROJECT.md"), "utf8")).toContain("What outlives a change.");

    const inside: Role = { role: "project", workspace: "work", project: project.id };
    expect(((await run(inside, "project.list", {})).value as ProjectDto[]).map(({ id }) => id)).toEqual([
      project.id,
    ]);
    expect((await run(NONE, "project.list", { workspace: "home" })).human).toBe("no projects");
    expect((await run(inside, "project.show", {})).human).toContain(`folder:       ${project.path}`);
    await expect(run(NONE, "project.show", {})).rejects.toThrow("needs the project's id");
    // Its own project is not the other workspace's, whatever that has under the same id.
    await expect(run(inside, "project.show", { workspace: "home" })).rejects.toThrow(
      "needs the project's id",
    );
  });
});

test("a change is made in a project, moved and taken out, and its agents get the folder", async () => {
  await inWorkspaces(async () => {
    const [first, second] = await Promise.all(
      ["First", "Second"].map((title) => client.projects.create({ title }, { workspace: "work" })),
    );
    await run(NONE, "change.create", {
      id: "P-1",
      title: "In a project",
      workspace: "work",
      project: first!.id,
      workflow: "",
    });
    expect((await recordOf("P-1")).project).toBe(first!.id);
    expect(await runEffect(projectFolderOf("P-1"))).toBe(first!.path);
    const change: Role = { role: "change", changeId: "P-1" };
    expect((await run(change, "change.show", {})).human).toContain(
      `project: ${first!.id} — its lasting files are in ${first!.path}`,
    );
    // In the change's own pane, `project show` is about its project.
    expect(((await run(change, "project.show", {})).value as ProjectDto).id).toBe(first!.id);

    const id = ChangeId.make("P-1");
    const { revision } = await client.changes.rename(id, { project: second!.id });
    expect((await recordOf("P-1")).project).toBe(second!.id);
    // Saying where it already is writes nothing.
    expect((await client.changes.rename(id, { project: second!.id })).revision).toBe(revision);
    await client.changes.rename(id, { project: null });
    expect(await recordOf("P-1")).not.toHaveProperty("project");
    expect(await runEffect(projectFolderOf("P-1"))).toBeUndefined();
    expect((await run(change, "change.show", {})).human).not.toContain("project:");
  });
});

test("a project's pane makes changes in that project, unless told otherwise", async () => {
  await inWorkspaces(async () => {
    const { id: project } = await client.projects.create({ title: "Mine" }, { workspace: "work" });
    const inside: Role = { role: "project", workspace: "work", project };
    const made = async (id: string, params: object): Promise<ChangeWireDto> => {
      await run(inside, "change.create", { id, title: id, workflow: "", ...params });
      return recordOf(id);
    };
    expect(await made("P-OWN", {})).toMatchObject({ workspace: "work", project });
    expect(await made("P-NONE", { project: "" })).not.toHaveProperty("project");
    // Another workspace has other projects.
    expect(await made("P-HOME", { workspace: "home" })).not.toHaveProperty("project");
  });
});

test("a project that is not there, or is archived, takes no change; one that goes keeps those it has", async () => {
  await inWorkspaces(async () => {
    const project = await client.projects.create({ title: "Leaving" }, { workspace: "work" });
    const create = (id: string, named: string, workspace = "work"): Promise<unknown> =>
      client.changes.create({ id, state: "Ideation", workspace, project: named, workflow: "" });
    await create("P-KEPT", project.id);
    await expect(create("P-NOPE", "nope")).rejects.toMatchObject({ status: 400 });
    await expect(create("P-ELSEWHERE", project.id, "home")).rejects.toMatchObject({ status: 400 });
    await expect(client.changes.rename(ChangeId.make("P-KEPT"), { project: "nope" })).rejects.toMatchObject({
      status: 404,
    });

    await client.projects.update(
      project.id,
      { revision: project.revision, archived: true },
      { workspace: "work" },
    );
    await expect(create("P-LATE", project.id)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining("is archived"),
    });
    expect((await recordOf("P-KEPT")).project).toBe(project.id);
    expect(await runEffect(projectFolderOf("P-KEPT"))).toBe(project.path);

    await rm(project.path, { recursive: true });
    expect((await run({ role: "change", changeId: "P-KEPT" }, "change.show", {})).human).toContain(
      `project: ${project.id} (gone)`,
    );
    expect(await runEffect(projectFolderOf("P-KEPT"))).toBeUndefined();
  });
});
