import { expect, test } from "bun:test";
import type { PagesResponseDto, WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { Locator, Page } from "playwright";
import { answers } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/** The sidebar leaves out an extension page that says it is empty. Whether one is, is the server's
 * (`apps/server/test/leftovers.test.ts`). */
const { usable, open, fake } = await usePageHarness("empty-pages");

const pagesWith = (empty: boolean): PagesResponseDto => ({
  pages: [
    { id: "azure-devops", title: "Azure DevOps", extension: "azure-devops" },
    { id: "leftovers", title: "Leftovers", extension: "leftovers", empty },
  ],
});

const entry = (page: Page, name: string): Locator => page.locator(".sidebar").getByRole("button", { name });

test.skipIf(!usable)("the entry comes and goes with what is on the page, without a reload", async () => {
  let empty = true;
  const page = await open("/", {
    handle: ({ path }) => (path === "/api/pages" ? pagesWith(empty) : undefined),
  });
  // The page that says nothing about itself is listed, so the list has arrived.
  await entry(page, "Azure DevOps").waitFor();
  expect(await entry(page, "Leftovers").count()).toBe(0);

  empty = false;
  fake().push("changes");
  await entry(page, "Leftovers").waitFor();

  empty = true;
  fake().push("changes");
  await entry(page, "Leftovers").waitFor({ state: "detached" });
});

test.skipIf(!usable)("a read that answers after a newer one changes nothing", async () => {
  const late = Promise.withResolvers<PagesResponseDto>();
  let answer: () => PagesResponseDto | Promise<PagesResponseDto> = () => pagesWith(false);
  const page = await open("/", { handle: ({ path }) => (path === "/api/pages" ? answer() : undefined) });
  await entry(page, "Leftovers").waitFor();

  const asked = page.waitForRequest((request) => request.url().endsWith("/api/pages"));
  answer = () => late.promise;
  fake().push("changes");
  const held = await asked;
  answer = () => pagesWith(true);
  fake().push("changes");
  await entry(page, "Leftovers").waitFor({ state: "detached" });

  late.resolve(pagesWith(false));
  await (await held.response())?.finished();
  // Two frames: the page has rendered whatever it made of the late answer.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))),
  );
  expect(await entry(page, "Leftovers").count()).toBe(0);
});

test.skipIf(!usable)("an empty page opens by its URL, and is listed until it is left", async () => {
  const page = await open("/leftovers", {
    answers: { "/api/pages": pagesWith(true), "/api/ext/leftovers/list": [] },
  });
  await page.getByText("nothing left behind").waitFor();
  await entry(page, "Leftovers").waitFor();

  await entry(page, "Events").click();
  await entry(page, "Leftovers").waitFor({ state: "detached" });
});

test.skipIf(!usable)("a remote workspace's entry follows that remote's changes", async () => {
  const workspaces = {
    workspaces: [
      { id: "far", name: "Far", remote: { url: "http://remote.example:4100", workspace: "theirs" } },
      { id: "local", name: "Local" },
    ],
    platform: "linux",
  } as WorkspacesResponseDto;
  const availability: RemoteAvailabilitySnapshotDto = {
    instance: "empty-pages",
    revision: 1,
    availability: [{ source: "far", status: { _tag: "available" }, generation: "g1", revision: 1 }],
  };
  let empty = true;
  const page = await open("/", {
    answers: {
      "/api/workspaces": workspaces,
      "/api/remotes/availability": availability,
      "/remote/far/api/changes": [],
      "/remote/far/api/terminals": {},
      "/remote/far/api/power": { phase: "disarmed", agents: [] },
      "/remote/far/api/questions": answers["/api/questions"],
    },
    handle: ({ path }) => (path === "/remote/far/api/pages" ? pagesWith(empty) : undefined),
  });
  await page.locator(".sidebar button.workspace").click();
  await page.locator(".sidebar .menu-items button", { hasText: "Far" }).click();
  await entry(page, "Azure DevOps").waitFor();
  expect(await entry(page, "Leftovers").count()).toBe(0);

  empty = false;
  fake().push("source", JSON.stringify({ source: "far", event: "changes", data: "" }));
  await entry(page, "Leftovers").waitFor();
});
