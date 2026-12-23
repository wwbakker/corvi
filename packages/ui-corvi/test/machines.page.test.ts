import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
import type {
  AddableMachinesDto,
  MachinePoolDto,
  MachinesResponseDto,
  MachineStatusDto,
} from "@corvi/contracts/machines";
import type { PoolSessionDto, PoolStatusDto, QueuedWorkDto } from "@corvi/contracts/pools";
import { WorkerId } from "@corvi/contracts/runners";
import { budget, until } from "@corvi/test-support/wait";
import { LOCAL_MACHINE, poolOf, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, WINDOW, WINDOWS, type FakeRequest } from "./page/server.ts";

/**
 * The Machines page: a card per machine, with its pools, what holds and waits for their slots, and who
 * may use it; and adding one. What counts and what starts when is the server's
 * (`apps/server/test/pools.test.ts`), as is what adding does (`tests/integration/app/addMachine.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("machines");

const session = (more: Partial<PoolSessionDto> = {}): PoolSessionDto => ({
  id: WINDOW.id,
  kind: "agent",
  change: CHANGE.id,
  window: WINDOW.id,
  label: "claude",
  worker: LOCAL_MACHINE.id,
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
const busy = (queue: readonly QueuedWorkDto[], more: Partial<PoolStatusDto> = {}): PoolStatusDto =>
  poolOf("local", "desk", {
    activeLimit: 1,
    totalLimit: 4,
    active: 1,
    total: 2,
    sessions: [session(), session({ id: "@2", window: "@2", kind: "run", label: "build", active: false })],
    queue,
    ...more,
  });
const MAC: MachineStatusDto = {
  id: WorkerId.make("7f0c"),
  name: "mac",
  local: false,
  connected: false,
  backends: [],
  harnesses: [],
  sessions: 0,
  differences: [],
  changes: ["PROJ-1"],
  pools: [poolOf("7f0c", "mac")],
};
const answer = (...machines: readonly MachineStatusDto[]): MachinesResponseDto => ({
  machines,
  unplaced: [],
});
const TWO_WORKSPACES: WorkspacesResponseDto = {
  workspaces: [
    { id: "default", name: "Home" },
    { id: "client", name: "Client" },
  ],
  platform: "linux",
};
const card = (page: Page, name: string): ReturnType<Page["locator"]> =>
  page.getByRole("region", { name: `machine ${name}`, exact: true });
const textOf = async (locator: ReturnType<Page["locator"]>): Promise<string> =>
  (await locator.innerText()).replace(/\s+/g, " ");

/** Words the page has others for. */
const JARGON = /\b(workers?|hosts?|backends?|targets?|global)\b/i;

