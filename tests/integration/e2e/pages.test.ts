import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { type Browser, type Locator, type Page } from "playwright";
import {
  budget,
  poll,
  checkoutsOf,
  closePages,
  openBrowser,
  settleLayout,
  stopRunHost,
  testTempDir,
  startTestServer,
  VIEWPORT,
  waitFor,
  withPage,
  gitRepo,
} from "../helpers.ts";
import { editorText, fillEditor } from "../../../packages/ui-corvi/test/page/editor.ts";
import { TITLE_BAR_HEIGHT, TRAFFIC_LIGHTS } from "@corvi/web/chrome";

/**
 * Every page, in the engine the app renders in.
 *
 * The app's window is Electron, and Electron is Chromium, so Chromium is what these tests drive —
 * the engine `bun run shot` captures too, and the one every browser check in this repository
 * agrees on. A missing Chromium is skipped rather than failed: a red suite for an absent browser
 * says nothing about Corvi.
 *
 * This is a smoke test with three teeth: it opens every route and fails on anything the engine
 * complains about; it round-trips the settings page through the real file; and it pins the
 * notes card's layout while its unsaved marker comes and goes. What each page *does* is tested
 * elsewhere, without a browser.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;
/** The fixture repository, so a change made inside a test can have a checkout to work in. */
let repoDir: string;
const id = "PROJ-PAGES";
/** A second change, for the page states that only differ once you leave one: the switch from one
 * change to another is where a widget's state has to follow the change. */
const other = "PROJ-PAGES-2";

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("pages");
  const repo = await gitRepo(tmp, "example-api");
  repoDir = repo;

  // serverEnv gives the file its own changes, config, page build and cache, and
  // port 0: the OS picks a free one, so parallel workers never collide. Readiness is the
  // server's own `corvi on <url>` line.
  ({ server, url } = await startTestServer(tmp, { env: { CORVI_REPOSITORIES_DIRECTORY: tmp } }));
  const first = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id, branch: `${id}-x`, checkouts: checkoutsOf([repo]) }),
  });
  expect(first.ok).toBe(true);
  const second = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({ id: other, branch: `${other}-x`, checkouts: checkoutsOf([repo]) }),
  });
  expect(second.ok).toBe(true);
});

afterAll(async () => {
  if (!usable) return;
  // Whatever pages a failed test left open are screenshotted for CI's failure artifacts first.
  await closePages(browser, "pages");
  await browser?.close();
  server?.kill();
  await server?.exited;
  // The terminal host outlives its server by design: a test that opened windows ends it here.
  await stopRunHost(tmp);
  await rm(tmp, { recursive: true, force: true });
});

