import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { until } from "@corvi/test-support/wait";
import { answers, change, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A failed read of the workspace list is read again: the page's sources (which remote workspaces
 * it reads changes from) and the workspace switcher both recover without a settings save or a
 * page reload. So is a failed read of one source's changes, while the source stays reachable. The
 * wait between reads is `reread.test.ts`'s.
 */
const { usable, open, fake } = await usePageHarness("workspaces-reread");

const workspaces = {
  workspaces: [
    { id: "local", name: "Local" },
    { id: "remote", name: "Remote", remote: { url: "http://remote.example:4100", workspace: "remote" } },
  ],
  platform: "linux",
} as WorkspacesResponseDto;

const availability: RemoteAvailabilitySnapshotDto = {
  instance: "reread-test",
  revision: 1,
  availability: [{ source: "remote", status: { _tag: "available" }, generation: "g1", revision: 1 }],
};

const workspaceReads = (): number => fake().requests.filter((r) => r.path === "/api/workspaces").length;

test.skipIf(!usable)(
  "a failed workspace list is read again, and the remote workspace follows",
  async () => {
    // Every read fails until the mount's read has (twice under StrictMode): nothing but a reread asks
    // for the list after that.
    let failing = true;
    const page = await open("/", {
      answers: {
        "/api/remotes/availability": availability,
        "/remote/remote/api/changes": [],
        "/remote/remote/api/terminals": {},
        "/remote/remote/api/power": { phase: "disarmed", agents: [] },
      },
      handle: (request) => {
        if (request.path !== "/api/workspaces") return undefined;
        return failing ? Response.json({ error: "the server did not answer" }, { status: 503 }) : workspaces;
      },
    });
    await page.locator(".sidebar .workspace-row button.workspace").waitFor();
    await until(async () => workspaceReads() >= 1, true);
    const failedReads = workspaceReads();
    expect(fake().requests.some((r) => r.path === "/remote/remote/api/changes")).toBe(false);
    failing = false;

    // The sources read the list again and take the remote in: its changes are asked for.
    await until(async () => fake().requests.some((r) => r.path === "/remote/remote/api/changes"), true);
    expect(workspaceReads()).toBeGreaterThan(failedReads);

    // The switcher read it again too: the remote workspace is offered.
    await page.locator(".sidebar .workspace-row button.workspace").click();
    await page.locator(".sidebar .workspace-row .menu-items button", { hasText: "Remote" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "the switcher, the sources and the Configuration view share one read of the workspace list",
  async () => {
    const page = await open("/", {
      answers: {
        "/api/workspaces": workspaces,
        "/api/remotes/availability": availability,
        "/remote/remote/api/changes": [],
        "/remote/remote/api/terminals": {},
        "/remote/remote/api/power": { phase: "disarmed", agents: [] },
      },
    });
    // Both have it: the sources ask the remote for its changes, and the switcher offers it.
    await until(async () => fake().requests.some((r) => r.path === "/remote/remote/api/changes"), true);
    await page.locator(".sidebar .workspace-row button.workspace").click();
    await page.locator(".sidebar .workspace-row .menu-items button", { hasText: "Remote" }).waitFor();
    await page.keyboard.press("Escape");
    // One reader, mounted twice by the test page's StrictMode: a second reader would make it four.
    const mounted = workspaceReads();
    expect(mounted).toBe(2);

    await page.locator(".sidebar").getByText("Configuration", { exact: true }).click();
    // Its tree names the workspaces, from the same answer.
    await page.locator(".configuration-tree").getByText("Local", { exact: true }).waitFor();
    expect(workspaceReads()).toBe(mounted);
  },
  60_000,
);

test.skipIf(!usable)(
  "a remote's changes that could not be read are read again, with no event asking for it",
  async () => {
    // More reads fail than the page makes by itself as it mounts. The remote stays available and
    // nothing is pushed, so only repeats of the read get past them.
    const FAILING_READS = 3;
    let reads = 0;
    const page = await open("/", {
      answers: {
        "/api/workspaces": workspaces,
        "/api/remotes/availability": availability,
        "/remote/remote/api/terminals": {},
        "/remote/remote/api/power": { phase: "disarmed", agents: [] },
        "/remote/remote/api/workflow-pointers": answers["/api/workflow-pointers"],
        "/remote/remote/api/changes/FAR-1/summary": answers[`/api/changes/${change.id}/summary`],
      },
      handle: (request) => {
        if (request.path !== "/remote/remote/api/changes") return undefined;
        reads += 1;
        return reads <= FAILING_READS
          ? Response.json({ error: "the remote did not answer" }, { status: 500 })
          : [{ ...change, id: "FAR-1", branch: "far-1", title: "Far change", workspace: "remote" }];
      },
    });
    await page.getByRole("button", { name: "Far change" }).waitFor();
    expect(reads).toBeGreaterThan(FAILING_READS);
  },
  60_000,
);

/** The page with a remote whose changes always fail, once the waits between its reads are the
 * repeat's. `leave` takes the remote out of the workspace list, and `expectNoMoreReads` looks past the
 * moment the next repeat was due. */
const withFailingRemote = async (
  path: string,
): Promise<{
  readonly page: Page;
  readonly leave: () => void;
  readonly expectNoMoreReads: () => Promise<void>;
}> => {
  let listed: WorkspacesResponseDto = workspaces;
  const readAt: number[] = [];
  const page = await open(path, {
    answers: {
      "/api/remotes/availability": availability,
      "/remote/remote/api/terminals": {},
      "/remote/remote/api/power": { phase: "disarmed", agents: [] },
      "/remote/remote/api/pages": answers["/api/pages"],
      "/remote/remote/api/questions": answers["/api/questions"],
    },
    handle: (request) => {
      if (request.path === "/api/workspaces") return listed;
      if (request.path === "/api/settings") return settings;
      if (request.path !== "/remote/remote/api/changes") return undefined;
      readAt.push(performance.now());
      return Response.json({ error: "the remote did not answer" }, { status: 500 });
    },
  });
  const lastWait = (): number => (readAt.at(-1) ?? 0) - (readAt.at(-2) ?? Infinity);
  // The page's own reads as it mounts come together; a second apart is the second repeat or later.
  await until(async () => lastWait() > 900, true);
  return {
    page,
    leave: () => (listed = { ...workspaces, workspaces: workspaces.workspaces.slice(0, 1) }),
    expectNoMoreReads: async () => {
      const before = readAt.length;
      // Each wait is twice the one before it, so the next read was due then, and a second is room for it.
      const due = (readAt.at(-1) ?? 0) + 2 * lastWait();
      await page.waitForTimeout(Math.max(0, due - performance.now()) + 1_000);
      expect(readAt).toHaveLength(before);
    },
  };
};

const switcher = (page: Page): Locator => page.locator(".sidebar .workspace-row");

test.skipIf(!usable)(
  "a remote that goes away is not asked again for the changes it failed to give",
  async () => {
    const { page, expectNoMoreReads } = await withFailingRemote("/");
    await switcher(page).locator("button.workspace").click();
    await switcher(page).locator(".menu-items button", { hasText: "Remote" }).click();
    const away: RemoteAvailabilitySnapshotDto = {
      ...availability,
      revision: 2,
      availability: [
        {
          source: "remote",
          status: { _tag: "unavailable", reason: { _tag: "unreachable", message: "it is away" } },
          generation: "g1",
          revision: 2,
        },
      ],
    };
    fake().push("availability", JSON.stringify(away));
    await page.getByTitle("this workspace is unavailable").first().waitFor();
    await expectNoMoreReads();
  },
  60_000,
);

test.skipIf(!usable)(
  "a remote that is removed is not asked again for the changes it failed to give",
  async () => {
    const { page, leave, expectNoMoreReads } = await withFailingRemote("/settings");
    leave();
    await page.locator(".settings-tree").getByRole("button", { name: "Jira", exact: true }).click();
    await page.getByLabel("Transition on completing one").fill("Done");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // The page has the new list once its switcher offers the remote no more.
    await switcher(page).locator("button.workspace").click();
    await switcher(page).locator(".menu-items button", { hasText: "Local" }).waitFor();
    await until(() => switcher(page).locator(".menu-items button", { hasText: "Remote" }).count(), 0);
    await expectNoMoreReads();
  },
  60_000,
);
