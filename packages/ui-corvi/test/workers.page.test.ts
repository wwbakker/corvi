import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { PoolsResponseDto, PoolSessionDto, QueuedWorkDto } from "@corvi/contracts/pools";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type { WorkerInfoDto } from "@corvi/contracts/runners";
import { budget, until } from "@corvi/test-support/wait";
import { LOCAL_WORKER_INFO, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, WINDOW, WINDOWS } from "./page/server.ts";

/**
 * The Workers page: the pools with what holds and waits for their slots, and the workers. What counts
 * and what starts when is the server's (`apps/server/test/pools.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("workers");

const openWorkers = (workers: readonly WorkerInfoDto[] = [LOCAL_WORKER_INFO]): Promise<Page> =>
  open("/workers", { answers: { "/api/workers": { workers } } });

const session = (more: Partial<PoolSessionDto> = {}): PoolSessionDto => ({
  id: WINDOW.id,
  kind: "agent",
  change: CHANGE.id,
  window: WINDOW.id,
  label: "claude",
  worker: LOCAL_WORKER_INFO.id,
  active: true,
  ...more,
});
const waiting = (id: string, more: Partial<QueuedWorkDto> = {}): QueuedWorkDto => ({
  kind: "script",
  id,
  change: CHANGE.id,
  label: `checks ${id}`,
  queuedAt: new Date(Date.now() - 120_000).toISOString(),
  ...more,
});
const poolsWith = (queue: readonly QueuedWorkDto[], workspace = "default"): PoolsResponseDto => ({
  workspace,
  pools: [
    {
      name: "host",
      target: { backend: "host" },
      activeLimit: 1,
      totalLimit: 4,
      active: 1,
      total: 2,
      sessions: [session(), session({ id: "@2", window: "@2", kind: "run", label: "build", active: false })],
      queue,
      stuck: false,
    },
  ],
  unplaced: [],
});

test.skipIf(!usable)(
  "the workers are listed with what each has, and a machine without a runtime says what that means",
  async () => {
    const section = await openWorkers();
    const worker = section.getByRole("list", { name: "worker list" }).getByRole("listitem");
    await worker.first().waitFor({ timeout: budget(10_000) });
    const said = (await worker.first().innerText()).replace(/\s+/g, " ");
    expect(said).toContain("local — this machine");
    expect(said).toContain("connected");
    expect(said).toContain("backends: host · harnesses: pi · labels: os=linux · 1 session");
    expect(said).toContain("No container backend: neither docker nor podman answered here.");
  },
  60_000,
);

test.skipIf(!usable)(
  "a worker with a runtime names it, and one that differs from this server's says how",
  async () => {
    const section = await openWorkers([
      {
        ...LOCAL_WORKER_INFO,
        backends: ["host", "container"],
        runtime: "podman",
        differences: ["It runs an older build than this server; restart it to run this one's."],
      },
    ]);
    const worker = section.getByRole("list", { name: "worker list" }).getByRole("listitem").first();
    await worker.waitFor({ timeout: budget(10_000) });
    const said = (await worker.innerText()).replace(/\s+/g, " ");
    expect(said).toContain("backends: host, container · container runtime: podman");
    expect(said).toContain("It runs an older build than this server");
    expect(said).not.toContain("No container backend");
  },
  60_000,
);

const MAC: WorkerInfoDto = {
  id: "7f0c" as WorkerInfoDto["id"],
  name: "mac",
  local: false,
  connected: false,
  labels: {},
  backends: [],
  harnesses: [],
  sessions: 0,
  differences: [],
  changes: ["PROJ-1"],
};

test.skipIf(!usable)(
  "a worker that is away with a change's checkouts can be given up or revoked, each after saying what is lost",
  async () => {
    const calls: string[] = [];
    const page = await open("/workers", {
      answers: { "/api/workers": { workers: [LOCAL_WORKER_INFO, MAC] }, "/api/settings": settings },
      handle: (request) => {
        if (request.method === "POST" && request.path === "/api/workers/7f0c/give-up") {
          calls.push("give up");
          return { changes: ["PROJ-1"] };
        }
        if (request.method === "DELETE" && request.path === "/api/devices/7f0c") {
          calls.push("revoke");
          return {
            device: { id: "7f0c", name: "mac", role: "worker", createdAt: new Date().toISOString() },
            changes: ["PROJ-1"],
          };
        }
        return undefined;
      },
    });
    const mac = page.getByRole("list", { name: "worker list" }).getByRole("listitem").nth(1);
    await mac.waitFor({ timeout: budget(10_000) });
    expect((await mac.innerText()).replace(/\s+/g, " ")).toContain("Holds the checkouts of: PROJ-1.");
    // This machine's worker is neither.
    const local = page.getByRole("list", { name: "worker list" }).getByRole("listitem").first();
    expect(await local.getByRole("button").count()).toBe(0);

    await mac.getByRole("button", { name: "Give up" }).click();
    const warning = mac.getByRole("alert");
    expect((await warning.innerText()).replace(/\s+/g, " ")).toContain(
      "The changes PROJ-1 go on from the copy last handed over to this server: what was done on the worker since is not brought back.",
    );
    // Nothing is done until it is confirmed, and it can be kept.
    await warning.getByRole("button", { name: "Keep it" }).click();
    expect(calls).toEqual([]);
    await mac.getByRole("button", { name: "Give up" }).click();
    await mac.getByRole("button", { name: "Give it up" }).click();
    await until(async () => calls, ["give up"]);

    await mac.getByRole("button", { name: "Revoke", exact: true }).click();
    expect((await mac.getByRole("alert").innerText()).replace(/\s+/g, " ")).toContain("Revoke this worker?");
    await mac.getByRole("button", { name: "Revoke it" }).click();
    await until(async () => calls, ["give up", "revoke"]);
    expect(calls).toEqual(["give up", "revoke"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a pool shows its slots, who holds them and what waits, which is started now or dropped",
  async () => {
    let queue = [waiting("a"), waiting("b", { kind: "subagent", label: "Reviewer", problem: "mac is away" })];
    const asked: unknown[] = [];
    const page = await open("/workers", {
      handle: ({ method, path, body }) => {
        if (method === "POST" && path === `/api/changes/${CHANGE.id}/terminal/windows`) return WINDOWS;
        if (path === "/api/pools/start-now" || path === "/api/pools/drop") {
          asked.push([path, body]);
          queue = queue.filter((one) => one.id !== (body as { id: string }).id);
        }
        return path.startsWith("/api/pools") ? poolsWith(queue) : undefined;
      },
    });
    const pool = page.getByRole("region", { name: "pool host" });
    await pool.waitFor({ timeout: budget(10_000) });
    const said = (await pool.innerText()).replace(/\s+/g, " ");
    expect(said).toContain("this machine · on the worker itself");
    expect(said).toContain("1 of 1 working");
    expect(said).toContain("2 of 4 open");
    const rows = pool.getByRole("list", { name: "queue of host" }).getByRole("listitem");
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(1).innerText()).toContain("Cannot start: mac is away");

    await pool.getByRole("button", { name: "Start checks a now" }).click();
    await until(async () => rows.count(), 1);
    await pool.getByRole("button", { name: "Drop Reviewer" }).click();
    await until(async () => rows.count(), 0);
    expect(asked).toEqual([
      ["/api/pools/start-now", { kind: "script", change: CHANGE.id, id: "a" }],
      ["/api/pools/drop", { kind: "subagent", change: CHANGE.id, id: "b" }],
    ]);

    // The queue follows the server's event, without a reload.
    queue = [waiting("c")];
    fake().push("pools");
    await until(async () => rows.count(), 1);

    await pool.getByRole("button", { name: /claude/ }).click();
    await page.waitForURL(`**/changes/${CHANGE.id}/terminals`, { timeout: budget(5_000) });
  },
  60_000,
);

test.skipIf(!usable)(
  "without pools the page says nothing is limited, and leads to the settings",
  async () => {
    const page = await openWorkers();
    await page
      .locator(".sidebar .entry.current", { hasText: "Workers" })
      .waitFor({ timeout: budget(10_000) });
    await page.getByText("No pools: nothing limits").waitFor({ timeout: budget(10_000) });
    await page.getByRole("button", { name: "Make one in Settings" }).click();
    await page
      .locator(".form[aria-label='workers']")
      .getByRole("group", { name: "Pools" })
      .waitFor({
        timeout: budget(10_000),
      });
  },
);

test.skipIf(!usable)(
  "with all work chosen each workspace has its pools, a remote one's read from its own server",
  async () => {
    const page = await open("/workers", {
      answers: {
        "/api/settings": settings,
        "/api/workspaces": {
          workspaces: [
            { id: "default", name: "Home" },
            { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "main" } },
          ],
          platform: "linux",
        } satisfies WorkspacesResponseDto,
        "/api/remotes/availability": {
          instance: "test",
          revision: 1,
          availability: [{ source: "far", status: { _tag: "available" }, generation: "g1", revision: 1 }],
        } satisfies RemoteAvailabilitySnapshotDto,
        "/remote/far/api/changes": [],
        "/remote/far/api/terminals": {},
        "/remote/far/api/power": { phase: "disarmed", agents: [] },
        "/remote/far/api/workers": {
          workers: [
            { ...LOCAL_WORKER_INFO, name: "far-local" },
            { ...MAC, name: "far-mac" },
          ],
        },
      },
      handle: ({ path, search }) => {
        if (path === "/api/pools") return poolsWith([], search.get("workspace") ?? "");
        if (path === "/remote/far/api/pools")
          return search.get("workspace") === "main" ? poolsWith([waiting("z")], "main") : undefined;
        return undefined;
      },
    });
    const far = page.getByRole("region", { name: "pools of Far" });
    await far.getByText("checks z").waitFor({ timeout: budget(10_000) });
    await page.getByRole("region", { name: "pools of Home" }).getByText("claude").waitFor();
    // Another server's workers are shown, and are its own to give up or revoke.
    const theirs = page.getByRole("region", { name: "Workers of Far's server" });
    await theirs.getByText("far-mac").waitFor({ timeout: budget(10_000) });
    expect(await theirs.getByRole("button").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace whose server cannot be reached says so, and the others still show theirs",
  async () => {
    const page = await open("/workers", {
      answers: {
        "/api/workspaces": {
          workspaces: [
            { id: "default", name: "Home" },
            { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "main" } },
          ],
          platform: "linux",
        } satisfies WorkspacesResponseDto,
        "/api/remotes/availability": {
          instance: "test",
          revision: 1,
          availability: [
            {
              source: "far",
              status: { _tag: "unavailable", reason: { _tag: "refused", message: "nothing listens there" } },
              generation: "g1",
              revision: 1,
            },
          ],
        } satisfies RemoteAvailabilitySnapshotDto,
        "/api/pools": poolsWith([]),
      },
    });
    await page
      .getByRole("region", { name: "pools of Far" })
      .getByText("cannot be reached")
      .waitFor({ timeout: budget(10_000) });
    await page.getByRole("region", { name: "pools of Home" }).getByText("claude").waitFor();
  },
  60_000,
);

test.skipIf(!usable)("a pool that cannot move by itself says so, with the way to its limit", async () => {
  const { pools, ...rest } = poolsWith([waiting("a")]);
  const page = await open("/workers", {
    answers: { "/api/pools": { ...rest, pools: pools.map((pool) => ({ ...pool, stuck: true })) } },
  });
  const pool = page.getByRole("region", { name: "pool host" });
  await pool.getByText("cannot move by itself").waitFor({ timeout: budget(10_000) });
  await pool.getByRole("button", { name: "raise its limit" }).click();
  await page
    .locator(".form[aria-label='workers']")
    .getByRole("group", { name: "Pools" })
    .waitFor({
      timeout: budget(10_000),
    });
});
