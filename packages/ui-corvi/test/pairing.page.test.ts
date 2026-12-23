import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type {
  DeviceSessionResponseDto,
  DevicesResponseDto,
  DeviceViewDto,
  PairDeviceRequestDto,
  PairDeviceResponseDto,
  PairingCodeResponseDto,
  RevokeDeviceResponseDto,
} from "@corvi/contracts/devices";
import { budget } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * Pairing and device management through the page: the pairing screen a remote browser without a
 * device gets, with the server's refusals in its own words, and the host's Devices section that
 * mints codes, lists devices and revokes them.
 *
 * The fake plays the devices API. The real handshake — the external listener refusing an unpaired
 * browser, the HttpOnly cookie a pair sets, and the local origin needing none — is the app's page
 * test (`pairing.page.test.ts` there); the API shapes and the rate limit are the server's
 * (`externalListener.test.ts`).
 */
const { usable, open } = await usePageHarness("pairing");

const CODE = "0123456789ABCDEF";

/** The devices API for one test: who is signed in, the paired devices, and how a pair is answered. */
type Devices = {
  paired: boolean;
  devices: DeviceViewDto[];
  codes: number;
  /** The answer to a pair attempt with this code; a 201 for `CODE` when left to the default. */
  pair: (request: PairDeviceRequestDto) => Response;
  handle: FakeHandler;
};

const devicesApi = (options: { paired: boolean; devices?: DeviceViewDto[] }): Devices => {
  const api: Devices = {
    paired: options.paired,
    devices: options.devices ?? [],
    codes: 0,
    pair: (request) => {
      if (request.code !== CODE)
        return Response.json({ error: "that pairing code is not valid" }, { status: 400 });
      const device: DeviceViewDto = {
        id: "d-new",
        name: request.name ?? "Device",
        createdAt: new Date().toISOString(),
      };
      api.devices.push(device);
      api.paired = true;
      return Response.json({ device } satisfies PairDeviceResponseDto, { status: 201 });
    },
    handle: (request) => {
      if (request.path === "/api/devices/session")
        return api.paired
          ? ({ authenticated: true, local: false } satisfies DeviceSessionResponseDto)
          : Response.json({ error: "this device is not paired" }, { status: 401 });
      if (request.path === "/api/devices/pair") return api.pair(request.body as PairDeviceRequestDto);
      if (request.path === "/api/devices/pairing-codes" && request.method === "POST") {
        api.codes += 1;
        return {
          code: CODE,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        } satisfies PairingCodeResponseDto;
      }
      if (request.path === "/api/devices") return { devices: api.devices } satisfies DevicesResponseDto;
      const revoked = /^\/api\/devices\/([^/]+)$/.exec(request.path);
      if (revoked !== null && request.method === "DELETE") {
        const index = api.devices.findIndex((device) => device.id === decodeURIComponent(revoked[1]!));
        api.devices[index] = { ...api.devices[index]!, revokedAt: new Date().toISOString() };
        return { device: api.devices[index]! } satisfies RevokeDeviceResponseDto;
      }
      return undefined;
    },
  };
  return api;
};

const refuse = (status: number, error: string) => (): Response => Response.json({ error }, { status });

const openDevices = async (api: Devices): Promise<Page> => {
  const page = await open("/settings", { handle: api.handle });
  await page.waitForSelector(".settings-tree");
  await page.locator(".settings-tree").getByRole("button", { name: "Devices", exact: true }).click();
  return page;
};

