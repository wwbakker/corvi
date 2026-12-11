import { expect, test } from "bun:test";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import { until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";

/**
 * A failed read of the workspace list is read again: the page's sources (which remote workspaces
 * it reads changes from) and the workspace switcher both recover without a settings save or a
 * page reload. The wait between reads is `reread.test.ts`'s.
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
    // Every read fails until the mount's reads (its sources' and its switcher's, twice each under
    // StrictMode) have: nothing but a reread asks for the list after that.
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
    await until(async () => workspaceReads() >= 2, true);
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
