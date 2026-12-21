import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, rm, realpath } from "node:fs/promises";
import { join, basename } from "node:path";
import { Effect } from "effect";
import { createChange, changeDir, readChange } from "../src/change/server/index.ts";
import { checkoutFor } from "../src/change/checkouts.ts";
import { provisionRepositories } from "../src/change/provisioning.ts";
import { dispatchIntegrationRoute } from "../src/integrations/index.ts";
import { serverRequest } from "../src/capabilities/request.ts";
import { integrationRoutes } from "../src/integrations/routes.ts";
import { capabilitiesLayer } from "../src/integrations/services.ts";
import leftoversIntegration from "../src/integrations/leftovers/index.ts";
import { workspaceById } from "../src/workspace/server/index.ts";
import { Bus } from "@corvi/contracts/capabilities";
import type { PagesResponseDto } from "@corvi/contracts/api";
import type { Leftover } from "@corvi/contracts/integrations/leftovers";
import {
  archiveViaStore,
  callGuarded,
  checkoutsOf,
  commitIn,
  runEffect,
  runSh,
  useOwnChangeRoot,
  gitRepo,
} from "./helpers.ts";
/**
 * The leftovers extension, through the dispatcher the server uses: `/api/ext/leftovers/…` is
 * the only door to it now, so the list and the guarded removal are exercised here rather than
 * against the change module's barrel.
 */