/** Open a page and hand back whatever the engine objected to. */
async function open(path: string, ready: string): Promise<string[]> {
  return withPage(
    browser,
    async (page) => {
      const complaints: string[] = [];
      page.on("pageerror", (e) => complaints.push(`${path}: ${e.message}`));
      page.on("console", (m) => m.type() === "error" && complaints.push(`${path}: ${m.text()}`));
      // Not networkidle: the pages poll, so there is no idle moment to wait for.
      await page.goto(`${url}${path}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(ready, { timeout: 15_000 });
      await page.waitForTimeout(500); // long enough for the first round of requests to come back
      return complaints;
    },
    VIEWPORT,
  );
}

/** Write one change's notes through the extension's own route, the way the card does. */
const writeNotes = (change: string, text: string): Promise<Response> =>
  fetch(`${url}/api/ext/notes/changes/${change}/notes`, {
    method: "PUT",
    body: JSON.stringify({ text }),
  });

/** The settings tree's row for one section, by its label. */
const settingsNode = (page: Page, label: string): Locator =>
  page.locator(".settings-tree").getByRole("button", { name: label, exact: true });

/** Make one unsaved edit on the open settings page: the Jira transition, filled and not saved. */
const editField = async (page: Page, value: string): Promise<void> => {
  await settingsNode(page, "Jira").click();
  await page.getByLabel("Transition on completing one").fill(value);
};

/** Open the settings page and make one unsaved edit on it. */
async function editSettings(page: Page, value: string): Promise<void> {
  await page.goto(`${url}/settings`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".settings-tree");
  await editField(page, value);
}

test.skipIf(!usable)(
  "every page renders without the engine complaining",
  async () => {
    const pages: [string, string][] = [
      ["/", ".change-card"],
      ["/new", ".wizard"],
      ["/azure-devops", ".page"],
      ["/settings", ".settings-tree"],
      ["/actions", ".actions-page"],
      [`/changes/${id}`, ".plan-page"],
      [`/changes/${id}/dashboard`, ".widget"],
      [`/changes/${id}/plan`, ".plan-page"],
      [`/changes/${id}/review`, ".local"],
    ];

    const complaints: string[] = [];
    for (const [path, ready] of pages) complaints.push(...(await open(path, ready)));
    expect(complaints).toEqual([]);
  },
  120_000,
);

test.skipIf(!usable)(
  "the azure-devops page reads live on arrival, fills in row by row, and marks what main has newer",
  async () => {
    await withPage(
      browser,
      async (page) => {
        const started = new Date(Date.now() - 3 * 60_000).toISOString();
        // One service deploying on accept with a known typical duration, one settled and behind its
        // newest main build: the cells the page has to tell apart. Answered here rather than by the
        // server, so the test needs no Azure DevOps login.
        const list = {
          services: [
            {
              name: "example-api",
              pipeline: { id: 1, name: "deploy-example-api" },
              build: { id: 2, name: "build-example-api" },
            },
            {
              name: "example-service",
              pipeline: { id: 3, name: "deploy-example-service" },
              build: { id: 4, name: "build-example-service" },
            },
          ],
          environments: ["accept"],
        };
        const rows: Record<string, unknown> = {
          "example-api": {
            environments: [
              {
                environment: "accept",
                version: "20261109.4",
                at: started,
                state: "pending",
                detail: "deploying 20261109.4",
                url: "https://dev.azure.com/example/proj/_build/results?buildId=9",
                expectedMs: 10 * 60_000,
              },
            ],
          },
          "example-service": {
            environments: [
              {
                environment: "accept",
                version: "20261109.1",
                at: "2026-11-09T08:10:00Z",
                state: "ok",
                detail: "3h ago",
                url: "https://dev.azure.com/example/proj/_build/results?buildId=7",
              },
            ],
          },
        };
        // The api is deploying main's newest build; the service is a build behind it.
        const mains: Record<string, unknown> = {
          "example-api": { newest: { runId: 20, version: "20261109.4", branch: "main" }, known: [] },
          "example-service": {
            newest: { runId: 21, version: "20261109.2", branch: "main", finishedAt: "2026-11-09T09:00:00Z" },
            known: [],
          },
        };

        // Every read the page asks for, by what it asked, and whether it was the row's first.
        const asked: { path: string; live: boolean; first: boolean }[] = [];
        // Set when a read has to still be in flight a moment later, so its state can be read.
        let hold = false;
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const requested = new URL(route.request().url());
          const path = requested.pathname.replace(/^.*\/api\/ext\/azure-devops/, "");
          asked.push({
            path,
            live: requested.searchParams.has("refresh"),
            first: !asked.some((a) => a.path === path),
          });
          if (hold) await new Promise((resolve) => setTimeout(resolve, 1500));
          const service = /^\/services\/([^/]+)\//.exec(path)?.[1] ?? "";
          const answer = path.endsWith("/deployments")
            ? rows[service]
            : path.endsWith("/main-build")
              ? mains[service]
              : path.endsWith("/versions")
                ? []
                : list;
          await route
            .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) })
            .catch(() => undefined);
        });

        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        const refresh = page.locator('button[aria-label="Refresh"]');
        await refresh.waitFor();

        // The control is named, so it is reachable without seeing it — the icon is the only label.
        // It says a read is in flight with `aria-disabled`, which keeps the focus and the tooltip.
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="Refresh"]')
              ?.getAttribute("title")
              ?.startsWith("updated ") ?? false,
          undefined,
          { timeout: 20_000 },
        );
        expect(await refresh.getAttribute("title")).toMatch(
          /^updated (\d+s|\d+m\d+s) ago · refreshing every /,
        );
        expect(await refresh.getAttribute("aria-disabled")).toBe("false");

        const pending = page.locator("tbody tr", { hasText: "example-api" });
        const settled = page.locator("tbody tr", { hasText: "example-service" });
        await settled.getByRole("button", { name: "New" }).waitFor();

        // Arriving is the moment you want the truth: every row's first read is the live one, and
        // the rows are read in table order, deployments before the labels.
        const rowReads = asked.filter((a) => a.first && a.path !== "/services").map((a) => a.path);
        expect(rowReads).toEqual([
          "/services/example-api/deployments",
          "/services/example-service/deployments",
          "/services/example-api/main-build",
          "/services/example-service/main-build",
        ]);
        expect(asked.filter((a) => a.first && a.path !== "/services").every((a) => a.live)).toBe(true);

        // The deploying row is watched: within its ten seconds it reads again, and that tick is not
        // live — otherwise every tick is a live read. The settled row is not asked again.
        const watch = (): { path: string; live: boolean; first: boolean }[] =>
          asked.filter((a) => a.path === "/services/example-api/deployments" && !a.first);
        for (let i = 0; i < 150 && watch().length === 0; i++) await page.waitForTimeout(100);
        expect(watch().length).toBeGreaterThanOrEqual(1);
        expect(watch()[0]!.live).toBe(false);
        expect(asked.filter((a) => a.path === "/services/example-service/deployments")).toHaveLength(1);

        // The deploying environment draws the shared bar; the settled one has nothing to draw.
        expect(await pending.locator(".progress").count()).toBe(1);
        expect(await settled.locator(".progress").count()).toBe(0);

        // The label is on the environment behind main, and only there: the api is deploying main's
        // newest build. Its tooltip says what main has.
        expect(await pending.getByRole("button", { name: "New" }).count()).toBe(0);
        const label = settled.getByRole("button", { name: "New" });
        expect(await label.getAttribute("title")).toMatch(
          /^20261109\.2 on main, built .+ — deploy it to accept$/,
        );

        // Its numbers are the bar's accessible name — a narrow cell hides the elapsed text, and a
        // screen reader must not lose the numbers with it.
        const bar = pending.getByRole("img", { name: /elapsed/ });
        expect(await bar.count()).toBe(1);
        expect(await bar.getAttribute("aria-label")).toMatch(/^\d+m\d+s elapsed, typically 10m00s$/);

        // And neither the bar nor the label costs height: the two rows are the same size.
        const heights = await page
          .locator("tbody tr")
          .evaluateAll((trs) => trs.map((r) => Math.round(r.getBoundingClientRect().height)));
        expect(heights).toHaveLength(2);
        expect(heights[0]).toBe(heights[1]);

        // The label opens the deploy dialog on main's build, aimed at the environment behind it.
        await label.click();
        await page.locator("dialog[open]").getByText("20261109.2").first().waitFor();
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.waitForSelector("dialog[open]", { state: "hidden" });

        // A Refresh click reads every row again, live.
        const before = asked.length;
        await refresh.click();
        for (let i = 0; i < 50 && asked.length - before < 5; i++) await page.waitForTimeout(100);
        expect(
          asked
            .slice(before)
            .filter((a) => a.path !== "/services")
            .every((a) => a.live),
        ).toBe(true);
        await page.waitForFunction(
          () =>
            document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "false",
        );

        // Reduced motion is honoured, not merely declared: a held read makes the spin visible, and
        // with the preference set there is nothing turning while it is in flight.
        hold = true;
        await page.emulateMedia({ reducedMotion: "reduce" });
        await refresh.click();
        await page.waitForFunction(
          () =>
            document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "true",
        );
        expect(await refresh.locator("svg").evaluate((svg) => getComputedStyle(svg).animationName)).toBe(
          "none",
        );
        // And the converse, against the same flight: with the preference off the arrow does turn, so
        // the rule itself is pinned and not only its absence. Deleting the spin fails here.
        await page.emulateMedia({ reducedMotion: "no-preference" });
        expect(await refresh.locator("svg").evaluate((svg) => getComputedStyle(svg).animationName)).toBe(
          "refresh-spin",
        );
        // Let the held reads finish, so the page is quiet before it closes.
        hold = false;
        await page.waitForFunction(
          () =>
            document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "false",
          undefined,
          { timeout: 20_000 },
        );
        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a row whose read fails says so in the row, and the others fill in",
  async () => {
    await withPage(
      browser,
      async (page) => {
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          const broken = path.includes("/services/example-api/");
          const answer = path.endsWith("/deployments")
            ? {
                environments: [
                  { environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" },
                ],
              }
            : path.endsWith("/main-build")
              ? { known: [] }
              : {
                  services: [
                    { name: "example-api", pipeline: { id: 1, name: "deploy-example-api" } },
                    { name: "example-service", pipeline: { id: 3, name: "deploy-example-service" } },
                  ],
                  environments: ["accept"],
                };
          await route
            .fulfill({
              status: broken ? 500 : 200,
              contentType: "application/json",
              body: JSON.stringify(broken ? { error: "azure is down for this one" } : answer),
            })
            .catch(() => undefined);
        });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        await page.locator("tbody tr", { hasText: "example-service" }).getByText("20261109.1").waitFor();
        const broken = page.locator("tbody tr", { hasText: "example-api" });
        await broken.locator(".row-error").getByText("azure is down for this one").waitFor();
        // The page's banner is for the page: one row's failure stays in its row.
        expect(await page.locator(".error-banner").count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "the page has at most four reads out, and a Refresh reads the list and then every row live",
  async () => {
    await withPage(
      browser,
      async (page) => {
        const names = ["a", "b", "c", "d", "e", "f"].map((n) => `svc-${n}`);
        let out = 0;
        let peak = 0;
        let held = true;
        const waiting: (() => void)[] = [];
        const asked: { path: string; live: boolean }[] = [];
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const requested = new URL(route.request().url());
          const path = requested.pathname.replace(/^.*\/api\/ext\/azure-devops/, "");
          asked.push({ path, live: requested.searchParams.has("refresh") });
          out += 1;
          peak = Math.max(peak, out);
          if (held && path !== "/services") await new Promise<void>((resolve) => waiting.push(resolve));
          const answer = path.endsWith("/deployments")
            ? {
                environments: [
                  { environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" },
                ],
              }
            : path.endsWith("/main-build")
              ? { known: [] }
              : {
                  services: names.map((name, id) => ({
                    name,
                    pipeline: { id, name: `deploy-${name}` },
                    build: { id: 100 + id, name: `build-${name}` },
                  })),
                  environments: ["accept"],
                };
          out -= 1;
          await route
            .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) })
            .catch(() => undefined);
        });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        await page.locator("tbody tr").first().waitFor();

        // Every row is drawn before any of them has answered, and four reads are out — not twelve.
        for (let i = 0; i < 50 && waiting.length < 4; i++) await page.waitForTimeout(100);
        await page.waitForTimeout(300);
        expect(await page.locator("tbody tr").count()).toBe(6);
        expect(await page.locator("td.row-loading").count()).toBe(6);
        expect(waiting).toHaveLength(4);
        held = false;
        for (const release of waiting.splice(0)) release();
        await page.locator("td.row-loading").first().waitFor({ state: "detached" });
        expect(peak).toBeLessThanOrEqual(4);

        // A Refresh asks the list, then every row's deployments and main build, each once and live.
        // Counted from a quiet page: the first reads' main builds must all have gone out first.
        for (let i = 0; i < 50 && asked.filter((a) => a.path.endsWith("/main-build")).length < 6; i++) {
          await page.waitForTimeout(100);
        }
        await page.waitForTimeout(300);
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="Refresh"]')
              ?.getAttribute("title")
              ?.startsWith("updated ") ?? false,
        );
        const before = asked.length;
        await page.locator('button[aria-label="Refresh"]').click();
        for (let i = 0; i < 50 && asked.length - before < 13; i++) await page.waitForTimeout(100);
        await page.waitForTimeout(300);
        const refreshed = asked.slice(before);
        expect(refreshed[0]?.path).toBe("/services");
        expect(
          refreshed
            .slice(1)
            .map((a) => a.path)
            .sort(),
        ).toEqual(
          names.flatMap((name) => [`/services/${name}/deployments`, `/services/${name}/main-build`]).sort(),
        );
        // The list too: a Refresh is where an `az` that cannot be reached shows, not the cached list.
        expect(refreshed.every((a) => a.live)).toBe(true);
        expect(asked[0]).toEqual({ path: "/services", live: true });
        expect(peak).toBeLessThanOrEqual(4);
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a service listed again from another project is a new row, not the old one's deployments",
  async () => {
    await withPage(
      browser,
      async (page) => {
        let project = "first";
        let releaseRow: (() => void) | undefined;
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          let answer: unknown;
          if (path.endsWith("/deployments")) {
            // The second project's row is held, so the test can see what stands in for it meanwhile.
            if (project === "second") await new Promise<void>((resolve) => (releaseRow = resolve));
            const version = project === "first" ? "20261109.1" : "20261109.7";
            answer = { environments: [{ environment: "accept", version, state: "ok", detail: "3h ago" }] };
          } else if (path.endsWith("/main-build")) {
            answer = { known: [] };
          } else {
            answer = {
              services: [
                { name: "svc-a", pipeline: { id: project === "first" ? 1 : 2, name: "deploy-svc-a" } },
              ],
              environments: ["accept"],
              target: { organization: "https://dev.azure.com/example", project },
            };
          }
          await route
            .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) })
            .catch(() => undefined);
        });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        const row = page.locator("tbody tr", { hasText: "svc-a" });
        await row.getByText("20261109.1").waitFor();

        project = "second";
        await page.locator('button[aria-label="Refresh"]').click();
        await row.locator("td.row-loading").waitFor();
        expect(await row.getByText("20261109.1").count()).toBe(0);
        for (let i = 0; i < 50 && !releaseRow; i++) await page.waitForTimeout(100);
        releaseRow?.();
        await row.getByText("20261109.7").waitFor();
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a pipeline list az could not read says why, and a Refresh brings the table once it can",
  async () => {
    await withPage(
      browser,
      async (page) => {
        let loggedIn = false;
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          const answer = path.endsWith("/deployments")
            ? {
                environments: [
                  { environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" },
                ],
              }
            : path.endsWith("/main-build")
              ? { known: [] }
              : loggedIn
                ? {
                    services: [{ name: "svc-a", pipeline: { id: 1, name: "deploy-svc-a" } }],
                    environments: ["accept"],
                  }
                : {
                    services: [],
                    environments: ["accept"],
                    error: "az pipelines list failed: ERROR: please run az login",
                  };
          await route
            .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) })
            .catch(() => undefined);
        });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        await page
          .locator(".error-banner")
          .getByText("az pipelines list failed: ERROR: please run az login")
          .waitFor();
        expect(await page.locator("tbody tr").count()).toBe(0);

        loggedIn = true;
        await page.locator('button[aria-label="Refresh"]').click();
        await page.locator("tbody tr", { hasText: "svc-a" }).waitFor();
        expect(await page.locator(".error-banner").count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a cell says it is still checking main, and why there is no label once it knows",
  async () => {
    await withPage(
      browser,
      async (page) => {
        const release: (() => void)[] = [];
        await page.route("**/api/ext/azure-devops/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          const service = /\/services\/([^/]+)\//.exec(path)?.[1] ?? "";
          const cell = (environment: string, version: string): unknown => ({
            environment,
            version,
            state: "ok",
            detail: "3h ago",
          });
          let status = 200;
          let answer: unknown;
          if (path.endsWith("/deployments")) {
            answer = {
              environments:
                service === "ahead-svc"
                  ? [cell("accept", "20261109.9"), cell("production", "20261109.1")]
                  : [cell("accept", "20261109.2"), cell("production", "20261109.2")],
            };
          } else if (path.endsWith("/main-build")) {
            // Held until the test has seen the placeholders.
            await new Promise<void>((resolve) => release.push(resolve));
            if (service === "broken-svc") {
              status = 500;
              answer = { error: "azure is down" };
            } else {
              answer = { newest: { runId: 9, version: "20261109.2", branch: "main" }, known: [] };
            }
          } else {
            answer = {
              services: ["ahead-svc", "broken-svc", "plain-svc", "nobuild-svc"].map((name, id) => ({
                name,
                pipeline: { id, name: `deploy-${name}` },
                // A service without a build pipeline has no main build to wait for.
                ...(name === "nobuild-svc" ? {} : { build: { id: 100 + id, name: `build-${name}` } }),
              })),
              environments: ["accept", "production"],
            };
          }
          await route
            .fulfill({ status, contentType: "application/json", body: JSON.stringify(answer) })
            .catch(() => undefined);
        });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        const row = (name: string): Locator => page.locator("tbody tr", { hasText: name });

        // While main is being read, every cell that holds a version says so, in the label's place;
        // the service without a build pipeline has nothing to wait for.
        await row("plain-svc").getByText("20261109.2").first().waitFor();
        for (let i = 0; i < 50 && release.length < 3; i++) await page.waitForTimeout(100);
        expect(await page.locator(".main-mark.checking").count()).toBe(6);
        expect(await row("nobuild-svc").locator(".main-mark").count()).toBe(0);
        expect(await page.locator(".main-mark.checking").first().getAttribute("title")).toBe(
          "checking the newest main build",
        );

        for (const answer of release.splice(0)) answer();
        await page.locator(".main-mark.checking").first().waitFor({ state: "detached" });

        // Once known: New where behind, nothing where not — with the version saying why.
        const ahead = row("ahead-svc");
        await ahead.getByRole("button", { name: "New" }).waitFor();
        expect(await ahead.getByRole("button", { name: "New" }).count()).toBe(1);
        expect(await ahead.getByText("20261109.9").getAttribute("title")).toBe(
          "newer than main (20261109.2)",
        );
        expect(await row("plain-svc").getByText("20261109.2").first().getAttribute("title")).toBe(
          "up to date with main (20261109.2)",
        );
        // And a read that failed says so where the label would be, rather than passing for "nothing new".
        const failed = row("broken-svc").locator(".main-mark.failed");
        expect(await failed.count()).toBe(2);
        expect(await failed.first().getAttribute("title")).toContain("could not read the newest main build");
        expect(await row("broken-svc").getByRole("button", { name: "New" }).count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  60_000,
);

/** The deployments page's answers, as the server would give them: one service, settled on accept. */
const settledList = {
  services: [
    {
      name: "example-api",
      pipeline: { id: 1, name: "deploy-example-api" },
      build: { id: 2, name: "build-example-api" },
    },
  ],
  environments: ["accept"],
  target: { organization: "https://dev.azure.com/example", project: "proj" },
};
const settledRow = {
  environments: [
    {
      environment: "accept",
      version: "20261109.4",
      at: "2026-11-09T08:10:00Z",
      state: "ok",
      detail: "3h ago",
    },
  ],
};

/** What the dialog is offered: a build still running, and one that finished. */
const offeredBuilds = (options: { building: boolean }): unknown[] => [
  {
    runId: 2,
    buildNumber: "b2",
    branch: "main",
    deployedTo: [],
    ...(options.building
      ? {
          running: true,
          startedAt: "2026-11-09T09:00:00Z",
          expectedMs: 10 * 60_000,
        }
      : { version: "20261109.5", finishedAt: "2026-11-09T09:04:00Z" }),
  },
  {
    runId: 1,
    buildNumber: "b1",
    version: "20261109.4",
    branch: "main",
    finishedAt: "2026-11-09T08:10:00Z",
    deployedTo: ["accept"],
  },
];

/** Open the deploy dialog against the stubbed routes, and record every versions read it makes.
 * The clock is Playwright's, so the ten-second watch can be walked forward instead of waited for. */
async function openDeployDialog(options: { building: boolean }): Promise<{
  page: Page;
  asked: () => string[];
  setBuilding: (building: boolean) => void;
  /** Fail the versions reads that come next, so a tick's failure can be seen and recovered from. */
  setFailing: (failing: boolean) => void;
  /** Hold the next versions answer until the returned function is called, so a read can be caught
   * in flight. */
  holdNext: () => () => void;
}> {
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.clock.install();
  let building = options.building;
  let failing = false;
  let held: { promise: Promise<void>; release: () => void } | null = null;
  const reads: string[] = [];
  await page.route("**/api/ext/azure-devops/**", async (route) => {
    const requested = new URL(route.request().url());
    const versions = requested.pathname.endsWith("/versions");
    const branches = requested.pathname.endsWith("/pipeline-branches");
    if (versions) {
      // Every versions read names the target the dialog deploys to; what varies is whether it is live.
      expect(Object.fromEntries(requested.searchParams)).toMatchObject({
        organization: settledList.target.organization,
        project: settledList.target.project,
        pipelineId: String(settledList.services[0]!.pipeline.id),
      });
      reads.push(requested.searchParams.has("refresh") ? "?refresh=1" : "");
    }
    if (held) await held.promise;
    const failed = versions && failing;
    const answer = failed
      ? { error: "azure is down" }
      : branches
        ? // The repository's branches, as the dialog asks for them on its Change click.
          { default: "main", branches: ["main", "release/1"] }
        : versions
          ? offeredBuilds({ building })
          : requested.pathname.endsWith("/deployments")
            ? settledRow
            : requested.pathname.endsWith("/main-build")
              ? { known: [] }
              : settledList;
    // Fulfilling a request the dialog has already cancelled is not an error worth failing on.
    await route
      .fulfill({
        status: failed ? 500 : 200,
        contentType: "application/json",
        body: JSON.stringify(answer),
      })
      .catch(() => undefined);
  });
  await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
  // The page's first read is deferred by a task, which a fake clock only runs when walked forward.
  await page.clock.runFor(100);
  await page.waitForSelector(".table.deployments");
  await page.getByRole("button", { name: "Deploy…" }).click();
  await page.waitForSelector("dialog[open] .versions");
  const holdNext = (): (() => void) => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    held = {
      promise,
      release: () => {
        held = null;
        release();
      },
    };
    return () => held?.release();
  };
  return {
    page,
    asked: () => reads,
    setBuilding: (next) => (building = next),
    setFailing: (next) => (failing = next),
    holdNext,
  };
}

/** Wait (in test time, which the page's fake clock does not touch) until a read has left the page. */
async function untilReads(get: () => string[], count: number): Promise<void> {
  for (let i = 0; i < 100 && get().length < count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(get()).toHaveLength(count);
}

/** Give a read that should not happen room to arrive, and then say that it did not: a request the
 * page fires is on the wire a moment after the clock has moved, not in the same tick. */
async function noMoreReads(get: () => string[], count: number): Promise<void> {
  for (let i = 0; i < 20 && get().length === count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(get()).toHaveLength(count);
}

test.skipIf(!usable)(
  "the deploy dialog reads live when it opens, and watches a running build",
  async () => {
    const { page, asked, setBuilding } = await openDeployDialog({ building: true });
    try {
      // The open is live: the row you clicked is old, and this is the decision. One read, and it is
      // the live one.
      expect(asked()).toEqual(["?refresh=1"]);
      // The running build is shown with its progress bar, and cannot be picked yet — there is no
      // version to pick. The one that finished can be.
      const building = page.locator("dialog[open] .versions .pick.building");
      expect(await building.count()).toBe(1);
      expect(await building.locator(".progress").count()).toBe(1);
      expect(await building.locator('input[name="version"]').isDisabled()).toBe(true);
      const finished = page.locator("dialog[open] .versions .pick").filter({ hasText: "20261109.4" });
      expect(await finished.locator('input[name="version"]').isDisabled()).toBe(false);
      expect(await page.locator('dialog[open] input[name="version"]:checked').count()).toBe(1);

      // The watch is ten seconds, not sooner: nine seconds on, nothing has been asked.
      setBuilding(false);
      await page.clock.fastForward(9_000);
      await noMoreReads(asked, 1);

      // The tenth second asks again, live, and the build that finished gains its version.
      await page.clock.fastForward(1_000);
      await page.getByText("20261109.5").waitFor();
      expect(asked()).toEqual(["?refresh=1", "?refresh=1"]);
      // A tick replaces the rows and nothing else: what was picked is still picked.
      const picked = page.locator('dialog[open] input[name="version"]:checked');
      expect(await picked.count()).toBe(1);
      expect(await picked.evaluate((input) => input.parentElement?.textContent ?? "")).toContain(
        "20261109.4",
      );

      // Nothing is running any more, so the watch has stopped: closing and waiting changes nothing.
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForSelector("dialog[open]", { state: "hidden" });
      await page.clock.fastForward(30_000);
      await noMoreReads(asked, 2);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "closing the dialog while a build is running stops the watching",
  async () => {
    const { page, asked } = await openDeployDialog({ building: true });
    try {
      expect(asked()).toEqual(["?refresh=1"]);

      // Cancel before any tick: the watch must go with the dialog, not keep reading behind it.
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForSelector("dialog[open]", { state: "hidden" });
      await page.clock.fastForward(30_000);
      await noMoreReads(asked, 1);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a read in flight when the dialog closes is dropped, and reopening reads again",
  async () => {
    const { page, asked, holdNext } = await openDeployDialog({ building: true });
    try {
      expect(asked()).toEqual(["?refresh=1"]);

      // A tick, caught in the route before it answers, and the dialog closed while it is out.
      const release = holdNext();
      await page.clock.fastForward(10_000);
      await untilReads(asked, 2);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForSelector("dialog[open]", { state: "hidden" });
      release();
      await page.clock.fastForward(30_000);
      // The abandoned answer lands on nothing, and the stopped watch asks nothing more.
      await noMoreReads(asked, 2);

      // Reopening is a fresh decision, so it reads again — live.
      await page.getByRole("button", { name: "Deploy…" }).click();
      await page.waitForSelector("dialog[open] .versions");
      await untilReads(asked, 3);
      expect(asked()[2]).toBe("?refresh=1");
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a failed tick says so, and the next good one takes it back",
  async () => {
    const { page, asked, setFailing } = await openDeployDialog({ building: true });
    try {
      setFailing(true);
      await page.clock.fastForward(10_000);
      await untilReads(asked, 2);
      await page.getByText("azure is down").waitFor();

      // The list recovers, and the banner belongs to the read that failed: it goes with it, or the
      // dialog keeps accusing a list that is fine.
      setFailing(false);
      await page.clock.fastForward(10_000);
      await untilReads(asked, 3);
      await page.locator("dialog[open] .error-banner").waitFor({ state: "hidden" });
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a deploy dialog with nothing running reads once",
  async () => {
    const { page, asked } = await openDeployDialog({ building: false });
    try {
      expect(asked()).toEqual(["?refresh=1"]);

      // The open is the only read: a list of finished builds cannot change while you look at it.
      await page.clock.fastForward(10_000);
      await page.clock.fastForward(10_000);
      await noMoreReads(asked, 1);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the deploy dialog offers a pipeline version only once Change is pressed",
  async () => {
    const { page } = await openDeployDialog({ building: false });
    try {
      // Opening asks nothing about branches: the default is what you want almost always, and the
      // list is two CLI calls.
      const field = page.locator("dialog[open] .pipeline-version");
      await field.waitFor();
      expect(await field.locator(".current").innerText()).toBe("default branch");
      expect(await field.locator("select").count()).toBe(0);

      await field.getByRole("button", { name: "Change" }).click();
      const select = field.locator("select");
      await select.waitFor();
      // The default stays a choice of its own — empty value, no `--branch` — and it now carries the
      // pipeline's own name for it.
      expect(await select.locator("option").allInnerTexts()).toEqual([
        "default branch (main)",
        "main",
        "release/1",
      ]);
      expect(await select.inputValue()).toBe("");

      await select.selectOption("release/1");
      // What the click is about to do, said beside the button rather than on it: the button is
      // already the longest control in the dialog.
      expect(await page.locator("dialog[open] .dialog-actions .from").innerText()).toBe("from release/1");
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the cards offer their editors, and a finished change offers none",
  async () => {
    const page = await browser.newPage({ viewport: VIEWPORT });
    try {
      await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".widget");

      // The three cards that own something editable: the repository list and the two ticket links.
      await page.waitForSelector('button[title="Edit Local changes"]');
      expect(await page.locator('button[title="Edit Jira"]').count()).toBe(1);
      expect(await page.locator('button[title="Edit GitHub issues"]').count()).toBe(1);

      // The editor opens over its picker, and Escape closes it again.
      await page.locator('button[title="Edit Jira"]').click();
      await page.waitForSelector("dialog[open] .issues");
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog[open]", { state: "hidden" });
    } finally {
      await page.close();
    }

    // A finished change is a record: nothing on its page offers an edit.
    const done = "PROJ-PAGES-DONE";
    const created = await fetch(`${url}/api/changes`, {
      method: "POST",
      body: JSON.stringify({ id: done, checkouts: [], state: "Ideation" }),
    });
    expect(created.ok).toBe(true);
    const cancelled = await fetch(`${url}/api/changes/${done}/cancel`, {
      method: "POST",
      body: JSON.stringify({ force: true }),
    });
    expect(cancelled.ok).toBe(true);
    const closed = await browser.newPage({ viewport: VIEWPORT });
    await closed.goto(`${url}/changes/${done}/dashboard`, { waitUntil: "domcontentloaded" });
    await closed.waitForSelector(".widget");
    expect(await closed.locator('button[title^="Edit "]').count()).toBe(0);
    await closed.close();
  },
  120_000,
);

test.skipIf(!usable)(
  "the settings page reads and writes",
  async () => {
    // The page whose failure mode is a sentence about nothing: /api/settings answering with the
    // app's own HTML, parsed as JSON.
    const page = await browser.newPage({ viewport: VIEWPORT });
    try {
      await page.goto(`${url}/settings`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".settings-tree");
      expect(await page.locator(".error-banner").count()).toBe(0);

      // One section at a time: the page opens on Locations, and the Jira field is not there
      // until its row in the tree is chosen. The scope bar (Global and the workspaces) sits
      // inside the detail view, above the fields.
      expect((await page.locator(".settings-detail .breadcrumb").innerText()).trim()).toBe(
        "Workspace \u203a Locations",
      );
      expect(await page.getByLabel("Transition on completing one").count()).toBe(0);

      // The extension's settings are on its own tree row now, so the page has to be asked for it.
      await settingsNode(page, "Jira").click();
      await page.getByLabel("Transition on completing one").fill("Ready for release");
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });

      // The window's own section, whose one setting so far is the right-click menu: taking it away is
      // the decision that gets written down, since a menu is the default.
      const box = page.getByLabel("Right-click menu");
      await settingsNode(page, "Window").click();
      await box.uncheck();
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });
      expect(await box.isChecked()).toBe(false);

      // And putting it back clears the decision, so the default applies again. The box reads the
      // decision or the default — never the effective value, which *is* the file's value, and which
      // made "off" the only state you could reach.
      await box.check();
      expect(await box.isChecked()).toBe(true);
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".hint.saved", { timeout: 10_000 });
      expect(await box.isChecked()).toBe(true);
    } finally {
      await page.close();
    }

    const written = (await fetch(`${url}/api/settings`).then((r) => r.json())) as {
      file: { extensionSettings?: { jira?: { doneTransition?: string } }; contextMenu?: boolean };
      effective: { contextMenu: boolean };
    };
    // The Jira fields are the extension's own now, stored under its name rather than as
    // top-level config keys.
    expect(written.file.extensionSettings?.jira?.doneTransition).toBe("Ready for release");
    expect(written.file.contextMenu).toBe(true);
    expect(written.effective.contextMenu).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "leaving settings with unsaved edits asks first",
  async () => {
    // The draft is the page's until Save, so leaving would take it with it — unless the question
    // is answered first (docs/manual/configuration.md). Stay keeps the edit where it is, Discard
    // leaves without writing it, Save and leave writes it on the way out.
    const file = async (): Promise<Record<string, unknown>> =>
      (
        (await fetch(`${url}/api/settings`).then((r) => r.json())) as {
          file: Record<string, unknown>;
        }
      ).file;
    const before = await file();

    return withPage(
      browser,
      async (page) => {
        // The prompt by its own words: the directory fields keep their pickers in the DOM, closed.
        const prompt = page.locator("dialog", { hasText: "Unsaved settings" });
        await editSettings(page, "typed and left behind");

        // Stay: asked, and nothing else happens.
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        await prompt.waitFor();
        expect(new URL(page.url()).pathname).toBe("/settings");
        await page.getByRole("button", { name: "Stay", exact: true }).click();
        await prompt.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe("/settings");
        expect(await page.getByLabel("Transition on completing one").inputValue()).toBe(
          "typed and left behind",
        );

        // Discard and leave: the overview shows, and the file never saw the edit.
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        await prompt.waitFor();
        await page.getByRole("button", { name: "Discard and leave", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/");
        await page.locator(".change-card").first().waitFor();
        expect(await file()).toEqual(before);

        // Save and leave: the same question, and the edit is written on the way out.
        await editSettings(page, "saved past the guard");
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        await prompt.waitFor();
        await page.getByRole("button", { name: "Save and leave", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/");
        await page.locator(".change-card").first().waitFor();
        const written = (await fetch(`${url}/api/settings`).then((r) => r.json())) as {
          file: { extensionSettings?: { jira?: { doneTransition?: string } } };
        };
        expect(written.file.extensionSettings?.jira?.doneTransition).toBe("saved past the guard");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the guard holds Back too, and leaves the history usable",
  async () => {
    // Back is the likeliest accidental exit, so it gets the same question — with the settings URL
    // put back while the answer is pending, so the address bar and the page never disagree. After
    // answering, Back and Forward still walk the history in both directions: the guard's restore
    // strands no entry.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/settings`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".settings-tree");
        // A clean visit away and back first, so Back has somewhere to go.
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/");
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/settings");
        await page.waitForSelector(".settings-tree");
        await editField(page, "typed and left behind");

        await page.goBack();
        // The prompt by its own words: the directory fields keep their pickers in the DOM, closed.
        const prompt = page.locator("dialog", { hasText: "Unsaved settings" });
        await prompt.waitFor();
        expect(new URL(page.url()).pathname).toBe("/settings");
        await page.getByRole("button", { name: "Discard and leave", exact: true }).click();
        await page.waitForFunction(() => location.pathname === "/");

        // Back to the settings the guard put back — a fresh page, clean, no question — and Forward to
        // where the answer left off.
        await page.goBack();
        await page.waitForFunction(() => location.pathname === "/settings");
        await page.waitForSelector(".settings-tree");
        expect(await prompt.count()).toBe(0);
        await page.goForward();
        await page.waitForFunction(() => location.pathname === "/");
        expect(await prompt.count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a save that fails keeps you there with the draft",
  async () => {
    // Save and leave runs the page's own save, so its failure is the page's own: the dialog
    // closes, the error banner explains, and the draft is still there to retry or to leave.
    await withPage(
      browser,
      async (page) => {
        await page.route(
          (u) => u.pathname === "/api/settings",
          async (route) => {
            if (route.request().method() === "PUT") {
              await route.fulfill({
                status: 500,
                contentType: "application/json",
                body: JSON.stringify({ error: "the disk is full" }),
              });
              return;
            }
            await route.continue();
          },
        );
        await editSettings(page, "kept when the save fails");
        await page.getByRole("button", { name: "Changes", exact: true }).click();
        // The prompt by its own words: the directory fields keep their pickers in the DOM, closed.
        const prompt = page.locator("dialog", { hasText: "Unsaved settings" });
        await prompt.waitFor();
        await page.getByRole("button", { name: "Save and leave", exact: true }).click();
        await prompt.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe("/settings");
        expect(await page.getByLabel("Transition on completing one").inputValue()).toBe(
          "kept when the save fails",
        );
        expect((await page.locator(".error-banner").innerText()).trim()).toContain("the disk is full");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the unsaved marker does not resize the notes card",
  async () => {
    // The marker sits in the heading's flex line and comes and goes as you type, so any size or
    // margin it contributes changes the height of the heading — and of what the card contains —
    // on every keystroke. It must be smaller than the title and take no space of its own. The
    // card's outer height is the dashboard column's leftover (it is the last card, and grows to
    // fill), so the boxes measured are the ones the marker can move: the heading and the editor.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const card = page.locator(".widget:has(.md-editor)");
        await card.waitFor();
        const heading = card.locator("h3");
        const editor = card.locator(".md-editor");
        await editor.locator(".cm-content").waitFor();
        // A sibling card's first read, or the bundled font, can settle after the card appears;
        // measuring the marker against that would be measuring the page, not the marker.
        await settleLayout(page);
        const headingHeight = (): Promise<number> =>
          heading.evaluate((h) => h.getBoundingClientRect().height);
        const editorHeight = (): Promise<number> =>
          editor.evaluate((section) => section.getBoundingClientRect().height);

        const before = { heading: await headingHeight(), editor: await editorHeight() };
        await fillEditor(editor, "a note");
        await card.locator("h3 .summary", { hasText: "unsaved" }).waitFor();
        await settleLayout(page);

        expect(await headingHeight()).toBe(before.heading);
        expect(await editorHeight()).toBe(before.editor);
        const sizes = await heading.evaluate((h) => ({
          title: parseFloat(getComputedStyle(h).fontSize),
          marker: parseFloat(getComputedStyle(h.querySelector(".summary")!).fontSize),
        }));
        expect(sizes.marker).toBeLessThan(sizes.title);
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the notes editor is still yours to resize",
  async () => {
    // The textarea it replaced had a resize grip, and a long note deserves more than one fixed
    // window: the corner drags the box taller and the text scrolls inside it.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const editor = page.locator(".widget:has(.md-editor) .md-editor");
        await editor.waitFor();
        const before = await editor.boundingBox();
        if (!before) throw new Error("the notes editor did not lay out");
        await page.mouse.move(before.x + before.width - 1, before.y + before.height - 1);
        await page.mouse.down();
        await page.mouse.move(before.x + before.width - 1, before.y + before.height + 80, { steps: 5 });
        await page.mouse.up();
        const after = await editor.boundingBox();
        if (!after) throw new Error("the notes editor went away");
        expect(after.height).toBeGreaterThan(before.height + 40);
      },
      VIEWPORT,
    );
  },
  45_000,
);
test.skipIf(!usable)(
  "the documents sit left of the status cards",
  async () => {
    // The dashboard's two regions: the change's documents (notes and any document widget) on the
    // left, the status cards on the right — the plan is a view of its own now. In a panel this
    // wide both are present, so the grid has two columns and the status region starts where the
    // documents end.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.locator(".change-body").evaluate((body) => {
          (body as HTMLElement).style.setProperty("--panel-width", "800px");
        });
        const documents = page.locator(".column.documents");
        await documents.locator(".md-editor").waitFor();
        const status = page.locator(".column.status");
        await status.locator(".widget").first().waitFor();
        expect(await status.locator(".widget").count()).toBeGreaterThan(0);

        const docBox = await documents.boundingBox();
        const statusBox = await status.boundingBox();
        if (!docBox || !statusBox) throw new Error("the dashboard's columns did not lay out");
        expect(statusBox.x).toBeGreaterThanOrEqual(docBox.x + docBox.width);
      },
      { width: 1440, height: 900 },
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a long ticket title wraps inside its card, and an identity label stays whole",
  async () => {
    // A ticket row's label is prose — Jira's `PROJ-123 <summary>`, GitHub's `#123 <title>` — in a row
    // whose label was styled for an identifier. It must wrap rather than widen the card. Beside it,
    // a shipped identity row (a repository name beside its long status and path) must keep its label
    // on one line: the detail may never take the label's line away. The card comes from the
    // dashboard's own routes, so no integration and no network are involved. Every width the
    // dashboard lays out at is measured: two columns from 1280px, one below it.
    const cardTitle = "Long ticket";
    const longLabel =
      "PROJ-123 When the deployment fails because the configuration file references a secret that is " +
      "missing from the environment the error message repeats the whole path and the token " +
      "unbreakabletokenwithoutanyspacesatallthatcannotfitonasinglelineanywhere";
    const identityLabel = "corvi-shot-src";
    // A shipped identity row: the repository name beside its state and path. The path is long
    // enough to wrap, which is what the detail is for.
    const identityDetail =
      "clean, no upstream · /Users/wessel/.corvi/changes/PROJ-123/checkouts/corvi-shot-src";
    type LabelLayout = {
      readonly scrollWidth: number;
      readonly clientWidth: number;
      readonly height: number;
      readonly lineHeight: number;
      readonly lines: number;
      readonly text: string;
      readonly textOverflow: string;
    };
    type Layout = {
      readonly prose: LabelLayout;
      readonly identity: LabelLayout;
      readonly cardStaysInPage: boolean;
      readonly pageScrollWidth: number;
      /** The layout viewport: narrower than `window.innerWidth` when a classic scrollbar is drawn,
       * so it is the width a page must not overflow. */
      readonly layoutWidth: number;
    };

    return withPage(
      browser,
      async (page) => {
        // The listed cards gain one the page draws like any other; its widget is the stub below. Every
        // other card answers empty, so the page's width is decided by the rows under test and not by an
        // unrelated card's prose (the fixture's checkout path, for one).
        await page.route("**/api/changes/*/cards", async (route) => {
          const response = await route.fetch();
          const cards = (await response.json()) as Record<string, unknown>[];
          await route.fulfill({
            response,
            json: [...cards, { name: "long-ticket", title: cardTitle, perRepo: false, column: "right" }],
          });
        });
        await page.route("**/api/changes/*/cards/*", (route) =>
          route.fulfill({
            json: { integration: "stub", title: "Stubbed", state: "none", summary: "", items: [] },
          }),
        );
        // The per-repository cards load their rows separately; without this the fixture's own checkout
        // path — much longer than a real change directory — would decide the page's width.
        await page.route("**/api/changes/*/cards/*/items*", (route) =>
          route.fulfill({ json: { items: [] } }),
        );
        await page.route("**/api/changes/*/cards/long-ticket", (route) =>
          route.fulfill({
            json: {
              integration: "jira",
              title: cardTitle,
              state: "ok",
              summary: "",
              items: [
                { label: longLabel, detail: "Open" },
                { label: identityLabel, detail: identityDetail },
              ],
            },
          }),
        );

        const measure = (): Promise<Layout | null> =>
          page.evaluate(
            ({ title, identity }: { title: string; identity: string }) => {
              const card = [...document.querySelectorAll<HTMLElement>(".widget")].find((widget) =>
                (widget.querySelector("h3")?.textContent ?? "").includes(title),
              );
              const rowOf = (prefix: string): HTMLElement | null =>
                [...(card?.querySelectorAll<HTMLElement>(".item .label") ?? [])].find((label) =>
                  (label.textContent ?? "").startsWith(prefix),
                ) ?? null;
              const prose = rowOf("PROJ-123");
              const identityLabel = rowOf(identity);
              if (!card || !prose || !identityLabel) return null;
              const layout = (label: HTMLElement): LabelLayout => {
                const box = label.getBoundingClientRect();
                const style = getComputedStyle(label);
                // A range over the label's own contents reports one rect per line box, which a block's
                // own rect cannot.
                const range = document.createRange();
                range.selectNodeContents(label);
                const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
                return {
                  scrollWidth: label.scrollWidth,
                  clientWidth: label.clientWidth,
                  height: box.height,
                  lineHeight: Number.parseFloat(style.lineHeight),
                  lines: lines.size,
                  text: label.textContent ?? "",
                  textOverflow: style.textOverflow,
                };
              };
              // The panel is clipped to its width, so the dashboard's own scroller is what says
              // whether anything inside it is wider than the room it has.
              const panel = document.querySelector<HTMLElement>(".change-panel");
              const scroller = document.querySelector<HTMLElement>(".change-panel .widgets-fieldset");
              return {
                prose: layout(prose),
                identity: layout(identityLabel),
                cardStaysInPage:
                  card.getBoundingClientRect().right <= (panel?.getBoundingClientRect().right ?? 0) + 0.5,
                pageScrollWidth: scroller?.scrollWidth ?? Number.POSITIVE_INFINITY,
                layoutWidth: scroller?.clientWidth ?? 0,
              };
            },
            { title: cardTitle, identity: identityLabel },
          );

        /** The two-column grid starts when both sides have content and the panel is at least 640px
         * wide. Waited for rather than slept through: the reflow is what the measurement depends on. */
        const waitForColumns = (columns: "two" | "one"): Promise<unknown> =>
          page.waitForFunction((want: boolean) => {
            const documents = document.querySelector(".column.documents");
            const status = document.querySelector(".column.status");
            if (!documents || !status) return false;
            const sideBySide =
              status.getBoundingClientRect().left >= documents.getBoundingClientRect().right - 1;
            return sideBySide === want;
          }, columns === "two");

        const check = async (width: number, columns: "two" | "one"): Promise<void> => {
          // This change has no terminal, so its view has the whole page: the panel is sized itself.
          await page.locator(".change-panel").evaluate((panel, w) => {
            Object.assign((panel as HTMLElement).style, { flex: "none", width: `${String(w)}px` });
          }, width);
          await waitForColumns(columns);
          const layout = await measure();
          if (!layout) throw new Error(`the stubbed ticket card did not render at ${width}px`);
          // The prose label wraps: it fits its own box, is all there, and is more than one line.
          expect(layout.prose.scrollWidth).toBeLessThanOrEqual(layout.prose.clientWidth);
          expect(layout.prose.text).toBe(longLabel);
          expect(layout.prose.textOverflow).not.toBe("ellipsis");
          expect(layout.prose.lines).toBeGreaterThan(1);
          expect(layout.prose.height).toBeGreaterThan(layout.prose.lineHeight);

          // The identity label is whole: one line, its own height, not squeezed into the detail.
          expect(layout.identity.text).toBe(identityLabel);
          expect(layout.identity.lines).toBe(1);
          expect(layout.identity.height).toBeLessThanOrEqual(layout.identity.lineHeight + 0.5);
          expect(layout.identity.scrollWidth).toBeLessThanOrEqual(layout.identity.clientWidth);

          // Neither the card nor the page reaches past the layout viewport.
          expect(layout.cardStaysInPage).toBe(true);
          expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.layoutWidth);
        };

        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.locator(".widget", { hasText: cardTitle }).first().waitFor({ timeout: 15_000 });
        await page.locator(".column.documents .md-editor").waitFor({ timeout: 15_000 });
        await check(900, "two");
        // 640 is the narrowest two-column panel: the squeeze on each column is at its worst there.
        await check(640, "two");
        await check(560, "one");
        // The narrowest panel there is: one column, and still nothing past its edge.
        await check(320, "one");
      },
      { width: 1440, height: 900 },
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "the checkouts card reads the change's repositories through the typed client",
  async () => {
    // The first browser consumer of the new slice: the card fetches the typed operation, decodes
    // the DTO, and shows the projected state and the branch the worktree actually holds.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const card = page.locator('[data-testid="checkouts"]');
        await card.locator(".checkout-row").first().waitFor();
        expect(await card.locator(".checkout-name").first().innerText()).toBe("example-api");
        expect(await card.locator(".checkout-state").first().innerText()).toBe("Active");
        expect(await card.locator(".checkout-detail").first().innerText()).toContain(`${id}-x`);
      },
      { width: 1440, height: 900 },
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "switching changes shows the new change's notes, not the one just left",
  async () => {
    // A change's notes are its own: the change you open must show them, not the ones you were
    // typing into the change you left. The read is asynchronous, so this waits for what ends up
    // on screen rather than for a single tick.
    const left = "notes of the change you leave";
    const opened = "notes of the change you open";
    await writeNotes(id, left);
    await writeNotes(other, opened);

    return withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const notes = page.locator(".md-editor");
        await notes.waitFor();
        /** The notes card's text, once it is what it should be; the load is asynchronous like every
         * other, so this is the page's own answer after a bounded wait rather than immediately. */
        const notesAre = async (want: string): Promise<string> => {
          let shown = "";
          for (let i = 0; i < 25; i++) {
            shown = await editorText(notes);
            if (shown === want) break;
            await Bun.sleep(200);
          }
          return shown;
        };
        expect(await notesAre(left)).toBe(left);

        // Type into it, then switch before the debounced save has landed: the in-flight text must not
        // be inherited by the change you open.
        await fillEditor(notes, "typed into the change you leave");
        await page.locator(".sidebar .entry.change", { hasText: `${other}-x` }).click();
        await page.waitForFunction((want) => location.pathname === `/changes/${want}`, other);
        // A change opens on its plan now; its notes are on the dashboard beside it.
        await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
        await page.waitForURL(`**/changes/${other}/dashboard`);
        expect(await notesAre(opened)).toBe(opened);

        // Leaving flushed: the card going away wrote what was typed into the change you left, without
        // waiting for the debounce. The read is polled like the ones above — the flush is
        // fire-and-forget — so this waits for what lands rather than for a tick.
        const leftOnDisk = async (): Promise<string> => {
          let text = "";
          for (let i = 0; i < 25; i++) {
            const read = (await fetch(`${url}/api/ext/notes/changes/${id}/notes`).then((r) => r.json())) as {
              text: string | null;
            };
            text = read.text ?? "";
            if (text === "typed into the change you leave") break;
            await Bun.sleep(200);
          }
          return text;
        };
        expect(await leftOnDisk()).toBe("typed into the change you leave");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a read from the change you left does not land on the one you opened",
  async () => {
    // The load is asynchronous, so a change's notes can still be on their way when you switch.
    // The card that asked for them is the one that must take the answer: a response from the
    // change you left, arriving after the new change's, would otherwise write its text into the
    // notes you are now looking at — and nothing would read them again until the page remounts.
    await writeNotes(id, "notes of the change you leave");
    await writeNotes(other, "notes of the change you open");

    return withPage(
      browser,
      async (page) => {
        // Held back long enough that the switch happens while this read is in flight, which is the
        // race: a slow read, not a wrong one.
        await page.route(
          (url) => url.pathname === `/api/ext/notes/changes/${id}/notes`,
          async (route) => {
            await Bun.sleep(1500);
            await route.continue();
          },
        );
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.locator(".md-editor").waitFor();
        await page.locator(".sidebar .entry.change", { hasText: `${other}-x` }).click();
        await page.waitForFunction((want) => location.pathname === `/changes/${want}`, other);
        // A change opens on its plan now; its notes are on the dashboard beside it.
        await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
        await page.waitForURL(`**/changes/${other}/dashboard`);

        // The change you opened answered first, and stays: the late answer is for a page that is gone.
        const notes = page.locator(".md-editor");
        let shown = "";
        for (let i = 0; i < 25; i++) {
          shown = await editorText(notes);
          if (shown === "notes of the change you open") break;
          await Bun.sleep(200);
        }
        expect(shown).toBe("notes of the change you open");
        await Bun.sleep(2000); // past the held response
        expect(await editorText(notes)).toBe("notes of the change you open");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the title row is the page's first, and the one tab row sits under it",
  async () => {
    // The title row is the window's title bar in the app: full-bleed, one title bar tall, and it
    // holds what the change is — name, id, branch — with its state and actions. Neither row holds
    // any of the other's controls, and both stay put while the page scrolls under them.
    await fetch(`${url}/api/changes/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Anonymise customer names" }),
    });
    return withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        const titleRow = page.locator(".change-bar");
        await titleRow.locator(".change-name").waitFor();

        // What the change is: its name and its branch, and the name is also the OS window's title.
        // The id is not repeated here — the branch starts with it.
        expect((await titleRow.locator(".change-name").innerText()).trim()).toBe("Anonymise customer names");
        expect(await titleRow.locator(".change-id").count()).toBe(0);
        expect((await titleRow.locator(".change-branch").innerText()).trim()).toContain(id);
        await page.waitForFunction(() => document.title === "Anonymise customer names");
        expect(await page.title()).toBe("Anonymise customer names");

        // No tabs in the title row: they are the row under it.
        expect(await titleRow.locator(".tab").count()).toBe(0);
        expect(await titleRow.locator(".window-tab").count()).toBe(0);

        // Edge to edge and exactly the title bar's height: it lines up with the column's brand row.
        const stripBox = await titleRow.boundingBox();
        const columnBox = await page.locator(".content").boundingBox();
        if (!stripBox || !columnBox) throw new Error("the change's title row did not lay out");
        expect(Math.abs(stripBox.width - columnBox.width)).toBeLessThanOrEqual(1);
        expect(Math.round(stripBox.height)).toBe(TITLE_BAR_HEIGHT);

        // The tab row is the terminal windows'; the change's views are the strip down the right edge.
        const tabsRow = page.locator(".change-tabs");
        await tabsRow.locator(".window-tabs").waitFor();
        expect(await tabsRow.locator(".window-tabs").count()).toBe(1);
        expect(await tabsRow.locator(".tool-tab, .tab-separator").count()).toBe(0);
        await waitFor(
          "the change's views",
          async () =>
            (
              await page
                .locator(".tool-strip .tool-tab")
                .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("title")))
            ).join("|") === "Plan|Workflow|Dashboard|Files",
          budget(15_000),
        );

        // The state and the actions are the title row's, not the tabs': two menus, the state's
        // first.
        await titleRow.locator(".menu > button").first().waitFor();
        expect(await titleRow.locator(".menu > button").count()).toBe(2);
        expect(await tabsRow.locator(".menu").count()).toBe(0);

        // The two rows are one sticky block: the wrapper carries the stickiness, so neither row has
        // an offset of its own that would have to track the other's height.
        const chrome = page.locator(".change-chrome");
        expect(await chrome.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
        // The row is relatively positioned only to keep the title row's menus above it; the wrapper
        // is what sticks, so the row needs no offset of its own.
        expect(await tabsRow.evaluate((el) => getComputedStyle(el).position)).toBe("relative");
        expect(await tabsRow.evaluate((el) => getComputedStyle(el).top)).toBe("0px");

        // Both stay put while the cards scroll under them: they are the window's chrome, not part
        // of what you read. The page does not scroll — the dashboard in its panel does.
        const resting = await Promise.all([titleRow.boundingBox(), tabsRow.boundingBox()]);
        const scrolled = await page.evaluate(() => {
          const scroller = [
            ...document.querySelectorAll<HTMLElement>(".column, .content, .change-panel .widgets-fieldset"),
          ].find((element) => element.scrollHeight > element.clientHeight + 1);
          if (scroller === undefined) return false;
          scroller.scrollBy(0, 400);
          return scroller.scrollTop > 0;
        });
        expect(scrolled).toBe(true);
        const [stoppedTitle, stoppedTabs] = await Promise.all([
          titleRow.boundingBox(),
          tabsRow.boundingBox(),
        ]);
        expect(stoppedTitle!.y).toBe(resting[0]!.y);
        expect(Math.abs(stoppedTabs!.y - (stoppedTitle!.y + stoppedTitle!.height))).toBeLessThanOrEqual(1);

        // The navigation column: one line per change, its name, and no id of its own. The branch — the id
        // with a slug after it — is the entry's tooltip. Scoped to this change's own entry, since the
        // column holds every change in the workspace (tests/integration/e2e/pages.test.ts's second one included).
        const entry = page.locator(".sidebar .entry.change", { hasText: "Anonymise customer names" });
        await entry.locator(".subject").waitFor();
        expect(await entry.locator(".id").count()).toBe(0);
        expect((await entry.locator(".subject").innerText()).trim()).toBe("Anonymise customer names");
        expect(await entry.getAttribute("title")).toContain(id);
      },
      { width: 1000, height: 600 },
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the chrome reaches the window's top edge and leaves the page its air",
  async () => {
    // A sticky box's margin edge is clamped to the scrollport, so a negative top margin cannot lift
    // the chrome: the content's top padding is what goes instead. These are the numbers it buys —
    // the row's top edge is the window's, level with the column's brand row beside it, and the
    // space the row keeps below it belongs to the page again.
    await withPage(
      browser,
      async (page) => {
        // A change's chrome: the window's row and the change's own, sticky together.
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".widgets .widget");
        await settleLayout(page);
        const dashboard = await page.evaluate(() => {
          const chrome = document.querySelector<HTMLElement>(".change-chrome");
          const card = document.querySelector<HTMLElement>(".widgets .widget");
          const panel = document.querySelector<HTMLElement>(".change-panel");
          const header = document.querySelector<HTMLElement>(".change-panel-header");
          if (chrome === null || card === null || panel === null || header === null) return null;
          const chromeBox = chrome.getBoundingClientRect();
          return {
            chromeTop: Math.round(chromeBox.top),
            panelGap: Math.round(panel.getBoundingClientRect().top - chromeBox.bottom),
            air: Math.round(card.getBoundingClientRect().top - header.getBoundingClientRect().bottom),
          };
        });
        if (dashboard === null) throw new Error("the dashboard's chrome did not lay out");
        expect(dashboard.chromeTop).toBe(0);
        // The panel starts where the chrome ends, and the dashboard keeps its inset under the
        // panel's header — the air the terminal's frame beside it keeps too.
        expect(dashboard.panelGap).toBe(0);
        expect(dashboard.air).toBe(14);

        // The dashboard, not the page, is what scrolls (its columns, or the one list in a narrow
        // panel). Shrink the window until it must, then scroll it: the cards move by exactly the
        // scroll and the chrome does not, because the chrome is not part of what it carries.
        await page.setViewportSize({ width: 1000, height: 320 });
        await settleLayout(page);
        const column = await page.evaluate(() => {
          const chrome = document.querySelector<HTMLElement>(".change-chrome");
          const card = document.querySelector<HTMLElement>(".widgets .widget");
          // What the first card scrolls in — its column, or the dashboard as one list — so the card
          // is the thing the scroll moves.
          const scroller =
            [card?.closest<HTMLElement>(".column"), card?.closest<HTMLElement>(".widgets-fieldset")].find(
              (element) => element != null && element.scrollHeight > element.clientHeight + 1,
            ) ?? null;
          if (chrome === null || card === null || scroller === null) return null;
          const chromeTop = chrome.getBoundingClientRect().top;
          const cardTop = card.getBoundingClientRect().top;
          scroller.scrollBy(0, 150);
          return {
            scrolled: scroller.scrollTop,
            moved: Math.round(cardTop - card.getBoundingClientRect().top),
            chromeTop: Math.round(chromeTop),
            chromeTopAfter: Math.round(chrome.getBoundingClientRect().top),
          };
        });
        if (column === null) throw new Error("the dashboard did not scroll");
        expect(column.scrolled).toBeGreaterThan(0);
        expect(column.moved).toBe(Math.round(column.scrolled));
        expect(column.chromeTop).toBe(0);
        expect(column.chromeTopAfter).toBe(0);

        // Plain pages: the same header row with no change around it. The row each leads is its
        // hint, so that is the row the header's own space below is measured on.
        await page.setViewportSize({ width: 1000, height: 600 });
        const pageRow = async (route: string): Promise<{ headerTop: number; air: number } | null> => {
          await page.goto(`${url}${route}`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector(".page > .page-chrome");
          await settleLayout(page);
          return page.evaluate(() => {
            const header = document.querySelector<HTMLElement>(".page > .page-chrome");
            const first = header?.nextElementSibling;
            if (header === null || !(first instanceof HTMLElement)) return null;
            const headerBox = header.getBoundingClientRect();
            return {
              headerTop: Math.round(headerBox.top),
              air: Math.round(first.getBoundingClientRect().top - headerBox.bottom),
            };
          });
        };
        for (const route of ["/actions", "/subagents"]) {
          const row = await pageRow(route);
          if (row === null) throw new Error(`the ${route} page did not lay out`);
          expect(row.headerTop).toBe(0);
          expect(row.air).toBe(16);
        }

        // The same header on a page that scrolls under it: still at the window's top edge, with
        // nothing above it. The content is the scroller on a plain page, and it does not overflow at
        // the shared height, so the window shrinks until it must.
        await page.goto(`${url}/actions`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".actions-page > .widget");
        const overflows = (): Promise<boolean> =>
          page.evaluate(() => {
            const content = document.querySelector<HTMLElement>(".content");
            return content !== null && content.scrollHeight > content.clientHeight + 1;
          });
        for (const height of [600, 480, 360, 240]) {
          await page.setViewportSize({ width: 1000, height });
          await settleLayout(page);
          if (await overflows()) break;
        }
        if (!(await overflows())) {
          throw new Error(
            "the actions page does not scroll even at 240px: the fixture's cards are too short to exercise a scrolled header",
          );
        }
        const scrolled = await page.evaluate(() => {
          const content = document.querySelector<HTMLElement>(".content");
          const header = document.querySelector<HTMLElement>(".actions-page > .page-chrome");
          if (content === null || header === null) return null;
          content.scrollBy(0, 300);
          return {
            scrollTop: content.scrollTop,
            headerTop: Math.round(header.getBoundingClientRect().top),
          };
        });
        if (scrolled === null) throw new Error("the actions page did not scroll");
        expect(scrolled.scrollTop).toBeGreaterThan(0);
        expect(scrolled.headerTop).toBe(0);

        // A tab row that wraps to a second line makes the chrome taller and nothing else: the row
        // still starts at the window's edge, and the cards under it keep their air.
        const wrapped = "PROJ-PAGES-WRAP";
        await terminalWindows(wrapped, 4);
        await page.setViewportSize({ width: 900, height: 420 });
        await page.goto(`${url}/changes/${wrapped}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".widgets .widget");
        await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 5);
        await settleLayout(page);
        const wrapping = await page.evaluate(() => {
          const chrome = document.querySelector<HTMLElement>(".change-chrome");
          const card = document.querySelector<HTMLElement>(".widgets .widget");
          const tabs = [...document.querySelectorAll<HTMLElement>(".window-tabs .window-tab")];
          const panel = document.querySelector<HTMLElement>(".change-panel");
          const header = document.querySelector<HTMLElement>(".change-panel-header");
          if (chrome === null || card === null || panel === null || header === null) return null;
          const chromeBox = chrome.getBoundingClientRect();
          return {
            chromeTop: Math.round(chromeBox.top),
            panelGap: Math.round(panel.getBoundingClientRect().top - chromeBox.bottom),
            air: Math.round(card.getBoundingClientRect().top - header.getBoundingClientRect().bottom),
            rows: new Set(tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size,
          };
        });
        if (wrapping === null) throw new Error("the wrapped chrome did not lay out");
        expect(wrapping.rows).toBeGreaterThanOrEqual(2);
        expect(wrapping.chromeTop).toBe(0);
        expect(wrapping.panelGap).toBe(0);
        expect(wrapping.air).toBe(14);

        // The wizard's body ends where the page's padding begins. It is the flex chain's remainder,
        // not a viewport subtraction, so it cannot drift away from the window's bottom edge.
        await page.setViewportSize({ width: 1000, height: 600 });
        await page.goto(`${url}/new`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".wizard-body .md-editor");
        await settleLayout(page);
        const wizard = await page.evaluate(() => {
          const header = document.querySelector<HTMLElement>(".wizard > header");
          const body = document.querySelector<HTMLElement>(".wizard-body");
          const content = document.querySelector<HTMLElement>(".content");
          if (header === null || body === null || content === null) return null;
          const contentBox = content.getBoundingClientRect();
          const paddingBottom = Number.parseFloat(getComputedStyle(content).paddingBottom);
          return {
            headerTop: Math.round(header.getBoundingClientRect().top),
            bodyTop: Math.round(body.getBoundingClientRect().top),
            bodyBottom: Math.round(body.getBoundingClientRect().bottom),
            pageBottom: Math.round(contentBox.bottom - paddingBottom),
          };
        });
        if (wizard === null) throw new Error("the wizard did not lay out");
        expect(wizard.headerTop).toBe(0);
        expect(Math.abs(wizard.bodyBottom - wizard.pageBottom)).toBeLessThanOrEqual(1);

        // The banner above the body is what the flex chain exists for: a refused create is the state
        // it appears in, and the body gives up exactly the banner's outer height, so the page still
        // ends where its padding begins. The id the fixture already holds is the refusal, so the
        // case needs no network.
        await page.getByLabel("Change id").fill(id);
        await page.getByRole("button", { name: "Create idea" }).click();
        await page.waitForSelector(".wizard > .error-banner");
        await settleLayout(page);
        const refused = await page.evaluate(() => {
          const banner = document.querySelector<HTMLElement>(".wizard > .error-banner");
          const body = document.querySelector<HTMLElement>(".wizard-body");
          const content = document.querySelector<HTMLElement>(".content");
          if (banner === null || body === null || content === null) return null;
          const bannerBox = banner.getBoundingClientRect();
          const bannerStyle = getComputedStyle(banner);
          const contentBox = content.getBoundingClientRect();
          const paddingBottom = Number.parseFloat(getComputedStyle(content).paddingBottom);
          return {
            message: banner.textContent ?? "",
            bannerHeight:
              bannerBox.height +
              Number.parseFloat(bannerStyle.marginTop) +
              Number.parseFloat(bannerStyle.marginBottom),
            bodyTop: Math.round(body.getBoundingClientRect().top),
            bodyBottom: Math.round(body.getBoundingClientRect().bottom),
            pageBottom: Math.round(contentBox.bottom - paddingBottom),
          };
        });
        if (refused === null) throw new Error("the refused wizard did not lay out");
        expect(refused.message).toContain(id);
        expect(Math.abs(refused.bodyTop - (wizard.bodyTop + refused.bannerHeight))).toBeLessThanOrEqual(1);
        expect(Math.abs(refused.bodyBottom - refused.pageBottom)).toBeLessThanOrEqual(1);

        // A window too short for the body's minimum scrolls the page: the header keeps its one row
        // at the window's edge rather than giving any of it up to the body.
        await page.setViewportSize({ width: 1000, height: 300 });
        await settleLayout(page);
        const shortWizard = await page.evaluate(() => {
          const content = document.querySelector<HTMLElement>(".content");
          const header = document.querySelector<HTMLElement>(".wizard > header");
          if (content === null || header === null) return null;
          content.scrollBy(0, 200);
          const box = header.getBoundingClientRect();
          return {
            scrollTop: content.scrollTop,
            headerTop: Math.round(box.top),
            headerHeight: Math.round(box.height),
          };
        });
        if (shortWizard === null) throw new Error("the short wizard did not lay out");
        expect(shortWizard.scrollTop).toBeGreaterThan(0);
        expect(shortWizard.headerTop).toBe(0);
        expect(shortWizard.headerHeight).toBe(TITLE_BAR_HEIGHT);

        // An extension page: the shell wraps it in a fieldset, between it and the content, and its
        // header is the same row at the window's edge with the same space below it.
        await page.setViewportSize({ width: 1000, height: 600 });
        await page.goto(`${url}/azure-devops`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".widgets-fieldset .page > .page-chrome");
        await settleLayout(page);
        const extension = await page.evaluate(() => {
          const header = document.querySelector<HTMLElement>(".widgets-fieldset .page > .page-chrome");
          const first = header?.nextElementSibling;
          if (header === null || !(first instanceof HTMLElement)) return null;
          const headerBox = header.getBoundingClientRect();
          return {
            headerTop: Math.round(headerBox.top),
            air: Math.round(first.getBoundingClientRect().top - headerBox.bottom),
          };
        });
        if (extension === null) throw new Error("the extension page did not lay out");
        expect(extension.headerTop).toBe(0);
        expect(extension.air).toBe(16);

        // Settings, whose content is a flex column with scrollers of its own: the header is still
        // the row at the window's edge, and the intro it leads still starts under it.
        const settings = await pageRow("/settings");
        if (settings === null) throw new Error("the settings page did not lay out");
        expect(settings.headerTop).toBe(0);
        expect(settings.air).toBe(16);
      },
      { width: 1000, height: 600 },
    );
  },
  45_000,
);

/** A change with `count` terminal windows, created idempotently, so a test body can run again
 * without making a duplicate window. `name` gives every window a long title, which is what makes
 * the strip wrap at the shared viewport. */
const terminalWindows = async (change: string, count: number, name?: string): Promise<void> => {
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    // A working change, not an idea: the overview's draft list is counted elsewhere in this file.
    body: JSON.stringify({ id: change, checkouts: checkoutsOf([repoDir]) }),
  });
  if (!created.ok) {
    const existing = await fetch(`${url}/api/changes/${change}`);
    expect(existing.ok).toBe(true);
  }
  const listed = await fetch(`${url}/api/changes/${change}/terminal/windows`);
  expect(listed.ok).toBe(true);
  let windows = (await listed.json()) as { id: string }[];
  for (let index = windows.length; index < count; index++) {
    const opened = await fetch(`${url}/api/changes/${change}/terminal/windows`, {
      method: "POST",
      body: JSON.stringify({ action: "new" }),
    });
    expect(opened.ok).toBe(true);
    windows = (await opened.json()) as { id: string }[];
  }
  if (name === undefined) return;
  for (const [index, window] of windows.entries()) {
    const renamed = await fetch(`${url}/api/changes/${change}/terminal/windows`, {
      method: "POST",
      body: JSON.stringify({ action: "rename", window: window.id, title: `${name} ${index + 1}` }),
    });
    expect(renamed.ok).toBe(true);
  }
};

test.skipIf(!usable)(
  "the tab row wraps to two rows and the chrome stays one sticky block",
  async () => {
    // A change whose tab row cannot fit one line at this width: the change's three views, the
    // separator, four windows' tabs and "+". The windows are made through the registry's own
    // route, the way the tab's "+" does, so no page has to be attached for them to exist.
    const wrap = "PROJ-PAGES-WRAP";
    await terminalWindows(wrap, 4);

    return withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${wrap}/dashboard`, { waitUntil: "domcontentloaded" });
        const titleRow = page.locator(".change-bar");
        const tabsRow = page.locator(".change-tabs");
        const tabs = page.locator(".window-tabs .window-tab");
        // Four windows and "+": five window tabs, once the app's window list has loaded.
        await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 5);

        // The title row is one title bar; the row under it is the one the tabs wrap in.
        const title = await titleRow.boundingBox();
        if (!title) throw new Error("the title row did not lay out");
        expect(Math.round(title.height)).toBe(TITLE_BAR_HEIGHT);
        const tops = await tabs.evaluateAll((els) =>
          els.map((el) => Math.round(el.getBoundingClientRect().top)),
        );
        // More windows than fit: the tabs wrap, and the row is taller than the title bar.
        // How many rows the tabs *want* depends on their names; the contract is that they wrap
        // and that the row grows with them.
        expect(new Set(tops).size).toBeGreaterThanOrEqual(2);
        const row = await tabsRow.boundingBox();
        if (!row) throw new Error("the tab row did not lay out");
        expect(row.height).toBeGreaterThan(TITLE_BAR_HEIGHT);

        // One bar: the views and the windows are items of the same row, so the second line begins
        // at the row's own left edge rather than staying indented under the views. Nothing inside
        // the row scrolls — the row itself is what grows.
        const lines = await tabsRow.evaluate((el) => {
          const rowLeft = el.getBoundingClientRect().left;
          const padding = Number.parseFloat(getComputedStyle(el).paddingLeft);
          const items = [...el.querySelectorAll<HTMLElement>(".window-tab")].map((tab) =>
            tab.getBoundingClientRect(),
          );
          const secondLine = items.filter((box) => Math.round(box.top) > Math.round(items[0]!.top));
          return {
            left: Math.round(Math.min(...secondLine.map((box) => box.left)) - rowLeft),
            padding: Math.round(padding),
            scrollers: [...el.querySelectorAll<HTMLElement>(".window-tabs")].filter(
              (box) => getComputedStyle(box).overflowY === "auto" || box.scrollHeight > box.clientHeight,
            ).length,
          };
        });
        expect(lines.left).toBeLessThanOrEqual(lines.padding + 1);
        expect(lines.scrollers).toBe(0);

        // At a narrow width the tabs keep wrapping inside the row instead of hiding past its edge.
        await page.setViewportSize({ width: 360, height: 420 });
        const wide = await tabsRow.evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }));
        expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth + 1);
        await page.setViewportSize({ width: 900, height: 420 });

        // The regression the shared sticky wrapper exists to prevent: with two rows, a hard-coded
        // second offset would leave the tab row at one title bar instead of under the taller row.
        const scrolled = await page.evaluate(() => {
          const scroller = [
            ...document.querySelectorAll<HTMLElement>(".column, .content, .change-panel .widgets-fieldset"),
          ].find((element) => element.scrollHeight > element.clientHeight + 1);
          if (scroller === undefined) return false;
          scroller.scrollBy(0, 400);
          return scroller.scrollTop > 0;
        });
        expect(scrolled).toBe(true);
        const stoppedTitle = await titleRow.boundingBox();
        const stoppedTabs = await tabsRow.boundingBox();
        if (!stoppedTitle || !stoppedTabs) throw new Error("the chrome did not lay out");
        expect(stoppedTitle.y).toBe(title.y);
        expect(Math.abs(stoppedTabs.y - (stoppedTitle.y + stoppedTitle.height))).toBeLessThanOrEqual(1);

        // The change's Actions menu is the title row's: it opens below its button, over the tab row,
        // and the choice is clickable there.
        const actions = page.locator(".change-bar .menu > button.actions");
        await actions.click();
        const items = page.locator(".change-bar .menu-items");
        await items.waitFor();
        const [button, dropdown] = await Promise.all([actions.boundingBox(), items.boundingBox()]);
        if (!button || !dropdown) throw new Error("the actions menu did not lay out");
        expect(Math.abs(dropdown.y - (button.y + button.height)) - 4).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
        await items.waitFor({ state: "hidden" });
      },
      { width: 900, height: 420 },
    );
  },
  60_000,
);

/** Where the column's line starts, in pixels from the top of the window: its custom property, resolved
 * by laying out a probe as tall as it. */
const columnEdgeTop = (page: Page): Promise<number> =>
  page.locator(".sidebar").evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.cssText = "position: absolute; width: 0; height: var(--column-edge-top)";
    el.append(probe);
    const height = Math.round(probe.getBoundingClientRect().height);
    probe.remove();
    return height;
  });

test.skipIf(!usable)(
  "away from a change, the column's line starts under the title row",
  async () => {
    // Only a change's bar has the tab row under its title row; every other page's bar is the title
    // row alone, and the line meets that row's own line.
    await withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".sidebar");
        expect(await page.locator(".change-chrome").count()).toBe(0);
        expect(await columnEdgeTop(page)).toBe(TITLE_BAR_HEIGHT);
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the dashboard fills the window even when the tab row wraps",
  async () => {
    // The case viewport arithmetic got wrong: the windows' tabs wrap to a second row, so the cards'
    // room is less than a one-row constant assumes. The fill is the flex chain's, so the chrome
    // costs the cards exactly its own height and the page stays inside the window.
    const fill = "PROJ-PAGES-FILL";
    await terminalWindows(fill, 6, "A long window title number");
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${fill}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".widget");
        await page.waitForFunction(() => document.querySelectorAll(".window-tab").length >= 7);

        // Wrapped: this is the case a one-row constant would have got wrong.
        const tops = await page
          .locator(".window-tab")
          .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
        expect(new Set(tops).size).toBeGreaterThanOrEqual(2);

        // The window is the height authority at any chrome height, not only the height this
        // machine's font metrics happen to produce: grow the rows beyond the wrapped case before
        // measuring, so the assertion holds where the CI's fonts wrap further than a Mac's.
        await page.addStyleTag({
          content: ".change-tabs .window-tab { padding-block: 40px; }",
        });
        await settleLayout(page);

        // Nothing is pushed past the window: no phantom scrollbar from the chrome.
        const [scrollHeight, innerHeight] = await page.evaluate(() => [
          document.documentElement.scrollHeight,
          window.innerHeight,
        ]);
        expect(scrollHeight).toBeLessThanOrEqual(innerHeight);

        // And in a panel wide enough for two columns, the columns reach the panel's bottom edge
        // (inside the dashboard's own padding): the last card took what was left.
        await page.locator(".change-body").evaluate((body) => {
          (body as HTMLElement).style.setProperty("--panel-width", "720px");
        });
        await settleLayout(page);
        const [widgets, panel] = await Promise.all([
          page.locator(".widgets").boundingBox(),
          page.locator(".change-panel").boundingBox(),
        ]);
        if (!widgets || !panel) throw new Error("the dashboard did not lay out");
        expect(Math.abs(widgets.y + widgets.height - (panel.y + panel.height - 14))).toBeLessThanOrEqual(2);
      },
      { width: 1280, height: 1000 },
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "a narrow window hides the navigation behind a drawer",
  async () => {
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".widget");

        // The column is out of the flow: the content owns the window, rather than sitting under it.
        const [content, sidebar, viewport] = await Promise.all([
          page.locator(".content").boundingBox(),
          // Its own rect, not Playwright's boundingBox: a hidden element has no visible box, and the
          // closed drawer is deliberately hidden.
          page.locator(".sidebar").evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          }),
          page.evaluate(() => document.documentElement.clientWidth),
        ]);
        if (!content || !sidebar) throw new Error("the narrow layout did not lay out");
        expect(Math.abs(content.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(content.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(content.width - viewport)).toBeLessThanOrEqual(1);
        // Off-screen, and out of the tab order and the accessibility tree with it.
        expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(1);
        expect(await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).visibility)).toBe(
          "hidden",
        );

        // The toggle opens the drawer, and the backdrop comes with it. The toggle stays clickable above
        // both, and says which state it is in.
        const toggle = page.locator(".drawer-toggle");
        expect(await toggle.isVisible()).toBe(true);
        expect(await toggle.getAttribute("aria-expanded")).toBe("false");
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor();
        expect(await toggle.getAttribute("aria-expanded")).toBe("true");
        const drawer = await page.locator(".sidebar").boundingBox();
        if (!drawer) throw new Error("the drawer did not lay out");
        expect(Math.abs(drawer.x)).toBeLessThanOrEqual(1);
        expect(await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).visibility)).toBe(
          "visible",
        );
        // An open drawer owns the scroll.
        expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");

        // The toggle closes it too: a second click puts it away.
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
        expect(await toggle.getAttribute("aria-expanded")).toBe("false");

        // Open it again for the Escape check.
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor();

        // Escape closes it: the backdrop goes, the toggle says so, and the scroll comes back.
        await page.keyboard.press("Escape");
        await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
        expect(await toggle.getAttribute("aria-expanded")).toBe("false");
        expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");

        // A backdrop click closes it too.
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor();
        await page.locator(".drawer-backdrop").click({ position: { x: 550, y: 700 } });
        await page.locator(".drawer-backdrop").waitFor({ state: "detached" });

        // Clicking a change in the drawer goes there and closes the drawer behind it.
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor();
        await page.locator(".sidebar .entry.change", { hasText: other }).click();
        await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toContain(other);

        // A resize above the breakpoint closes an open drawer, puts the column back in the flow, and
        // takes the toggle away.
        await toggle.click();
        await page.locator(".drawer-backdrop").waitFor();
        await page.setViewportSize({ width: 1000, height: 800 });
        await page.locator(".drawer-backdrop").waitFor({ state: "detached" });
        await page.locator(".drawer-toggle").waitFor({ state: "hidden" });
        expect(await toggle.isVisible()).toBe(false);
        const [wideSidebar, wideContent] = await Promise.all([
          page.locator(".sidebar").boundingBox(),
          page.locator(".content").boundingBox(),
        ]);
        if (!wideSidebar || !wideContent) throw new Error("the wide layout did not lay out");
        expect(wideContent.x).toBeGreaterThanOrEqual(wideSidebar.x + wideSidebar.width - 1);

        // On the terminal page the toggle sits clear of the window's first tab.
        await page.setViewportSize({ width: 600, height: 800 });
        await page.goto(`${url}/changes/${id}/terminals`, { waitUntil: "domcontentloaded" });
        const firstTab = page.locator(".change-tabs .window-tab").first();
        await firstTab.waitFor();
        const [toggleBox, tabBox] = await Promise.all([
          page.locator(".drawer-toggle").boundingBox(),
          firstTab.boundingBox(),
        ]);
        if (!toggleBox || !tabBox) throw new Error("the terminal chrome did not lay out");
        expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(tabBox.x + 1);
      },
      { width: 600, height: 800 },
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "in the app window the row is also the window's chrome",
  async () => {
    // The host bridge is what says the page is inside the app window (packages/ui-corvi/src/domain/host.ts), and only
    // then is the first row chrome as well: what you drag the window by, and clear of the traffic
    // lights the main process placed in it (docs/manual/interface.md). Injected rather than
    // driven through Electron, because the page's half of the contract is what is being checked — the
    // lights' pixels are the main process's, and only a real window has those.
    await withPage(
      browser,
      async (page) => {
        // The bridge's whole contract, or the page is right to complain: a host missing a method makes a
        // React tree that throws on mount, which shows up as a test that waits for a selector forever.
        const complaints: string[] = [];
        page.on("pageerror", (e) => complaints.push(e.message));
        await page.addInitScript(() => {
          (window as unknown as { corviHost?: unknown }).corviHost = {
            platform: "darwin",
            notify: () => {},
            onOpenWindow: () => {},
            setContextMenu: () => {},
            restart: () => {},
          };
        });
        await page.goto(`${url}/changes/${id}`, { waitUntil: "domcontentloaded" });
        const title = page.locator(".change-bar");
        await title.locator(".change-name").waitFor();
        const region = (sel: string): Promise<string> =>
          page
            .locator(sel)
            .first()
            .evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-app-region"))
            .then((value) => value.trim());

        // The title row is what you drag the window by; everything you can click in it stays a
        // control. The tab row under it is not part of the drag region at all.
        expect(await region(".change-bar")).toBe("drag");
        expect(await region(".change-bar .menu > button")).toBe("no-drag");
        expect(await region(".change-tabs")).not.toBe("drag");
        // The name is the row's, not a button: renaming is the Actions menu's entry.
        expect(await title.locator(".change-name").count()).toBe(1);
        expect(await title.locator(".change-id").count()).toBe(0);
        expect(await title.locator(".change-branch").count()).toBe(1);

        // The brand row: the raven and the name, and no control of its own — the row the window
        // drags by. All of it clears the lights.
        const brand = page.locator(".sidebar > .band");
        const logo = await brand.locator(".brand-logo").boundingBox();
        const [sidebar, band] = await Promise.all([
          page.locator(".sidebar").boundingBox(),
          brand.boundingBox(),
        ]);
        if (!logo || !sidebar || !band) throw new Error("the sidebar did not lay out");
        expect((await brand.locator(".brand-name").innerText()).trim()).toBe("Corvi");
        expect(logo.x).toBeGreaterThanOrEqual(TRAFFIC_LIGHTS.inset);
        expect(await brand.locator("button").count()).toBe(0);
        expect(sidebar.width).toBeGreaterThanOrEqual(TRAFFIC_LIGHTS.inset + 160);
        expect(await region(".sidebar > .band")).toBe("drag");

        // The switcher is a compact pill at the right of the Workspace heading's row, below the
        // changes: one line, so the column reads top to bottom.
        const switcher = page.locator(".sidebar .workspace-row button.workspace");
        const switcherBox = await switcher.boundingBox();
        const workspaceRow = await page.locator(".sidebar .workspace-row").boundingBox();
        if (!switcherBox || !workspaceRow) throw new Error("the workspace row did not lay out");
        expect(switcherBox.width).toBeLessThan(sidebar.width / 2);
        expect(switcherBox.x).toBeGreaterThan(workspaceRow.x + workspaceRow.width / 2);
        expect(switcherBox.x + switcherBox.width).toBeLessThanOrEqual(
          workspaceRow.x + workspaceRow.width + 1,
        );

        // The column's line runs the edge under the change's bar: the bar — the title row and the
        // tab row — runs across the window, so the line leaves it alone and starts where the bar's
        // own line is. It is a layer of the page's background, where the bar's rounded corner meets
        // it, and the column draws no second one beside it.
        const column = page.locator(".sidebar");
        expect(await column.evaluate((el) => getComputedStyle(el).borderRightWidth)).toBe("0px");
        expect(await column.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe("none");
        expect(
          await page.locator(".app-body > .content").evaluate((el) => getComputedStyle(el).backgroundImage),
        ).toContain("linear-gradient");
        const chromeBottom = await page
          .locator(".change-chrome")
          .evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
        expect(await columnEdgeTop(page)).toBe(chromeBottom);

        // The switcher's list opens below its row and inside the window rather than past its edge.
        await switcher.click();
        const menu = await page.locator(".workspace-row .menu-items").boundingBox();
        if (!menu) throw new Error("the workspace menu did not open");
        const viewport = await page.evaluate(() => window.innerWidth);
        expect(menu.x).toBeGreaterThanOrEqual(0);
        expect(menu.x + menu.width).toBeLessThanOrEqual(viewport);
        expect(menu.y).toBeGreaterThan(switcherBox.y);
        expect(complaints).toEqual([]);
      },
      VIEWPORT,
    );
  },
  45_000,
);
test.skipIf(!usable)(
  "the name is renamed from the actions menu",
  async () => {
    // Renaming is an action in the change's own row (docs/manual/interface.md): the menu's
    // Rename change opens a field beside the state and the actions, and what it is given is what the
    // column's entry and the window's title say afterwards.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}`, { waitUntil: "domcontentloaded" });
        await page.locator(".change-bar .change-name").waitFor();

        await page.locator(".change-bar button", { hasText: "Actions" }).click();
        await page.getByRole("button", { name: "Rename change" }).click();
        const input = page.locator(".change-bar input.subject");
        await input.waitFor();
        await input.fill("A name of my own");
        await input.press("Enter");

        await page.locator(".sidebar .entry.change .subject", { hasText: "A name of my own" }).waitFor();
        expect(await page.title()).toBe("A name of my own");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "New starts an idea from the column or the overview",
  async () => {
    // One control in two places: the overview's header has it, and so does the column beside the
    // Ideas heading — the entries it adds to. Both say the same word and open the same wizard.
    await withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-card");

        expect((await page.locator(".page > .page-chrome .create").innerText()).trim()).toBe("New");
        // The column's is the glyph, with the word as its label (docs/manual/interface.md).
        expect(await page.locator(".sidebar .ideas-row .create").getAttribute("aria-label")).toBe("new idea");

        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard");
        expect(new URL(page.url()).pathname).toBe("/new");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a new idea opens on its plan, with the title the first thing to type",
  async () => {
    // Starting an idea should cost no click: the wizard opens with the keyboard in the plan, on
    // the heading that names the change (packages/ui-corvi/src/wizard/Wizard.tsx). The shipped template is
    // a lone `# ` — a heading with no title — so what is typed next is the title.
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/new`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".wizard-body");
        const editor = page.locator(".wizard-plan .md-editor");
        await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
        expect(await editorText(editor)).toBe("# ");

        await page.keyboard.type("Typed without a click");
        await page.waitForFunction(
          () =>
            document.querySelector(".sidebar .entry.change.state-ideation .subject")?.textContent ===
            "Typed without a click",
        );
        expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
          "Typed without a click",
        );
        expect(await editorText(editor)).toBe("# Typed without a click");

        // Back into the same draft: the keyboard is in the plan again, and the title you wrote is
        // left as it is — not selected, so the next keystroke adds to it rather than replacing it.
        await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
        await page.waitForSelector(".change-card");
        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard-body");
        await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
        expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
        await page.keyboard.type("!");
        expect(await editorText(editor)).toBe("# Typed without a click!");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a half-filled idea is still there after leaving the wizard",
  async () => {
    // The promise this change is about: leaving /new loses nothing. The form lives in the App
    // (packages/ui-corvi/src/wizard/draft.ts), and the column's row under Ideas is the way back to it.
    await withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-card");

        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard");
        // The draft row is where "here" is while the wizard is open, not the overview entry.
        expect(await page.locator(".sidebar .entry.change.state-ideation.current").count()).toBe(1);
        expect(await page.locator(".sidebar > button.entry.current").count()).toBe(0);

        await fillEditor(
          page.locator(".wizard-plan .md-editor"),
          "# A half-written idea\n\nThe first paragraph of the plan.",
        );

        // The row says what the draft is called while it is being typed: its plan's heading.
        const row = page.locator(".sidebar .entry.change.state-ideation");
        await page.waitForFunction(
          () =>
            document.querySelector(".sidebar .entry.change.state-ideation .subject")?.textContent ===
            "A half-written idea",
        );

        // Leave for the overview: the draft is no longer the page, and the row is where it waits.
        await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
        await page.waitForSelector(".change-card");
        expect(await row.count()).toBe(1);
        expect(await page.locator(".sidebar .entry.change.state-ideation.current").count()).toBe(0);

        // Back through the row: the plan and the fields are where they were left. (The fields are
        // found in the details form: the steps' dialogs carry fields of their own with familiar
        // names.)
        await row.click();
        await page.waitForSelector(".wizard-body");
        expect(new URL(page.url()).pathname).toBe("/new");
        expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
          "A half-written idea",
        );
        expect(await editorText(page.locator(".wizard-plan .md-editor"))).toBe(
          "# A half-written idea\n\nThe first paragraph of the plan.",
        );

        // The other way in — the New button — opens the same draft, not a second, empty one.
        await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
        await page.waitForSelector(".change-card");
        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard-body");
        expect(await page.locator(".wizard-sections .form").getByLabel("Title").inputValue()).toBe(
          "A half-written idea",
        );
        expect(await row.count()).toBe(1);

        // Discarding is the one thing that throws it away.
        await page.getByRole("button", { name: "Discard" }).click();
        await page.waitForSelector(".change-card");
        expect(await row.count()).toBe(0);
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "typing in the wizard before the template arrives keeps the caret where you are",
  async () => {
    await withPage(
      browser,
      async (page) => {
        let releaseWizard: (() => void) | undefined;
        let wizardHit: (() => void) | undefined;
        const wizardRequested = new Promise<void>((resolve) => {
          wizardHit = resolve;
        });
        const wizardHold = new Promise<void>((resolve) => {
          releaseWizard = resolve;
        });
        await page.route("**/api/wizard**", async (route) => {
          wizardHit?.();
          await wizardHold;
          await route.continue();
        });

        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-card");
        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard");
        await wizardRequested;

        const editor = page.locator(".wizard-plan .md-editor");
        await editor.locator(".cm-content").click();
        await page.keyboard.type("# My early heading\n\nFirst ");

        // Release `/api/wizard` mid-sentence and wait for its response to land before finishing.
        const wizardAnswered = page.waitForResponse((res) => res.url().includes("/api/wizard"));
        releaseWizard?.();
        await wizardAnswered;
        await page.keyboard.type("paragraph stays on line three.");

        expect(await editorText(editor)).toBe("# My early heading\n\nFirst paragraph stays on line three.");
        await page.getByRole("button", { name: "Discard" }).click();
        await page.waitForSelector(".change-card");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the repository browser asks where the checkout lives and which branch it uses",
  async () => {
    await withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-card");

        await page.locator(".sidebar .ideas-row .create").click();
        await page.waitForSelector(".wizard");
        // Straight to the repositories: the wizard is one screen, and the section's Edit… opens
        // the browser dialog — this is about the browser, not the idea's fields.
        await page.locator(".wizard-sections .repos-field").getByRole("button", { name: "Edit…" }).click();
        await page.waitForSelector("dialog .browser");

        // The fixture repository is in the configured start directory, one Add away.
        await page
          .locator(".listing .entries li", { hasText: "example-api" })
          .getByRole("button", { name: "Add", exact: true })
          .click();
        const row = page.locator(".selected-pane li.selection");
        await row.waitFor();

        // Every field is named, with its explanation an icon away: the two questions and the two
        // branch questions say which is which instead of reading as anonymous boxes.
        expect(
          (await row.locator(".field .caption").allInnerTexts()).map((s) => s.replace("ⓘ", "").trim()),
        ).toEqual(["Checkout", "Branch", "Starts from", "Merges into"]);
        expect(await row.locator(".field .info[title]").count()).toBe(4);

        // The two questions, as the selects say them — and where the row starts: a worktree on the
        // change's own branch.
        const location = row.locator("select").nth(0);
        const branchKind = row.locator("select").nth(1);
        expect(await location.inputValue()).toBe("new");
        expect((await location.locator("option").allInnerTexts()).map((s) => s.trim())).toEqual([
          "New worktree",
          "In place",
        ]);
        expect(await branchKind.inputValue()).toBe("change");
        expect((await branchKind.locator("option").allInnerTexts()).map((s) => s.trim())).toEqual([
          "New branch",
          "Current branch",
          "Existing branch",
        ]);

        // A new worktree cannot adopt the branch a source checkout has checked out: the option says
        // why instead of being offered. The disabled attribute is what the browser enforces.
        const current = branchKind.locator("option", { hasText: "Current branch" });
        expect(await current.getAttribute("disabled")).not.toBeNull();
        expect(await current.getAttribute("title")).toBe(
          "a new worktree cannot use the branch a source checkout has checked out",
        );

        // A created branch starts somewhere and merges somewhere; an existing branch is named
        // instead of started.
        expect(await row.locator("select.base").count()).toBe(1);
        expect(await row.locator("select.name").count()).toBe(0);
        expect(await row.locator("select.target").count()).toBe(1);
        await branchKind.selectOption("existing");
        expect(await row.locator("select.name").count()).toBe(1);
        expect(await row.locator("select.base").count()).toBe(0);
        expect(await row.locator("select.target").count()).toBe(1);
        expect(
          (await row.locator(".field .caption").allInnerTexts()).map((s) => s.replace("ⓘ", "").trim()),
        ).toEqual(["Checkout", "Branch", "Branch name", "Merges into"]);

        // In place, the current branch becomes the offer — and taking it drops both branch pickers:
        // what a pull request merges into is the one branch question left.
        await location.selectOption("original");
        expect(await current.getAttribute("disabled")).toBeNull();
        await branchKind.selectOption("current");
        expect(await row.locator("select.name").count()).toBe(0);
        expect(await row.locator("select.base").count()).toBe(0);
        expect(await row.locator("select.target").count()).toBe(1);

        // Going back to a worktree cannot keep it: the row falls back to the change's own branch.
        await location.selectOption("new");
        expect(await branchKind.inputValue()).toBe("change");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the state selector speaks the record's vocabulary",
  async () => {
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}`, { waitUntil: "domcontentloaded" });
        const stateMenu = page.locator(".change-bar .menu > button").first();
        await stateMenu.click();
        const options = (await page.locator(".change-bar .menu-items button").allInnerTexts()).map((s) =>
          s.trim(),
        );
        // The words are the record's: the rename of record format v2 reaches the page.
        expect(options).toContain("Implementation");
        expect(options).toContain("Verification");
        expect(options).not.toContain("In Progress");
        expect(options).not.toContain("Awaiting Review");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the views run down the right edge, and have the page while the change has nothing open",
  async () => {
    // The change's views are a strip down the page's right edge (the windows have the row under
    // the title). This change has no window and no browser tab, so there is nothing for a view to
    // sit beside: whichever is open has the page, and it cannot be hidden. How a view sits beside a
    // terminal is the UI's own page test (packages/ui-corvi/test/page.test.ts).
    await withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}`, { waitUntil: "domcontentloaded" });
        await page.locator(".tool-strip .tool-tab").first().waitFor();
        // The extension's view is part of the strip the server tells the page about; the first
        // button can paint before that answer arrives. Wait for the strip, not just its first item.
        await waitFor(
          "the change's views",
          async () =>
            (
              await page
                .locator(".tool-strip .tool-tab")
                .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("title")))
            ).join("|") === "Plan|Workflow|Dashboard|Files",
          budget(15_000),
        );
        expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Plan");
        await page.locator(".change-body.panel-full .change-panel").waitFor({ timeout: budget(15_000) });
        expect(await page.getByRole("button", { name: "Hide Plan" }).count()).toBe(0);

        const review = page.locator('.tool-strip .tool-tab[title="Files"]');
        await review.click();
        await page.waitForURL(`**/changes/${id}/review`);
        expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Files");
        expect(await page.locator(".change-main").getAttribute("hidden")).not.toBeNull();
        // The terminal is hidden, so no window tab is current: there is one answer to "where am I".
        expect(await page.locator(".change-tabs .window-tab.current").count()).toBe(0);

        // The open view's button again leaves it open.
        await review.click();
        expect(new URL(page.url()).pathname).toBe(`/changes/${id}/review`);
        expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Files");
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "a change opens on its plan, and comes back on the view you left",
  async () => {
    // The memory is the page's own: remembered while it lives, and a fresh page — or a restart of
    // the app — opens the plan again (packages/ui-corvi/src/app-root/remember.ts). `other`, whose name no
    // earlier test has rewritten, is the one the card can be found by.
    await withPage(browser, async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".change-card");
      await page.locator(".change-card", { hasText: `${other}-x` }).click();
      await page.waitForURL(`**/changes/${other}`);
      expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Plan");

      await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
      await page.waitForURL(`**/changes/${other}/dashboard`);

      // Leave for home and come back: the view you left, not the plan again.
      await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
      await page.waitForSelector(".change-card");
      await page.locator(".change-card", { hasText: `${other}-x` }).click();
      await page.waitForURL(`**/changes/${other}/dashboard`);
      expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Dashboard");

      // No view is remembered too: coming back lands on the terminal alone, not on the last view.
      await page.goto(`${url}/changes/${other}/terminals`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".change-tabs");
      await page.locator(".sidebar > button.entry", { hasText: "Changes" }).click();
      await page.waitForSelector(".change-card");
      await page.locator(".change-card", { hasText: `${other}-x` }).click();
      await page.waitForURL(`**/changes/${other}/terminals`);
    });
  },
  45_000,
);

test.skipIf(!usable)(
  "the plan is where you left it: its scroll comes back",
  async () => {
    // In memory only: a fresh page — or a restart of the app — opens the document at the top
    // again (packages/ui-corvi/src/app-root/remember.ts).
    const long = Array.from({ length: 120 }, (_, i) => `paragraph ${i + 1}`).join("\n\n");
    const wrote = await fetch(`${url}/api/changes/${other}/plan`, {
      method: "PUT",
      body: JSON.stringify({ text: long }),
    });
    expect(wrote.ok).toBe(true);

    await withPage(browser, async (page) => {
      // Every move of the plan's scroller, in order — what a failure below reports, so it says
      // what moved the scroll rather than only where it ended.
      await page.addInitScript(() => {
        const trace: string[] = [];
        Object.assign(window, { planScrollTrace: trace });
        const start = performance.now();
        document.addEventListener(
          "scroll",
          (event) => {
            const el = event.target;
            if (el instanceof HTMLElement && el.matches(".plan-page .cm-scroller")) {
              const at = Math.round(performance.now() - start);
              trace.push(`${at}ms top=${el.scrollTop} height=${el.scrollHeight} view=${el.clientHeight}`);
            }
          },
          true,
        );
      });
      const failWithTrace = async (holds: boolean, what: string): Promise<void> => {
        if (holds) return;
        const trace = await page.evaluate(() =>
          (window as unknown as { planScrollTrace: string[] }).planScrollTrace.join("\n"),
        );
        throw new Error(`${what}\nthe plan's scroll, event by event:\n${trace}`);
      };

      // The document itself, in the editor. Not "the placeholder is gone": that holds before the
      // plan page is there at all, and a scroll then lands in the empty editor still loading.
      const loaded = (): Promise<void> =>
        page.locator(".plan-page .cm-line", { hasText: "paragraph 1" }).first().waitFor();
      await page.goto(`${url}/changes/${other}`, { waitUntil: "domcontentloaded" });
      await loaded();

      // Scroll the document well down…
      const scroller = page.locator(".plan-page .cm-scroller");
      const scrolled = await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight / 2;
        return el.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
      // …and let it come to rest: the freshly filled editor measures its lines and the scroll
      // settles with them, a line or so at a time — but it stays where the reader put it, give
      // or take those lines. What is remembered is where that leaves the reader.
      const rested = async (): Promise<number> => {
        let top = await scroller.evaluate((el) => el.scrollTop);
        for (let i = 0; i < 30; i++) {
          await Bun.sleep(150);
          const now = await scroller.evaluate((el) => el.scrollTop);
          if (Math.abs(now - top) < 2) return now;
          top = now;
        }
        return top;
      };
      const left = await rested();
      await failWithTrace(
        Math.abs(left - scrolled) < 70,
        `scrolled to ${scrolled}, the plan came to rest at ${left}: the scroll did not stay put`,
      );

      // Leave for the dashboard and come back: the same place in the document, to the pixel. It
      // comes back as the rebuilt editor measures the remembered line, a frame or a few after it
      // is on the page, so wait for the place itself.
      const comeBack = async (): Promise<void> => {
        await page.waitForURL(`**/changes/${other}/dashboard`);
        await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
        await page.waitForURL(`**/changes/${other}`);
        await loaded();
      };
      const cameBackTo = (place: number): Promise<number> =>
        poll(
          () => scroller.evaluate((el) => el.scrollTop),
          (top) => Math.abs(top - place) < 2,
          budget(5_000),
        );
      await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
      await comeBack();
      const restored = await cameBackTo(left);
      await failWithTrace(
        Math.abs(restored - left) < 2,
        `left the plan at ${left}, came back to ${restored}`,
      );

      // Leaving the moment the reader has scrolled — before the scroll is announced — keeps that
      // place too: it is read as the editor goes. Within the lines already measured, so the place
      // is where the reader sees it.
      const moved = await scroller.evaluate((el) => {
        el.scrollTop -= 200;
        const top = el.scrollTop;
        document.querySelector<HTMLElement>('.tool-strip .tool-tab[title="Dashboard"]')?.click();
        return top;
      });
      await comeBack();
      const again = await cameBackTo(moved);
      await failWithTrace(
        Math.abs(again - moved) < 2,
        `left the plan at ${moved} at once, came back to ${again}`,
      );
    });
  },
  45_000,
);

test.skipIf(!usable)(
  "the right-click menu follows the setting",
  async () => {
    // Two worlds, one setting (docs/manual/interface.md). The host draws the menu in the
    // app — Electron has none of Chromium's own — and here the page is what can be checked: with the
    // setting off, a right-click the page does not handle is cancelled, which is what "no menu" means
    // in a browser and what keeps the click from reaching the host at all.
    const current = (await fetch(`${url}/api/settings`).then((r) => r.json())) as {
      file: Record<string, unknown>;
    };
    const write = (contextMenu: boolean): Promise<unknown> =>
      fetch(`${url}/api/settings`, {
        method: "PUT",
        body: JSON.stringify({ ...current.file, contextMenu }),
      });

    return withPage(
      browser,
      async (page) => {
        const rightClick = (): Promise<boolean> =>
          page.evaluate(() => {
            const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
            document.body.dispatchEvent(event);
            return event.defaultPrevented;
          });

        // Shown is the default: the page leaves the menu to the browser.
        await write(true);
        await page.goto(`${url}/changes/${id}`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-bar");
        expect(await rightClick()).toBe(false);

        // Turned off, the page cancels it — after the setting has arrived, which is a fetch behind the
        // first paint.
        await write(false);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".change-bar");
        let cancelled = false;
        for (let i = 0; i < 40 && !cancelled; i++) {
          cancelled = await rightClick();
          if (!cancelled) await page.waitForTimeout(50);
        }
        expect(cancelled).toBe(true);
      },
      VIEWPORT,
    );
  },
  45_000,
);

test.skipIf(!usable)(
  "the feedback page creates, edits, converts and deletes entries",
  async () =>
    withPage(
      browser,
      async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".sidebar");
        await page.locator(".sidebar button.entry", { hasText: "Feedback" }).click();
        await page.waitForURL("**/feedback");
        await page.waitForSelector(".feedback-page");

        // "New" opens the dialog; Cancel closes it without writing anything.
        await page.getByRole("button", { name: "New", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "New feedback" });
        await dialog.waitFor({ state: "visible" });
        await dialog.getByLabel("Description", { exact: true }).fill("Discarded thought");
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.waitFor({ state: "detached" });

        // Create a new entry with only description, kind and tag. The repository editor opens
        // over the dialog behind "Edit…": Escape and Ctrl+Enter there close the editor only.
        await page.getByRole("button", { name: "New", exact: true }).click();
        await dialog.getByLabel("Description", { exact: true }).fill("Improve test runner speed");
        const editor = page.locator("dialog.wide", { hasText: "Select the repositories" });
        await dialog.locator(".repos-field").getByRole("button", { name: "Edit…" }).click();
        await editor.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await editor.waitFor({ state: "hidden" });
        await dialog.locator(".repos-field").getByRole("button", { name: "Edit…" }).click();
        await editor.waitFor({ state: "visible" });
        await page.keyboard.press("Control+Enter");
        await editor.waitFor({ state: "hidden" });
        expect(await dialog.isVisible()).toBe(true);
        expect(await dialog.getByLabel("Description", { exact: true }).inputValue()).toBe(
          "Improve test runner speed",
        );
        await dialog.getByLabel("Kind", { exact: true }).selectOption("improvement");
        await dialog.getByLabel("Tags", { exact: true }).fill("testing, perf");
        await dialog.getByRole("button", { name: "Add", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: budget(5000) });

        const row = page.locator(".feedback-row", { hasText: "Improve test runner speed" });
        await row.waitFor({ state: "visible", timeout: budget(5000) });
        expect(await page.locator(".feedback-row", { hasText: "Discarded thought" }).count()).toBe(0);

        // The sidebar's bottom row writes an entry without leaving the page that is open.
        await page.getByRole("button", { name: "New feedback", exact: true }).click();
        await dialog.getByLabel("Description", { exact: true }).fill("Written from the sidebar");
        await dialog.getByLabel("Description", { exact: true }).press("Control+Enter");
        await dialog.waitFor({ state: "detached", timeout: budget(5000) });
        await page
          .locator(".feedback-row", { hasText: "Written from the sidebar" })
          .waitFor({ state: "visible", timeout: budget(5000) });
        expect(new URL(page.url()).pathname).toBe("/feedback");

        // The detail panel shows the repositories behind "Edit…", like the wizard.
        await row.click();
        await page.waitForSelector(".feedback-detail");
        await page.locator(".feedback-detail .repos-field").getByRole("button", { name: "Edit…" }).waitFor();

        // Converting opens the new change.
        await page.getByRole("button", { name: "Convert to change" }).click();
        await page.waitForURL("**/changes/**", { timeout: budget(5000) });

        // On a change's page, the sidebar's dialog starts with that change picked, and closing it
        // leaves the page where it was.
        const changeUrl = page.url();
        await page.getByRole("button", { name: "New feedback", exact: true }).click();
        await dialog.waitFor({ state: "visible" });
        // The id the URL names; the picker settles on it once the changes list has the new change.
        const onScreen = decodeURIComponent(new URL(changeUrl).pathname.split("/")[2] ?? "");
        expect(onScreen).not.toBe("");
        const changePicker = dialog.getByLabel("Change", { exact: true });
        const until = Date.now() + budget(5000);
        while ((await changePicker.inputValue()) !== onScreen && Date.now() < until) {
          await page.waitForTimeout(100);
        }
        expect(await changePicker.inputValue()).toBe(onScreen);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        expect(page.url()).toBe(changeUrl);

        // Back on the page, the entry is done and links to its change.
        await page.locator(".sidebar button.entry", { hasText: "Feedback" }).click();
        await page.waitForURL("**/feedback");
        await page
          .getByRole("group", { name: "Status filter" })
          .getByRole("button", { name: "done" })
          .click();
        await row.waitFor({ state: "visible", timeout: budget(5000) });
        await row.click();
        const openBtn = page.getByRole("button", { name: /Open change / });
        await openBtn.waitFor({ state: "visible", timeout: budget(5000) });

        // Delete with confirm dialog accepted.
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: "Delete", exact: true }).click();
        await row.waitFor({ state: "detached", timeout: budget(5000) });
      },
      VIEWPORT,
    ),
  45_000,
);
