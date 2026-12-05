import { test, expect, beforeAll, afterAll } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser } from "playwright";
import { instanceRecords } from "../../../apps/cli-and-mcp/src/discovery.ts";
import { DEVICE_COOKIE } from "../../../apps/server/src/devices/server/index.ts";
import {
  budget,
  closePages,
  openBrowser,
  testTempDir,
  startTestServer,
  stopTestServer,
  VIEWPORT,
  withPage,
} from "../helpers.ts";

/**
 * Pairing over the real listeners. The server runs with remote access on, so there are two
 * origins: the local, tokenless one that renders the app as always, and the external one that
 * refuses an unauthenticated browser until a code minted on the host is redeemed and the HttpOnly
 * cookie it sets is carried. The pairing screen and the Devices section themselves are the UI's
 * page test (`packages/ui-corvi/test/pairing.page.test.ts`); the API shapes and rate limit are
 * pinned in tests/integration/app/externalListener.test.ts.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let remoteUrl: string;
let server: ReturnType<typeof Bun.spawn>;

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
};

/** The external URL the server recorded, once it has bound the listener. */
const waitForRemoteUrl = async (): Promise<string> => {
  const dir = join(tmp, "state", "corvi");
  for (let i = 0; i < 200; i++) {
    const record = (await instanceRecords(dir)).find((candidate) => candidate.remoteUrl);
    if (record?.remoteUrl) return record.remoteUrl.replace(/\/$/, "");
    await Bun.sleep(50);
  }
  throw new Error("the server never recorded a remote URL");
};

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("pairing-page");
  const port = await freePort();
  await writeFile(join(tmp, "config.json"), JSON.stringify({ remoteAccess: { enabled: true, port } }));
  ({ server, url } = await startTestServer(tmp));
  remoteUrl = await waitForRemoteUrl();
});

afterAll(async () => {
  if (!usable) return;
  await closePages(browser, "pairing");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test.skipIf(!usable)(
  "a remote page without a device shows the pairing screen, refuses a bad code, and pairs",
  async () => {
    await withPage(
      browser,
      async (page) => {
        await page.goto(remoteUrl, { waitUntil: "domcontentloaded" });

        // The unauthenticated session check is a 401, so the pairing screen is what renders.
        await page.getByRole("heading", { name: "Pair this device" }).waitFor();

        // A code nobody minted is refused with the server's own words.
        await page.getByLabel("Pairing code").fill("0000000000000000");
        await page.getByRole("button", { name: "Pair" }).click();
        await page.locator(".error-banner").waitFor();
        expect(await page.locator(".error-banner").textContent()).toContain("not valid");

        // The host mines a code on the local listener and the remote page redeems it. The response
        // is captured inside the route because the page reloads as soon as it resolves, which would
        // otherwise take the body with it.
        const created = (await (
          await fetch(`${url}/api/devices/pairing-codes`, { method: "POST" })
        ).json()) as {
          code: string;
        };
        let paired:
          | { status: number; body: { device: { name: string }; token?: string }; setCookie: string }
          | undefined;
        await page.route("**/api/devices/pair", async (route) => {
          const response = await route.fetch();
          const text = await response.text();
          paired = {
            status: response.status(),
            body: JSON.parse(text) as { device: { name: string }; token?: string },
            setCookie: response.headers()["set-cookie"] ?? "",
          };
          await route.fulfill({ status: response.status(), headers: response.headers(), body: text });
        });
        await page.getByLabel("Pairing code").fill(created.code);
        await page.getByLabel("This device's name").fill("Remote browser");
        // The page reloads as soon as the pair resolves. Register the wait before the click, so
        // the navigation is never missed and the goto below does not start under it.
        const appReload = page.waitForEvent("framenavigated", {
          predicate: (frame) => frame === page.mainFrame(),
          timeout: budget(20_000),
        });
        await page.getByRole("button", { name: "Pair" }).click();
        for (let i = 0; i < 100 && paired === undefined; i++) await Bun.sleep(50);
        expect(paired?.status).toBe(201);
        await appReload;
        await page.waitForLoadState("domcontentloaded");
        // The body page JS sees carries no token.
        expect(paired?.body.device.name).toBe("Remote browser");
        expect(paired?.body).not.toHaveProperty("token");

        // The HttpOnly cookie the pair set is what authenticates the page. A `Secure` cookie is not
        // stored on this plain-HTTP loopback origin, so the test carries it explicitly, as the
        // browser would over the tailnet's HTTPS.
        const value = paired!.setCookie.split(";")[0]!.split("=").slice(1).join("=");
        await page
          .context()
          .addCookies([
            { name: DEVICE_COOKIE, value, url: remoteUrl, httpOnly: true, secure: true, sameSite: "Strict" },
          ]);
        await page.goto(remoteUrl, { waitUntil: "domcontentloaded" });
        await page.locator(".sidebar").waitFor();
        expect(await page.getByRole("heading", { name: "Pair this device" }).count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)("the local origin renders the app, never the pairing screen", async () => {
  await withPage(
    browser,
    async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.locator(".sidebar").waitFor();
      expect(await page.getByRole("heading", { name: "Pair this device" }).count()).toBe(0);
    },
    VIEWPORT,
  );
});