let tmp: string;
let repo: string;
beforeAll(async () => {
  tmp = await useOwnChangeRoot("leftovers");
  repo = await gitRepo(tmp, "myrepo");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
/** The page's read, through the dispatcher; the request is the one the client makes. */
const list = async (): Promise<Leftover[]> => {
  const response = (await dispatchIntegrationRoute(new Request("http://localhost/api/ext/leftovers/list")))!;
  return (await response.json()) as Leftover[];
};
/** The page's delete, through the dispatcher; the route's response is returned as it is. */
const remove = (name: string): Promise<Response> =>
  dispatchIntegrationRoute(
    serverRequest(`http://localhost/api/ext/leftovers/list/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  )!;
test("the extension lists directories left by finished changes, and only those", async () => {
  const active = await runEffect(createChange({ id: "PROJ-ALIVE", checkouts: checkoutsOf([repo]) }));
  // A change that was completed: change.json moved to the archive, the directory stayed.
  const done = await runEffect(createChange({ id: "PROJ-DONE", checkouts: checkoutsOf([repo]) }));
  await runEffect(archiveViaStore(done.id));
  await Bun.write(join(changeDir(done), "target", "build.jar"), "artifact\n");
  const leftovers = await list();
  const names = leftovers.map((l) => l.name);
  expect(names).toContain("PROJ-DONE");
  expect(names).not.toContain(active.id); // an active change is not litter
  expect(names).not.toContain("archive"); // the archive lives in its own root, not here
  expect(leftovers.find((l) => l.name === "PROJ-DONE")?.entries).toEqual([
    { name: "target", directory: true },
  ]);
  // Deleting refuses a change that is still live: the BadRequestError the route maps to a 400.
  expect((await remove(active.id)).status).toBe(400);
  // Deleting one takes the directory with it and answers with the list as it is now.
  const after = await remove("PROJ-DONE");
  expect(after.status).toBe(200);
  const remaining = (await after.json()) as Leftover[];
  expect(remaining.map((l) => l.name)).not.toContain("PROJ-DONE");
  expect(await Bun.file(join(changeDir({ id: "PROJ-DONE" }), "target", "build.jar")).exists()).toBe(false);
  expect((await list()).map((l) => l.name)).not.toContain("PROJ-DONE");
  // The archived change itself is untouched: only the leftover directory went.
  expect(await runEffect(readChange("PROJ-DONE"))).toMatchObject({ id: "PROJ-DONE" });
});
test("deleting a leftover with a worktree in it prunes the repository afterwards", async () => {
  const change = await runEffect(
    createChange({ id: "PROJ-WT-LEFT", branch: "PROJ-WT-LEFT-x", checkouts: checkoutsOf([repo]) }),
  );
  // The same checkouts the git extension's change:created hook creates.
  await Effect.runPromise(provisionRepositories(change));
  // Resolved: the temporary directory is a symlink on macOS, and git reports where it lands.
  const worktree = (await runEffect(checkoutFor(change, repo)))!;
  expect(worktree).toBe(await realpath(join(changeDir(change), basename(repo))));
  // A change whose record is gone while its worktree is not: an interrupted creation, or a
  // change.json lost by hand. Completing removes worktrees first, so it cannot happen that way.
  await rm(join(changeDir(change), "change.json"));
  const listed = (await list()).find((l) => l.name === change.id)!;
  // Shown as what it is, so the warning before deleting can say so.
  expect(listed.entries).toContainEqual({ name: basename(repo), directory: true, git: "worktree" });
  expect((await remove(change.id)).status).toBe(200);
  // git forgets the worktree as well: a stale registration would block reusing the path.
  const registered = await runSh(["git", "worktree", "list"], repo);
  expect(registered.stdout).not.toContain(worktree);
});
test("deleting a leftover with a clone in it puts the clone's commits into its repository first", async () => {
  const change = await runEffect(
    createChange({
      id: "PROJ-CLONE-LEFT",
      branch: "PROJ-CLONE-LEFT-x",
      checkouts: checkoutsOf([repo]).map((spec) => ({ ...spec, kind: "clone" as const })),
    }),
  );
  await Effect.runPromise(provisionRepositories(change));
  const clone = (await runEffect(checkoutFor(change, repo)))!;
  await Bun.write(join(clone, "work.txt"), "work\n");
  await runSh(["git", "add", "."], clone);
  await commitIn(clone, "work only the clone has");
  await rm(join(changeDir(change), "change.json"));
  const listed = (await list()).find((l) => l.name === change.id)!;
  expect(listed.entries).toContainEqual({ name: basename(repo), directory: true, git: "repository" });

  expect((await remove(change.id)).status).toBe(200);

  expect(await Bun.file(join(clone, "work.txt")).exists()).toBe(false);
  expect((await runSh(["git", "log", "-1", "--format=%s", "PROJ-CLONE-LEFT-x"], repo)).stdout).toBe(
    "work only the clone has",
  );
});

test("the page list says whether anything is left behind", async () => {
  const pages = async (): Promise<PagesResponseDto["pages"]> =>
    ((await (await callGuarded(integrationRoutes, "GET", "/api/pages")).json()) as PagesResponseDto).pages;
  const leftoversPage = async (): Promise<unknown> => (await pages()).find(({ id }) => id === "leftovers");
  const page = { id: "leftovers", title: "Leftovers", extension: "leftovers" };
  // An active change's directory is not a leftover.
  const active = await runEffect(createChange({ id: "PROJ-PAGES", checkouts: checkoutsOf([repo]) }));
  expect(await leftoversPage()).toEqual({ ...page, empty: true });
  // A page that says nothing about itself is passed on as it is.
  expect((await pages()).find(({ id }) => id === "azure-devops")).not.toHaveProperty("empty");

  const abandoned = join(changeDir(active), "..", "PROJ-ABANDONED");
  await mkdir(abandoned);
  expect(await leftoversPage()).toEqual({ ...page, empty: false });

  expect((await remove("PROJ-ABANDONED")).status).toBe(200);
  expect(await leftoversPage()).toEqual({ ...page, empty: true });
});
test("deleting a leftover tells every open page, and a refused delete does not", async () => {
  const change = await runEffect(createChange({ id: "PROJ-NEWS", checkouts: checkoutsOf([repo]) }));
  await mkdir(join(changeDir(change), "..", "PROJ-NEWS-LEFT"));
  const { handler } = leftoversIntegration.routes.find(({ method }) => method === "DELETE")!;
  const announcedBy = async (name: string): Promise<string[]> => {
    const announced: string[] = [];
    await Effect.runPromise(
      Effect.exit(
        handler(new Request("http://localhost"), { name }).pipe(
          Effect.provideService(Bus, {
            announce: (event) => Effect.sync(() => void announced.push(event)),
          }),
          Effect.provide(capabilitiesLayer(workspaceById(), "leftovers")),
        ),
      ),
    );
    return announced;
  };
  expect(await announcedBy(change.id)).toEqual([]);
  expect(await announcedBy("PROJ-NEWS-LEFT")).toEqual(["changes"]);
});
