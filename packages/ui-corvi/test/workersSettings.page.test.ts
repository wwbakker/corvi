import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import type { WorkerInfoDto } from "@corvi/contracts/runners";
import { budget, until } from "@corvi/test-support/wait";
import { LOCAL_WORKER_INFO, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Settings › Workers through the page: the workers as the server lists them, where a scope's
 * terminals run, and the container profiles, whose variables the page is never shown. What a
 * placement does with them is the server's (`packages/terminals/test/placement.test.ts`,
 * `apps/server/test/containerWindow.test.ts`); what is pinned here is what the page shows and writes.
 */
const { usable, open } = await usePageHarness("workers-settings");

const MASK = "********";

const openWorkers = async (
  start: Settings,
  workers: readonly WorkerInfoDto[] = [LOCAL_WORKER_INFO],
): Promise<{ page: Page; file: () => Settings; section: Locator }> => {
  let file: Settings = start;
  const view = (): SettingsView => ({
    ...settings,
    file,
    effective: { ...settings.effective, runner: file.runner ?? {}, containers: file.containers ?? {} },
  });
  const page = await open("/settings#workers", {
    answers: { "/api/workers": { workers } },
    handle: (request) => {
      if (request.path !== "/api/settings") return undefined;
      if (request.method === "PUT") file = request.body as Settings;
      return view();
    },
  });
  const section = page.locator("[aria-label='workers']");
  await section.waitFor({ timeout: budget(10_000) });
  return { page, file: () => file, section };
};

test.skipIf(!usable)(
  "the workers are listed with what each has, and a machine without a runtime says what that means",
  async () => {
    const { section } = await openWorkers(settings.file);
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
    const { section } = await openWorkers(settings.file, [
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

test.skipIf(!usable)(
  "a profile is added and chosen as where terminals run, and Save writes both",
  async () => {
    const { page, file, section } = await openWorkers(settings.file);
    await section.getByRole("button", { name: "+ add a profile" }).click();
    const profile = section.getByRole("group", { name: "container profile profile" });
    await profile.getByRole("textbox", { name: "profile name" }).fill("node");
    const named = section.getByRole("group", { name: "container profile node" });
    await named.getByRole("combobox", { name: "made from" }).selectOption("image");
    await named.getByRole("textbox", { name: "image" }).fill("node:24");

    await section.getByRole("combobox", { name: "backend" }).selectOption("container");
    await section.getByRole("combobox", { name: "container profile" }).selectOption("node");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().containers, { node: { image: "node:24" } });
    expect(file().runner).toEqual({ backend: "container", container: "node" });

    // Back to the default: the key goes away, so the file stays a page of decisions.
    await section.getByRole("combobox", { name: "backend" }).selectOption("");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().runner, undefined);
  },
  60_000,
);

test.skipIf(!usable)(
  "a stored variable reads as a mask the page hands back, and a typed one is written",
  async () => {
    const { page, file, section } = await openWorkers({
      ...settings.file,
      containers: { node: { image: "node:24", env: { NPM_TOKEN: MASK } } },
    });
    const profile = section.getByRole("group", { name: "container profile node" });
    const stored = profile.getByLabel("NPM_TOKEN value");
    await stored.waitFor({ timeout: budget(10_000) });
    // Drawn as a password, and never anything but the mask.
    expect(await stored.getAttribute("type")).toBe("password");
    expect(await stored.inputValue()).toBe(MASK);

    await profile.getByRole("button", { name: "+ add" }).last().click();
    await profile.getByRole("textbox", { name: "variable name" }).last().fill("NODE_ENV");
    await profile.getByLabel("NODE_ENV value").fill("test");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().containers?.node?.env, { NPM_TOKEN: MASK, NODE_ENV: "test" });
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
  "adding a worker shows the commands for the other machine, with a code made for a worker",
  async () => {
    const asked: unknown[] = [];
    const page = await open("/settings#workers", {
      answers: { "/api/workers": { workers: [LOCAL_WORKER_INFO] }, "/api/settings": settings },
      handle: (request) => {
        if (request.path !== "/api/devices/pairing-codes") return undefined;
        asked.push(request.body);
        return { code: "ABCD-EFGH", expiresAt: new Date(Date.now() + 300_000).toISOString() };
      },
    });
    const section = page.locator("[aria-label='workers']");
    await section.getByRole("button", { name: "Add a worker" }).click();
    const commands = section.locator("[aria-label='add a worker'] pre");
    await commands.waitFor({ timeout: budget(10_000) });
    const said = await commands.innerText();
    expect(said).toContain("bun run worker pair http://");
    expect(said).toContain(" ABCD-EFGH");
    expect(said).toContain("bun run worker start");
    // The code is one for a worker: it pairs nothing that may use the rest of the API.
    expect(asked).toEqual([{ role: "worker" }]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a worker that is away with a change's checkouts can be given up or revoked, each after saying what is lost",
  async () => {
    const calls: string[] = [];
    const page = await open("/settings#workers", {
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
    const mac = page
      .locator("[aria-label='workers']")
      .getByRole("list", { name: "worker list" })
      .getByRole("listitem")
      .nth(1);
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
  "a profile's name typed through one that exists keeps both profiles, and says the name is taken",
  async () => {
    const { page, file, section } = await openWorkers({
      ...settings.file,
      containers: { node: { image: "node:24" }, rust: { image: "rust:1" } },
    });
    // By its place: its name is what changes.
    const rust = section.getByRole("group", { name: /^container profile/ }).nth(1);
    const name = rust.getByRole("textbox", { name: "profile name" });
    // Typed a key at a time, as a person does: "node" is on the way to "node-20".
    await name.fill("");
    await name.pressSequentially("node");
    expect(await rust.innerText()).toContain("Another one is called node.");
    // Both are still there: the row kept the name it had.
    expect(await section.getByRole("group", { name: /^container profile/ }).count()).toBe(2);
    await name.pressSequentially("-20");
    const renamed = section.getByRole("group", { name: "container profile node-20" });
    await renamed.waitFor({ timeout: budget(10_000) });
    expect(await renamed.innerText()).not.toContain("Another one is called");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().containers, {
      node: { image: "node:24" },
      "node-20": { image: "rust:1" },
    });
  },
  60_000,
);
