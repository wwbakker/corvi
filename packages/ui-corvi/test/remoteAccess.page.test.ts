import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { Settings } from "@corvi/contracts/settings-view";
import type { TailscaleStatusDto } from "@corvi/contracts/tailscale";
import { budget } from "@corvi/test-support/wait";
import { settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * The Remote access settings section: the enable toggle and port ride the draft and are written by
 * Save; the Tailscale status is a separate read whose failure the section shows. That a save
 * starts or stops the listener is the server's (`tests/integration/app/externalListener.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("remote-access");

/** The settings page with the Remote access section open. */
const openSection = async (tailscale: () => TailscaleStatusDto): Promise<Page> => {
  const page = await open("/settings", {
    handle: (request) => {
      if (request.path === "/api/tailscale") return tailscale();
      // The server answers a write with the view it now holds: the file as written.
      if (request.method === "PUT" && request.path === "/api/settings")
        return { ...settings, file: request.body as Settings };
      return undefined;
    },
  });
  await page.waitForSelector(".settings-tree");
  await page.locator(".settings-tree").getByRole("button", { name: "Remote access", exact: true }).click();
  return page;
};

test.skipIf(!usable)(
  "the section shows the bind status and writes the toggle and port",
  async () => {
    const page = await openSection(() => ({
      available: false,
      running: false,
      error: "tailscale is not installed",
    }));
    const enabled = page.getByLabel("Enable remote access");
    await enabled.waitFor();
    expect(await enabled.isChecked()).toBe(false);
    const portInput = page.getByLabel("Port");
    expect(await portInput.inputValue()).toBe("4110");
    // The Tailscale read is reported, so an unavailable CLI has a visible reason.
    await page.getByText("Tailscale is not installed on this machine.").waitFor();

    await portInput.fill("4123");
    await enabled.check();
    await page.getByRole("button", { name: "Save" }).click();
    await page.locator(".hint.saved").waitFor();

    // Save writes the file with the toggle and the port the page shows.
    const writes = fake().requests.filter((r) => r.method === "PUT" && r.path === "/api/settings");
    expect(writes).toHaveLength(1);
    expect((writes[0]!.body as Settings).remoteAccess).toEqual({ enabled: true, port: 4123 });
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "a shared or foreign 443 is shown plainly, with the manual escape and a disabled Publish",
  async () => {
    // Only the Tailscale read's body changes between the two states.
    let status: TailscaleStatusDto = {
      available: true,
      running: true,
      dnsName: "omarchy.tailnet.ts.net",
      blocked: "mixed",
      error: "port 443 also serves port 8080; Corvi will not remove a shared tree",
    };
    const page = await openSection(() => status);

    // The mixed state: our handler beside another's. The reason is shown, the manual command is
    // spelled out, and Publish is refused.
    await page.getByText("port 443 also serves port 8080").waitFor();
    await page.getByText("tailscale serve --https=443 off").waitFor();
    expect(await page.getByRole("button", { name: "Publish to Tailscale" }).isDisabled()).toBe(true);

    // The conflict state: another service holds 443. The reason is shown and Publish stays
    // refused, and no manual off command is offered — there is nothing of ours to remove.
    status = {
      available: true,
      running: true,
      dnsName: "omarchy.tailnet.ts.net",
      blocked: "conflict",
      error: "port 443 already serves 8080; remove that mapping before publishing",
    };
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    await page.locator(".settings-tree").getByRole("button", { name: "Remote access", exact: true }).click();
    await page.getByText("port 443 already serves 8080").waitFor();
    expect(await page.getByText("tailscale serve --https=443 off").count()).toBe(0);
    expect(await page.getByRole("button", { name: "Publish to Tailscale" }).isDisabled()).toBe(true);
  },
  budget(60_000),
);