test.skipIf(!usable)(
  "a machine says what it has, who uses it, and what one that differs is about",
  async () => {
    const page = await open("/machines", {
      answers: {
        "/api/machines": answer(LOCAL_MACHINE, {
          ...MAC,
          connected: true,
          backends: ["host", "container"],
          runtime: "podman",
          harnesses: ["claude", "pi"],
          differences: ["It runs an older build than this server; restart it to run this one's."],
        }),
      },
    });
    const here = card(page, "This machine");
    await here.waitFor({ timeout: budget(10_000) });
    const said = await textOf(here);
    for (const word of ["connected", "No containers · pi", "Used by", "0 working", "0 open"])
      expect(said).toContain(word);
    // The server's own is there to stay.
    expect(await here.getByRole("button", { name: "Remove", exact: true }).count()).toBe(0);
    const mac = await textOf(card(page, "mac"));
    expect(mac).toContain("Containers with podman · claude, pi");
    expect(mac).toContain("It runs an older build than this server");
    expect(mac).toContain("Holds the files of PROJ-1.");
    expect(await page.getByTestId("machines-page").innerText()).not.toMatch(JARGON);
    await page.locator(".sidebar .entry.current", { hasText: "Machines" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a pool's limits are edited in place, a refusal is said, and a pool is added and removed",
  async () => {
    let pools: readonly MachinePoolDto[] = [{ name: "desk" }];
    const puts: unknown[] = [];
    const now = (): MachinesResponseDto =>
      answer({
        ...LOCAL_MACHINE,
        pools: pools.map(({ name, active, total }, index) =>
          poolOf("local", name, {
            ...(active === undefined ? {} : { activeLimit: active }),
            ...(total === undefined ? {} : { totalLimit: total }),
            ...(index === 0 ? {} : { workspaces: [] }),
          }),
        ),
      });
    const page = await open("/machines", {
      handle: ({ method, path, body }) => {
        if (path === "/api/machines") return now();
        if (method !== "PUT" || path !== "/api/machines/local/pools") return undefined;
        puts.push(body);
        const next = (body as { pools: readonly MachinePoolDto[] }).pools;
        if (next.some(({ active = 0, total = Infinity }) => active > total))
          return Response.json({ error: "more would work than be open" }, { status: 400 });
        pools = next;
        return now();
      },
    });
    const working = page.getByRole("spinbutton", { name: "most working at once in desk" });
    await working.waitFor({ timeout: budget(10_000) });
    await working.fill("2");
    await working.press("Enter");
    await until(async () => pools, [{ name: "desk", active: 2 }]);
    const openAtOnce = page.getByRole("spinbutton", { name: "most open at once in desk" });
    await openAtOnce.fill("1");
    await openAtOnce.blur();
    await page.getByText("more would work than be open").waitFor({ timeout: budget(10_000) });
    // The field is back at what stands.
    await until(async () => openAtOnce.inputValue(), "");
    // Empty is no limit.
    await working.fill("");
    await working.press("Enter");
    await until(async () => pools, [{ name: "desk" }]);
    expect(await page.getByText("more would work than be open").count()).toBe(0);

    await page.getByRole("button", { name: "+ add a pool" }).click();
    const name = page.getByRole("textbox", { name: "name of the new pool" });
    await name.fill("desk");
    await page.getByText("There is one of that name.").waitFor();
    await name.fill("heavy");
    await name.press("Enter");
    const heavy = page.getByRole("region", { name: "pool heavy" });
    await heavy.getByText("No workspace may use it yet.").waitFor({ timeout: budget(10_000) });
    await page.getByRole("button", { name: "Remove the pool heavy" }).click();
    await until(async () => heavy.count(), 0);
    expect(puts.at(-1)).toEqual({ pools: [{ name: "desk" }] });
    // The last one stays.
    expect(await page.getByRole("button", { name: "Remove the pool desk" }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "who may use a machine is changed on its card",
  async () => {
    let workspaces: readonly string[] = [];
    const now = (): MachinesResponseDto =>
      answer(LOCAL_MACHINE, { ...MAC, connected: true, pools: [poolOf("7f0c", "mac", { workspaces })] });
    const page = await open("/machines", {
      answers: { "/api/workspaces": TWO_WORKSPACES },
      handle: ({ method, path, body }) => {
        if (path === "/api/machines") return now();
        if (method !== "PUT" || path !== "/api/machines/7f0c/workspaces") return undefined;
        workspaces = (body as { workspaces: readonly string[] }).workspaces;
        return now();
      },
    });
    const mac = card(page, "mac");
    await mac.getByText("No workspace may use it", { exact: true }).waitFor({ timeout: budget(10_000) });
    await mac.getByRole("button", { name: "Change who uses mac" }).click();
    await mac.getByRole("checkbox", { name: "Client" }).check();
    await mac.getByRole("button", { name: "Save" }).click();
    await mac.getByText("Used by Client").waitFor({ timeout: budget(10_000) });
    expect(workspaces).toEqual(["client"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a machine that is away with a change's files can be given up or removed, each after saying what is lost",
  async () => {
    const calls: string[] = [];
    const page = await open("/machines", {
      answers: { "/api/machines": answer(LOCAL_MACHINE, MAC) },
      handle: ({ method, path }) => {
        if (method === "POST" && path === "/api/machines/7f0c/give-up") {
          calls.push("give up");
          return { changes: ["PROJ-1"] };
        }
        if (method === "DELETE" && path === "/api/devices/7f0c") {
          calls.push("remove");
          return {
            device: { id: "7f0c", name: "mac", role: "worker", createdAt: new Date().toISOString() },
            changes: ["PROJ-1"],
          };
        }
        return undefined;
      },
    });
    const mac = card(page, "mac");
    await mac.getByText("cannot be reached").waitFor({ timeout: budget(10_000) });
    await mac.getByRole("button", { name: "Give up" }).click();
    expect(await textOf(mac.getByRole("alert"))).toContain(
      "PROJ-1 goes on from the last copy here: what was done there since is lost.",
    );
    // Nothing is done until it is confirmed, and it can be kept.
    await mac.getByRole("button", { name: "Keep it" }).click();
    expect(calls).toEqual([]);
    await mac.getByRole("button", { name: "Give up" }).click();
    await mac.getByRole("button", { name: "Give it up" }).click();
    await until(async () => calls, ["give up"]);

    await mac.getByRole("button", { name: "Remove", exact: true }).click();
    expect(await textOf(mac.getByRole("alert"))).toContain("Remove mac?");
    await mac.getByRole("button", { name: "Remove it" }).click();
    await until(async () => calls, ["give up", "remove"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a pool shows who holds its slots and what waits, which is started now or dropped",
  async () => {
    let queue = [waiting("a"), waiting("b", { kind: "subagent", label: "Reviewer", problem: "mac is away" })];
    const asked: unknown[] = [];
    const page = await open("/machines", {
      handle: ({ method, path, body }) => {
        if (method === "POST" && path === `/api/changes/${CHANGE.id}/terminal/windows`) return WINDOWS;
        if (path === "/api/machines/queue/start-now" || path === "/api/machines/queue/drop") {
          asked.push([path, body]);
          queue = queue.filter((one) => one.id !== (body as { id: string }).id);
        } else if (path !== "/api/machines") return undefined;
        return answer({
          ...LOCAL_MACHINE,
          pools: [busy(queue, { elsewhere: { active: 0, total: 1 } })],
        });
      },
    });
    const pool = page.getByRole("region", { name: "pool desk" });
    await pool.waitFor({ timeout: budget(10_000) });
    const said = await textOf(pool);
    expect(said).toContain("1 working, at most");
    expect(said).toContain("2 open, at most");
    expect(said).toContain("0 working and 1 open of these are another Corvi's.");
    const rows = pool.getByRole("list", { name: "queue of desk" }).getByRole("listitem");
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(1).innerText()).toContain("Cannot start: mac is away");

    await pool.getByRole("button", { name: "Start checks a now" }).click();
    await until(async () => rows.count(), 1);
    await pool.getByRole("button", { name: "Drop Reviewer" }).click();
    await until(async () => rows.count(), 0);
    expect(asked).toEqual([
      ["/api/machines/queue/start-now", { kind: "script", change: CHANGE.id, id: "a" }],
      ["/api/machines/queue/drop", { kind: "subagent", change: CHANGE.id, id: "b" }],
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
  "a pool that cannot move by itself says so, and so does what waits for a machine",
  async () => {
    const page = await open("/machines", {
      answers: {
        "/api/machines": {
          machines: [{ ...LOCAL_MACHINE, pools: [busy([waiting("a")], { stuck: true })] }],
          unplaced: [waiting("z", { problem: "there is no machine called mac" })],
        } satisfies MachinesResponseDto,
      },
    });
    await page.getByText("It is full and nothing in it works").waitFor({ timeout: budget(10_000) });
    expect(await textOf(page.getByRole("region", { name: "waiting for a machine" }))).toContain(
      "there is no machine called mac",
    );
  },
  60_000,
);

const FAR = {
  "/api/workspaces": {
    workspaces: [
      { id: "default", name: "Home" },
      { id: "far", name: "Far", remote: { url: "https://far.example", workspace: "main" } },
    ],
    platform: "linux",
  } satisfies WorkspacesResponseDto,
};
const farIs = (
  status: RemoteAvailabilitySnapshotDto["availability"][number]["status"],
): Record<string, RemoteAvailabilitySnapshotDto> => ({
  "/api/remotes/availability": {
    instance: "test",
    revision: 1,
    availability: [{ source: "far", status, generation: "g1", revision: 1 }],
  },
});

test.skipIf(!usable)(
  "a linked Corvi's machines are shown after this one's, by their own names, and changed there",
  async () => {
    const page = await open("/machines", {
      answers: {
        ...FAR,
        ...farIs({ _tag: "available" }),
        "/remote/far/api/changes": [],
        "/remote/far/api/terminals": {},
        "/remote/far/api/power": { phase: "disarmed", agents: [] },
        "/remote/far/api/machines": answer(
          {
            ...LOCAL_MACHINE,
            name: "far-desk",
            pools: [poolOf("local", "far-desk", { workspaces: ["main"] })],
          },
          MAC,
        ),
      },
    });
    const theirs = page.getByRole("region", { name: "Machines of Far" });
    const farDesk = theirs.getByRole("region", { name: "machine far-desk" });
    await farDesk.getByText("Used by Far").waitFor({ timeout: budget(10_000) });
    await card(page, "This machine").waitFor();
    expect(await theirs.getByRole("button").count()).toBe(0);
    expect(await theirs.getByRole("spinbutton").count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a linked Corvi that cannot be reached says so, and this one's machines are still shown",
  async () => {
    const page = await open("/machines", {
      answers: {
        ...FAR,
        ...farIs({ _tag: "unavailable", reason: { _tag: "refused", message: "nothing listens there" } }),
      },
    });
    await page
      .getByRole("region", { name: "Machines of Far" })
      .getByText("cannot be reached")
      .waitFor({ timeout: budget(10_000) });
    await card(page, "This machine").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "this machine says whom else it runs sessions for, and stops",
  async () => {
    let worksFor: string | undefined = "https://desk.example";
    const page = await open("/machines", {
      handle: ({ method, path }) => {
        if (path === "/api/worker-service" && method === "DELETE") {
          worksFor = undefined;
          return {};
        }
        return path === "/api/machines"
          ? { ...answer(LOCAL_MACHINE), ...(worksFor === undefined ? {} : { worksFor }) }
          : undefined;
      },
    });
    const line = page.getByText("This machine also runs sessions for https://desk.example");
    await line.waitFor({ timeout: budget(10_000) });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await line.waitFor({ state: "detached", timeout: budget(10_000) });
  },
  60_000,
);

const LINKED: AddableMachinesDto = {
  address: "https://desk.example.ts.net",
  linked: [
    { workspace: "far", name: "mbp", url: "https://mbp.example", added: false },
    {
      workspace: "old",
      name: "Old",
      url: "https://old.example",
      added: false,
      problem: "Its Corvi is older than this one: update it there.",
    },
    { workspace: "nas", name: "nas", url: "https://nas.example", added: true },
  ],
};

test.skipIf(!usable)(
  "a linked machine is added once a workspace is chosen, and none is chosen for you",
  async () => {
    const posted: FakeRequest[] = [];
    const page = await open("/machines", {
      answers: { "/api/workspaces": TWO_WORKSPACES, "/api/machines/addable": LINKED },
      handle: (request) => {
        if (request.method !== "POST" || request.path !== "/api/machines/linked") return undefined;
        posted.push(request);
        return answer(LOCAL_MACHINE, { ...MAC, name: "mbp" });
      },
    });
    await page.getByRole("button", { name: "Add a machine" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a machine" });
    const use = dialog.getByRole("button", { name: "Use mbp" });
    await use.waitFor({ timeout: budget(10_000) });
    const said = await textOf(dialog);
    expect(said).toContain("Its Corvi is older than this one: update it there.");
    expect(said).toContain("Added already.");
    expect(said).not.toMatch(JARGON);
    expect(await dialog.getByRole("button", { name: /^Use / }).count()).toBe(1);
    expect(await dialog.getByRole("checkbox", { checked: true }).count()).toBe(0);
    expect(await use.isDisabled()).toBe(true);
    await dialog.getByRole("checkbox", { name: "Client" }).check();
    await use.click();
    await dialog.waitFor({ state: "hidden", timeout: budget(10_000) });
    // The page is open on this machine's own loopback, which no other machine reaches: the server says
    // which address it has.
    expect(posted.map((one) => one.body)).toEqual([{ linked: "far", workspaces: ["client"] }]);
  },
  60_000,
);

test.skipIf(!usable)(
  "any other machine gets a command, and remote access that is off is turned on from there",
  async () => {
    let reachable = false;
    let machines = answer(LOCAL_MACHINE);
    const calls: unknown[] = [];
    const page = await open("/machines", {
      handle: ({ method, path, body }) => {
        if (path === "/api/machines") return machines;
        if (path === "/api/machines/addable")
          return { linked: [], ...(reachable ? { address: "https://desk.example.ts.net" } : {}) };
        if (path === "/api/settings" && method === "PUT") {
          calls.push((body as { remoteAccess: unknown }).remoteAccess);
          return settings;
        }
        if (path === "/api/tailscale/publish") {
          calls.push("publish");
          reachable = true;
          return { available: true, running: true, publishedUrl: "https://desk.example.ts.net/" };
        }
        if (path === "/api/machines/command") {
          calls.push(body);
          return {
            command: "corvi machine join https://desk.example.ts.net ABCD-EFGH",
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          };
        }
        return undefined;
      },
    });
    await page.getByRole("button", { name: "Add a machine" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a machine" });
    const command = dialog.getByRole("button", { name: "Show the command" });
    await dialog.getByText("remote access is off").waitFor({ timeout: budget(10_000) });
    await dialog.getByRole("checkbox").first().check();
    expect(await command.isDisabled()).toBe(true);
    await dialog.getByRole("button", { name: "Turn on" }).click();
    await until(async () => command.isEnabled(), true);
    await command.click();
    await dialog.getByText("corvi machine join https://desk.example.ts.net ABCD-EFGH").waitFor();
    expect(calls).toEqual([{ enabled: true, port: 4110 }, "publish", { workspaces: ["default"] }]);
    // It is run there: the machine is in the list, and the dialog is done.
    machines = answer(LOCAL_MACHINE, MAC);
    await dialog.waitFor({ state: "hidden", timeout: budget(15_000) });
    await card(page, "mac").waitFor();
  },
  60_000,
);
