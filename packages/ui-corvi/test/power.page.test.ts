import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { SourceEventDto } from "@corvi/contracts/events";
import type {
  PowerArmRequestDto,
  PowerArmResponseDto,
  PowerPhase,
  PowerStateDto,
} from "@corvi/contracts/power";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * The power control in the page: the sidebar's power icon opens a dialog that names the machines,
 * shows the agents each reports, arms this machine, cancels, and refetches when a `power` event
 * arrives — local, or a remote's relayed as a `source` envelope.
 *
 * The fake answers for this machine and for one remote workspace read through the gateway
 * (`/remote/remote/api/power`). What arming does on the server, the fan-out to remotes and the
 * relay of a remote's events are the server's (`apps/server/test/power*.test.ts`,
 * `remoteEvents.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("power");

const workspaces = {
  workspaces: [
    { id: "local", name: "Local" },
    { id: "remote", name: "Remote", remote: { url: "http://remote.example:4100", workspace: "remote" } },
  ],
  platform: "linux",
} as WorkspacesResponseDto;

const availability: RemoteAvailabilitySnapshotDto = {
  instance: "power-test",
  revision: 1,
  availability: [{ source: "remote", status: { _tag: "available" }, generation: "g1", revision: 1 }],
};

/** One page's machines: this one's phase follows arm and disarm, the remote's read can be made to
 * fail, and both count their reads. */
type Machines = {
  localReads: number;
  remoteReads: number;
  remoteFailing: boolean;
  localPhase: PowerPhase;
};

const openPower = async (): Promise<{ page: Page; dialog: Locator; machines: Machines }> => {
  const machines: Machines = { localReads: 0, remoteReads: 0, remoteFailing: false, localPhase: "disarmed" };
  const results = (request: FakeRequest, status: "armed" | "disarmed"): PowerArmResponseDto => ({
    results: (request.body as PowerArmRequestDto).targets.map((source) => ({ source, status })),
  });
  const page = await open("/", {
    answers: {
      "/api/workspaces": workspaces,
      "/api/remotes/availability": availability,
      // The remote has no changes of its own to list.
      "/remote/remote/api/changes": [],
      "/remote/remote/api/terminals": {},
    },
    handle: (request) => {
      if (request.path === "/api/power") {
        machines.localReads += 1;
        return { phase: machines.localPhase, agents: [] } satisfies PowerStateDto;
      }
      if (request.path === "/remote/remote/api/power") {
        machines.remoteReads += 1;
        return machines.remoteFailing
          ? Response.json({ error: "the remote is offline" }, { status: 500 })
          : ({ phase: "disarmed", agents: [] } satisfies PowerStateDto);
      }
      if (request.path === "/api/power/arm") {
        machines.localPhase = "armed";
        return results(request, "armed");
      }
      if (request.path === "/api/power/disarm") {
        machines.localPhase = "disarmed";
        return results(request, "disarmed");
      }
      return undefined;
    },
  });
  await page.locator(".sidebar .icon-entry[aria-label='Power']").click();
  const dialog = page.locator("dialog.power-dialog");
  await dialog.waitFor();
  return { page, dialog, machines };
};

/** The remote row, once the availability gate lets its read through (the checkbox is enabled only
 * after a successful read). */
async function waitForRemote(dialog: Locator): Promise<Locator> {
  const row = dialog.locator(".power-machine", { hasText: "Remote" });
  await row.waitFor();
  expect(await until(async () => !(await row.locator("input").isDisabled()), true)).toBe(true);
  return row;
}

/** A remote's `power` event, as the local server relays it. */
const remotePower = JSON.stringify({ source: "remote", event: "power", data: "" } satisfies SourceEventDto);

test.skipIf(!usable)(
  "the dialog names this machine, arms it, and cancels",
  async () => {
    const { dialog } = await openPower();
    expect(await dialog.locator("h3").textContent()).toBe("Power down when done");

    // This machine is listed and ticked; the remote is listed but not ticked.
    const machine = dialog.locator(".power-machine", { hasText: "This machine" });
    await machine.waitFor();
    expect(await machine.locator("input").isChecked()).toBe(true);
    const remoteRow = await waitForRemote(dialog);
    expect(await remoteRow.locator("input").isChecked()).toBe(false);

    // Arm: the per-target result names this machine armed.
    await dialog.getByRole("button", { name: "Arm shutdown" }).click();
    await dialog.locator(".power-results", { hasText: "This machine" }).waitFor();
    expect(await dialog.locator(".power-results").textContent()).toContain("Armed");

    // Cancel: the result becomes disarmed.
    await dialog.getByRole("button", { name: "Disarm" }).click();
    await dialog.locator(".power-results", { hasText: "Disarmed" }).waitFor();

    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "detached" });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "a machine whose read fails drops out of the selection and the rest still arm",
  async () => {
    const { dialog, machines } = await openPower();
    const remoteRow = await waitForRemote(dialog);

    // Tick the remote while its read works, then take it offline.
    await remoteRow.locator("input").check();
    expect(await remoteRow.locator("input").isChecked()).toBe(true);
    machines.remoteFailing = true;

    // A remote power event refetches; the failed read drops it from the selection and disables
    // its row, so it cannot block this machine.
    fake().push("source", remotePower);
    await dialog.locator(".power-machine .hint.error").first().waitFor();
    expect(await remoteRow.locator("input").isChecked()).toBe(false);
    expect(await remoteRow.locator("input").isDisabled()).toBe(true);

    // This machine alone still arms.
    await dialog.getByRole("button", { name: "Arm shutdown" }).click();
    await dialog.locator(".power-results", { hasText: "This machine" }).waitFor();
    expect(await dialog.locator(".power-results").textContent()).toContain("Armed");
    const arms = fake().requests.filter((r) => r.path === "/api/power/arm");
    expect(arms.map((r) => (r.body as PowerArmRequestDto).targets)).toEqual([[""]]);
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "a local power event and a remote source power event each refetch",
  async () => {
    const { dialog, machines } = await openPower();
    await waitForRemote(dialog);

    // A local `power` event (this server's state changed) refetches this machine.
    const beforeLocal = machines.localReads;
    machines.localPhase = "armed";
    fake().push("power");
    expect(await until(async () => machines.localReads > beforeLocal, true)).toBe(true);

    // A remote's `power` event arrives on the local stream as a `source` envelope, and the page
    // refetches the remote machine through the gateway.
    const beforeRemote = machines.remoteReads;
    fake().push("source", remotePower);
    expect(await until(async () => machines.remoteReads > beforeRemote, true)).toBe(true);
  },
  budget(60_000),
);