test.skipIf(!usable)(
  "a page without a device shows the pairing screen, refuses a bad code, and pairs",
  async () => {
    const api = devicesApi({ paired: false });
    const page = await open("/", { handle: api.handle });

    // The unauthenticated session check is a 401, so the pairing screen is what renders.
    await page.getByRole("heading", { name: "Pair this device" }).waitFor();

    // A code nobody minted is refused with the server's own words.
    await page.getByLabel("Pairing code").fill("0000000000000000");
    await page.getByRole("button", { name: "Pair" }).click();
    await page.locator(".error-banner").waitFor();
    expect(await page.locator(".error-banner").textContent()).toContain("not valid");

    // A good code, and the device's name: the page reloads into the app.
    await page.getByLabel("Pairing code").fill(CODE);
    await page.getByLabel("This device's name").fill("Remote browser");
    const reload = page.waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame(),
      timeout: budget(20_000),
    });
    await page.getByRole("button", { name: "Pair" }).click();
    await reload;
    await page.locator(".sidebar").waitFor();
    expect(await page.getByRole("heading", { name: "Pair this device" }).count()).toBe(0);
    expect(api.devices.map((device) => device.name)).toEqual(["Remote browser"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "the pairing screen shows the expired and rate-limit refusals",
  async () => {
    const api = devicesApi({ paired: false });
    api.pair = refuse(400, "that pairing code has expired");
    const page = await open("/", { handle: api.handle });
    await page.getByRole("heading", { name: "Pair this device" }).waitFor();
    await page.getByLabel("Pairing code").fill("0000000000000000");
    await page.getByRole("button", { name: "Pair" }).click();
    await page.locator(".error-banner", { hasText: "expired" }).waitFor();

    // The 429 path reads the limiter's message, not a bare status.
    api.pair = refuse(429, "too many pairing attempts; try again later");
    await page.getByRole("button", { name: "Pair" }).click();
    await page.locator(".error-banner", { hasText: "too many" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a non-401 session failure leaves the app rendering",
  async () => {
    const page = await open("/", {
      handle: (request) => (request.path === "/api/devices/session" ? refuse(500, "boom")() : undefined),
    });
    // A 5xx is the pages' own to show; the app is not replaced by the pairing or error screen.
    await page.locator(".sidebar").waitFor();
    expect(await page.getByRole("heading", { name: "Pair this device" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Retry" }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "the Devices section mints a code, lists a paired device, and revokes it",
  async () => {
    const api = devicesApi({ paired: true });
    const page = await openDevices(api);

    await page.getByRole("button", { name: "Create a pairing code" }).click();
    expect((await page.locator(".pairing-code").textContent())?.trim()).toBe(CODE);

    // Another machine pairs with it meanwhile.
    api.devices.push({ id: "d-listed", name: "Listed device", createdAt: new Date().toISOString() });

    // Leaving and returning remounts the section, which refetches the list.
    await page.locator(".settings-tree").getByRole("button", { name: "Locations", exact: true }).click();
    await page.locator(".settings-tree").getByRole("button", { name: "Devices", exact: true }).click();
    const row = page.locator("tr", { hasText: "Listed device" });
    await row.waitFor();
    await row.getByRole("button", { name: "Revoke" }).click();
    await row.getByText("revoked").waitFor();
    // The revoke button is gone once revoked.
    expect(await row.getByRole("button", { name: "Revoke" }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "revoking a device clears the pairing code on display",
  async () => {
    const api = devicesApi({
      paired: true,
      devices: [{ id: "d-seed", name: "Seed device", createdAt: new Date().toISOString() }],
    });
    const page = await openDevices(api);
    const row = page.locator("tr", { hasText: "Seed device" });
    await row.waitFor();

    // A code is on display when the device is revoked: revoking invalidates it, so it must not keep
    // counting down to a refusal on the remote machine.
    await page.getByRole("button", { name: "Create a pairing code" }).click();
    await page.locator(".pairing-code").waitFor();
    await row.getByRole("button", { name: "Revoke" }).click();
    await row.getByText("revoked").waitFor();
    expect(await page.locator(".pairing-code").count()).toBe(0);
    await page.getByText("Revoking a device invalidates outstanding pairing codes").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a worker among the devices is revoked only after the page said what that loses",
  async () => {
    const api = devicesApi({
      paired: true,
      devices: [{ id: "w-1", name: "mac", role: "worker", createdAt: new Date().toISOString() }],
    });
    const page = await openDevices(api);
    const row = page.locator("tr", { hasText: "mac" });
    await row.waitFor();
    expect(await row.innerText()).toContain("runs sessions, see Machines");

    await row.getByRole("button", { name: "Revoke", exact: true }).click();
    expect((await row.getByRole("alert").innerText()).replace(/\s+/g, " ")).toContain(
      "what was done there since is not brought back",
    );
    // Kept: nothing was sent.
    await row.getByRole("button", { name: "Keep it" }).click();
    expect(api.devices[0]?.revokedAt).toBeUndefined();

    await row.getByRole("button", { name: "Revoke", exact: true }).click();
    await row.getByRole("button", { name: "Revoke it" }).click();
    await row.getByText(/^revoked/).waitFor({ timeout: budget(10_000) });
    expect(api.devices[0]?.revokedAt).toBeDefined();
  },
  60_000,
);
