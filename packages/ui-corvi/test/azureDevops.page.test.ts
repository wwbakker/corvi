import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { PagesResponseDto } from "@corvi/contracts/api";
import type {
  AzureTarget,
  BranchesResponse,
  Buildable,
  ServiceDeployments,
  ServicesResponse,
} from "@corvi/contracts/integrations/azure-devops";
import { waitFor } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The Azure DevOps page and its deploy dialog: which reads the page makes, in what order and how
 * many at once, what a row says while it is read or when its read fails, and how the dialog watches
 * a build that is still running. What the server answers is pinned in
 * `apps/server/test/azureDeployments.test.ts` and `apps/server/test/azurePipelines.test.ts`.
 */
const { usable, open } = await usePageHarness("azure-devops");

const NAMESPACE = "/api/ext/azure-devops";

/** One read of the extension's routes: its path under the namespace, and whether it asked for a
 * live answer rather than the server's cached one. */
type AzureRead = { readonly path: string; readonly live: boolean; readonly search: URLSearchParams };

/** Answer the extension's routes, and leave every other request to the fake. */
const azure =
  (answer: (read: AzureRead) => unknown): FakeHandler =>
  (request) =>
    request.path.startsWith(`${NAMESPACE}/`)
      ? answer({
          path: request.path.slice(NAMESPACE.length),
          live: request.search.has("refresh"),
          search: request.search,
        })
      : undefined;

/** The workspace offers the extension's page. */
const pages = {
  pages: [{ id: "azure-devops", title: "Azure DevOps", extension: "azure-devops" }],
} satisfies PagesResponseDto;

const openAzure = (handle: FakeHandler): Promise<Page> =>
  open("/azure-devops", { answers: { "/api/pages": pages }, handle });

test.skipIf(!usable)(
  "the azure-devops page reads live on arrival, fills in row by row, and marks what main has newer",
  async () => {
    const started = new Date(Date.now() - 3 * 60_000).toISOString();
    // One service deploying on accept with a known typical duration, one settled and behind its
    // newest main build: the cells the page has to tell apart.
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
    let held: Promise<void> | undefined;
    let release = (): void => {};
    const answer = azure(async ({ path, live }) => {
      asked.push({
        path,
        live,
        first: !asked.some((a) => a.path === path),
      });
      await held;
      const service = /^\/services\/([^/]+)\//.exec(path)?.[1] ?? "";
      const body = path.endsWith("/deployments")
        ? rows[service]
        : path.endsWith("/main-build")
          ? mains[service]
          : path.endsWith("/versions")
            ? []
            : list;
      return body;
    });

    const page = await openAzure(answer);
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
    expect(await refresh.getAttribute("title")).toMatch(/^updated (\d+s|\d+m\d+s) ago · refreshing every /);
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
    await waitFor("the watched row's next read", async () => watch().length > 0);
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
    await waitFor("the refresh's reads", async () => asked.length - before >= 5);
    expect(
      asked
        .slice(before)
        .filter((a) => a.path !== "/services")
        .every((a) => a.live),
    ).toBe(true);
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "false",
    );

    // Reduced motion is honoured, not merely declared: a held read makes the spin visible, and
    // with the preference set there is nothing turning while it is in flight.
    held = new Promise((resolve) => (release = resolve));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await refresh.click();
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "true",
    );
    expect(await refresh.locator("svg").evaluate((svg) => getComputedStyle(svg).animationName)).toBe("none");
    // And the converse, against the same flight: with the preference off the arrow does turn, so
    // the rule itself is pinned and not only its absence. Deleting the spin fails here.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await refresh.locator("svg").evaluate((svg) => getComputedStyle(svg).animationName)).toBe(
      "refresh-spin",
    );
    // Let the held reads finish, so the page is quiet before it closes.
    held = undefined;
    release();
    await page.waitForFunction(
      () => document.querySelector('button[aria-label="Refresh"]')?.getAttribute("aria-disabled") === "false",
      undefined,
      { timeout: 20_000 },
    );
    await page.emulateMedia({ reducedMotion: "no-preference" });
  },
  60_000,
);

