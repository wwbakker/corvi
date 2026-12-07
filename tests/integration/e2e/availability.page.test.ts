import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser } from "playwright";

import {
  budget,
  checkoutsOf,
  closePages,
  openBrowser,
  openFirstWindow,
  runSh,
  testTempDir,
  until,
  startTestServer,
  stopTestServer,
  reservePort,
  withPage,
} from "../helpers.ts";
import { startFakeRemote, type FakeRemote } from "../../../apps/server/test/fakeRemote.ts";

/**
 * The page with a configured remote that is down, beside a local shell:
 *
 * - the selector names it `(Unavailable)` and stays selectable;
 * - the banner gives the reason, **Retry now**, and local settings;
 * - the local terminal works untouched;
 * - nothing is sent to the down remote (the gate refuses before the network);
 * - when it comes up and Retry now is pressed, it recovers without a reload.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

const REMOTE = "OFFLINE-1";
const LOCAL = "LOCAL-1";

const fakeRemote = (port: number): Promise<FakeRemote> =>
  startFakeRemote(port, { changeId: REMOTE, title: "Remote change" });

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
let remotePort: number;
let remote: FakeRemote | undefined;

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("availability-page");
  remotePort = await reservePort();
  writeFileSync(
    join(tmp, "config.json"),
    JSON.stringify({
      workspaces: [
        { id: "local", name: "Local" },
        {
          id: "remote-offline",
          name: "Remote offline",
          remote: { url: `http://127.0.0.1:${remotePort}`, workspace: "client", token: "offline-token" },
        },
      ],
    }),
  );
  ({ server, url } = await startTestServer(tmp));
  const repo = join(tmp, "repo");
  await runSh(["git", "init", "-b", "main", repo]);
  await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: LOCAL,
      title: "Local change",
      state: "Implementation",
      checkouts: checkoutsOf([repo]),
    }),
  });
}, 120_000);

/** The down remote's status as the local server holds it (`/api/remotes/availability`). */
const serverStatus = async (): Promise<string> => {
  const snapshot = (await (await fetch(`${url}/api/remotes/availability`)).json()) as {
    availability: { source: string; status: { _tag: string } }[];
  };
  return snapshot.availability.find((entry) => entry.source === "remote-offline")?.status._tag ?? "absent";
};

afterAll(async () => {
  if (!usable) return;
  await closePages(browser, "availability");
  await browser?.close();
  remote?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

test.skipIf(!usable)(
  "an offline remote is named unavailable, gated, and recovers on Retry now",
  async () => {
    return withPage(
      browser,
      async (page) => {
        const remoteRequests: string[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).pathname.startsWith("/remote/")) remoteRequests.push(request.url());
        });
        // First what the server holds, then what the page shows of it: when the page never names
        // the remote unavailable (it happened once in CI, with the menu open on a plain "Remote
        // offline" for the whole wait), the failure says which of the two was behind, and what the
        // server's answer was.
        await until(serverStatus, "unavailable", budget(20_000));
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const unavailableItem = page.getByText("Remote offline (Unavailable)", { exact: true });
        await page.locator("button.workspace").click();
        await unavailableItem.waitFor({ timeout: budget(20_000) });
        await unavailableItem.click();
        expect(await page.locator("button.workspace").innerText()).toContain("(Unavailable)");
        const banner = page.locator(".remote-unavailable");
        await banner.waitFor({ timeout: budget(20_000) });
        expect(await banner.innerText()).toContain("unavailable");
        const retry = banner.getByRole("button", { name: "Retry now" });
        expect(await retry.count()).toBe(1);
        expect(await banner.getByRole("button", { name: "Local settings" }).count()).toBe(1);
        expect(remoteRequests).toEqual([]);
        await retry.click();
        await page.waitForTimeout(500);
        await banner.waitFor();
        await page.goto(`${url}/changes/${LOCAL}/terminals`, { waitUntil: "domcontentloaded" });
        // The change starts with no window: opening one is what attaches a pane.
        await openFirstWindow(page);
        await page.waitForSelector(".terminal-screen[data-attached]", { timeout: budget(30_000) });
        remote = await fakeRemote(remotePort);
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await until(
          async () => (await page.locator("button.workspace").innerText()).includes("(Unavailable)"),
          false,
          budget(40_000),
        );
        await page.getByRole("button", { name: "Remote change" }).waitFor({ timeout: budget(30_000) });
        expect(remoteRequests.some((request) => request.includes("/api/changes"))).toBe(true);
      },
      { width: 1400, height: 900 },
    );
  },
  180_000,
);