test.skipIf(!usable)(
  "a row whose read fails says so in the row, and the others fill in",
  async () => {
    const answer = azure(async ({ path }) => {
      const broken = path.includes("/services/example-api/");
      const body = path.endsWith("/deployments")
        ? {
            environments: [{ environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" }],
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
      return broken ? Response.json({ error: "azure is down for this one" }, { status: 500 }) : body;
    });
    const page = await openAzure(answer);
    await page.locator("tbody tr", { hasText: "example-service" }).getByText("20261109.1").waitFor();
    const broken = page.locator("tbody tr", { hasText: "example-api" });
    await broken.locator(".row-error").getByText("azure is down for this one").waitFor();
    // The page's banner is for the page: one row's failure stays in its row.
    expect(await page.locator(".error-banner").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "the page has at most four reads out, and a Refresh reads the list and then every row live",
  async () => {
    const names = ["a", "b", "c", "d", "e", "f"].map((n) => `svc-${n}`);
    let out = 0;
    let peak = 0;
    let held = true;
    const waiting: (() => void)[] = [];
    const asked: { path: string; live: boolean }[] = [];
    const answer = azure(async ({ path, live }) => {
      asked.push({ path, live });
      out += 1;
      peak = Math.max(peak, out);
      if (held && path !== "/services") await new Promise<void>((resolve) => waiting.push(resolve));
      const body = path.endsWith("/deployments")
        ? {
            environments: [{ environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" }],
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
      return body;
    });
    const page = await openAzure(answer);
    await page.locator("tbody tr").first().waitFor();

    // Every row is drawn before any of them has answered, and four reads are out — not twelve.
    await waitFor("four reads to be out", async () => waiting.length >= 4);
    await page.waitForTimeout(300); // room for a fifth, which must not go out
    expect(await page.locator("tbody tr").count()).toBe(6);
    expect(await page.locator("td.row-loading").count()).toBe(6);
    expect(waiting).toHaveLength(4);
    held = false;
    for (const release of waiting.splice(0)) release();
    await page.locator("td.row-loading").first().waitFor({ state: "detached" });
    expect(peak).toBeLessThanOrEqual(4);

    // A Refresh asks the list, then every row's deployments and main build, each once and live.
    // Counted from a quiet page: the first reads' main builds must all have gone out first.
    await waitFor(
      "the first reads' main builds",
      async () => asked.filter((a) => a.path.endsWith("/main-build")).length >= 6,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector('button[aria-label="Refresh"]')
          ?.getAttribute("title")
          ?.startsWith("updated ") ?? false,
    );
    const before = asked.length;
    await page.locator('button[aria-label="Refresh"]').click();
    await waitFor("the refresh's reads", async () => asked.length - before >= 13);
    await page.waitForTimeout(300); // room for a read asked twice, which must not go out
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
  60_000,
);

test.skipIf(!usable)(
  "a service listed again from another project is a new row, not the old one's deployments",
  async () => {
    let project = "first";
    let releaseRow: (() => void) | undefined;
    const answer = azure(async ({ path }) => {
      let body: unknown;
      if (path.endsWith("/deployments")) {
        // The second project's row is held, so the test can see what stands in for it meanwhile.
        if (project === "second") await new Promise<void>((resolve) => (releaseRow = resolve));
        const version = project === "first" ? "20261109.1" : "20261109.7";
        body = { environments: [{ environment: "accept", version, state: "ok", detail: "3h ago" }] };
      } else if (path.endsWith("/main-build")) {
        body = { known: [] };
      } else {
        body = {
          services: [{ name: "svc-a", pipeline: { id: project === "first" ? 1 : 2, name: "deploy-svc-a" } }],
          environments: ["accept"],
          target: { organization: "https://dev.azure.com/example", project },
        };
      }
      return body;
    });
    const page = await openAzure(answer);
    const row = page.locator("tbody tr", { hasText: "svc-a" });
    await row.getByText("20261109.1").waitFor();

    project = "second";
    await page.locator('button[aria-label="Refresh"]').click();
    await row.locator("td.row-loading").waitFor();
    expect(await row.getByText("20261109.1").count()).toBe(0);
    await waitFor("the row's read", async () => releaseRow !== undefined);
    releaseRow?.();
    await row.getByText("20261109.7").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a pipeline list az could not read says why, and a Refresh brings the table once it can",
  async () => {
    let loggedIn = false;
    const answer = azure(async ({ path }) => {
      const body = path.endsWith("/deployments")
        ? {
            environments: [{ environment: "accept", version: "20261109.1", state: "ok", detail: "3h ago" }],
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
      return body;
    });
    const page = await openAzure(answer);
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
  60_000,
);

test.skipIf(!usable)(
  "a cell says it is still checking main, and why there is no label once it knows",
  async () => {
    const release: (() => void)[] = [];
    const answer = azure(async ({ path }) => {
      const service = /\/services\/([^/]+)\//.exec(path)?.[1] ?? "";
      const cell = (environment: string, version: string): unknown => ({
        environment,
        version,
        state: "ok",
        detail: "3h ago",
      });
      let status = 200;
      let body: unknown;
      if (path.endsWith("/deployments")) {
        body = {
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
          body = { error: "azure is down" };
        } else {
          body = { newest: { runId: 9, version: "20261109.2", branch: "main" }, known: [] };
        }
      } else {
        body = {
          services: ["ahead-svc", "broken-svc", "plain-svc", "nobuild-svc"].map((name, id) => ({
            name,
            pipeline: { id, name: `deploy-${name}` },
            // A service without a build pipeline has no main build to wait for.
            ...(name === "nobuild-svc" ? {} : { build: { id: 100 + id, name: `build-${name}` } }),
          })),
          environments: ["accept", "production"],
        };
      }
      return status === 200 ? body : Response.json(body, { status });
    });
    const page = await openAzure(answer);
    const row = (name: string): Locator => page.locator("tbody tr", { hasText: name });

    // While main is being read, every cell that holds a version says so, in the label's place;
    // the service without a build pipeline has nothing to wait for.
    await row("plain-svc").getByText("20261109.2").first().waitFor();
    await waitFor("the main builds' reads", async () => release.length >= 3);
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
    expect(await ahead.getByText("20261109.9").getAttribute("title")).toBe("newer than main (20261109.2)");
    expect(await row("plain-svc").getByText("20261109.2").first().getAttribute("title")).toBe(
      "up to date with main (20261109.2)",
    );
    // And a read that failed says so where the label would be, rather than passing for "nothing new".
    const failed = row("broken-svc").locator(".main-mark.failed");
    expect(await failed.count()).toBe(2);
    expect(await failed.first().getAttribute("title")).toContain("could not read the newest main build");
    expect(await row("broken-svc").getByRole("button", { name: "New" }).count()).toBe(0);
  },
  60_000,
);

/** The deployments page's answers, as the server would give them: one service, settled on accept. */
const settledList: ServicesResponse & { readonly target: AzureTarget } = {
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
const settledRow: ServiceDeployments = {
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
const offeredBuilds = (options: { building: boolean }): Buildable[] => [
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

/** Open the deploy dialog, and record every versions read it makes. The clock is Playwright's, so the
 * ten-second watch can be walked forward instead of waited for. */
async function openDeployDialog(options: { building: boolean }): Promise<{
  page: Page;
  asked: () => string[];
  setBuilding: (building: boolean) => void;
  /** Fail the versions reads that come next, so a tick's failure can be seen and recovered from. */
  setFailing: (failing: boolean) => void;
  /** Hold the next answers until the returned function is called, so a read can be caught in
   * flight. */
  holdNext: () => () => void;
}> {
  let building = options.building;
  let failing = false;
  let held: Promise<void> | undefined;
  const reads: string[] = [];
  const { target, services } = settledList;
  const handle = azure(async ({ path, live, search }) => {
    const versions = path.endsWith("/versions");
    if (versions) {
      // Every versions read names the target the dialog deploys to; what varies is whether it is live.
      const named = [search.get("organization"), search.get("project"), search.get("pipelineId")];
      if (named.join() !== [target.organization, target.project, services[0]!.pipeline.id].join())
        return Response.json({ error: `versions of another target: ${named.join()}` }, { status: 409 });
      reads.push(live ? "?refresh=1" : "");
    }
    await held;
    if (versions)
      return failing
        ? Response.json({ error: "azure is down" }, { status: 500 })
        : offeredBuilds({ building });
    // The repository's branches, as the dialog asks for them on its Change click.
    if (path.endsWith("/pipeline-branches"))
      return { default: "main", branches: ["main", "release/1"] } satisfies BranchesResponse;
    if (path.endsWith("/deployments")) return settledRow;
    return path.endsWith("/main-build") ? { known: [] } : settledList;
  });
  // The clock goes in before the page that is timed: another page first, then this one.
  const page = await open("/", { answers: { "/api/pages": pages }, handle });
  await page.clock.install();
  await page.goto(new URL("/azure-devops", page.url()).href, { waitUntil: "domcontentloaded" });
  // The page's first read is deferred by a task, which a fake clock only runs when walked forward.
  await page.locator('button[aria-label="Refresh"]').waitFor();
  await page.clock.runFor(100);
  await page.waitForSelector(".table.deployments");
  await page.getByRole("button", { name: "Deploy…" }).click();
  await page.waitForSelector("dialog[open] .versions");
  return {
    page,
    asked: () => reads,
    setBuilding: (next) => (building = next),
    setFailing: (next) => (failing = next),
    holdNext: () => {
      let release = (): void => {};
      held = new Promise((resolve) => (release = resolve));
      return () => {
        held = undefined;
        release();
      };
    },
  };
}

/** Wait (in test time, which the page's fake clock does not touch) until a read has left the page. */
async function untilReads(get: () => string[], count: number): Promise<void> {
  await waitFor(`${count} reads`, async () => get().length >= count);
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
    expect(await picked.evaluate((input) => input.parentElement?.textContent ?? "")).toContain("20261109.4");

    // Nothing is running any more, so the watch has stopped: closing and waiting changes nothing.
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    await page.clock.fastForward(30_000);
    await noMoreReads(asked, 2);
  },
  60_000,
);

test.skipIf(!usable)(
  "closing the dialog while a build is running stops the watching",
  async () => {
    const { page, asked } = await openDeployDialog({ building: true });
    expect(asked()).toEqual(["?refresh=1"]);

    // Cancel before any tick: the watch must go with the dialog, not keep reading behind it.
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    await page.clock.fastForward(30_000);
    await noMoreReads(asked, 1);
  },
  60_000,
);

test.skipIf(!usable)(
  "a read in flight when the dialog closes is dropped, and reopening reads again",
  async () => {
    const { page, asked, holdNext } = await openDeployDialog({ building: true });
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
  },
  60_000,
);

test.skipIf(!usable)(
  "a failed tick says so, and the next good one takes it back",
  async () => {
    const { page, asked, setFailing } = await openDeployDialog({ building: true });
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
  },
  60_000,
);

test.skipIf(!usable)(
  "a deploy dialog with nothing running reads once",
  async () => {
    const { page, asked } = await openDeployDialog({ building: false });
    expect(asked()).toEqual(["?refresh=1"]);

    // The open is the only read: a list of finished builds cannot change while you look at it.
    await page.clock.fastForward(10_000);
    await page.clock.fastForward(10_000);
    await noMoreReads(asked, 1);
  },
  60_000,
);

test.skipIf(!usable)(
  "the deploy dialog offers a pipeline version only once Change is pressed",
  async () => {
    const { page } = await openDeployDialog({ building: false });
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
  },
  60_000,
);
