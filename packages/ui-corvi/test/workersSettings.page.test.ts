import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import type { BuiltImageDto, ContainerProfileChoiceDto, WorkerInfoDto } from "@corvi/contracts/runners";
import { budget, until } from "@corvi/test-support/wait";
import { DEFAULT_CONTAINER_CHOICE, LOCAL_WORKER_INFO, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Settings › Workers through the page: the workers as the server lists them, where a scope's
 * terminals run, with the container profile files there are, and the values of the variables those
 * profiles name, which the page is never shown. What a
 * placement does with them is the server's (`packages/terminals/test/placement.test.ts`,
 * `apps/server/test/containerWindow.test.ts`); what is pinned here is what the page shows and writes.
 */
const { usable, open } = await usePageHarness("workers-settings");

const MASK = "********";

const NODE_CHOICE: ContainerProfileChoiceDto = {
  reference: "node",
  key: "workspace:node",
  label: "Node with Bun",
  source: "workspace",
  names: ["node", "workspace:node"],
};

const openWorkers = async (
  start: Settings,
  workers: readonly WorkerInfoDto[] = [LOCAL_WORKER_INFO],
  containers: readonly ContainerProfileChoiceDto[] = [DEFAULT_CONTAINER_CHOICE, NODE_CHOICE],
): Promise<{ page: Page; file: () => Settings; section: Locator }> => {
  let file: Settings = start;
  const view = (): SettingsView => ({
    ...settings,
    file,
    effective: {
      ...settings.effective,
      runner: file.runner ?? {},
      containerVariables: file.containerVariables ?? {},
    },
  });
  const page = await open("/settings#workers", {
    answers: {
      "/api/workers": { workers },
      "/api/container-profiles": {
        containers,
      },
    },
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
  "a profile file is chosen by its label as where terminals run, and Save writes its reference",
  async () => {
    const { page, file, section } = await openWorkers(settings.file);
    await section.getByRole("combobox", { name: "backend" }).selectOption("container");
    const picker = section.getByRole("combobox", { name: "container profile" });
    expect(await picker.locator("option").allInnerTexts()).toEqual([
      "default (Corvi's own)",
      "Corvi's own (Node, git, the agent programs)",
      "Node with Bun",
    ]);
    await picker.selectOption({ label: "Node with Bun" });
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().runner, { backend: "container", container: "node" });

    // Back to the default: the key goes away, so the file stays a page of decisions.
    await section.getByRole("combobox", { name: "backend" }).selectOption("");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().runner, undefined);

    // Profiles are files: the page goes to where they are made, and asks first while an edit is
    // unsaved, as every way out of the page does.
    await section.getByRole("combobox", { name: "backend" }).selectOption("container");
    await section.getByRole("button", { name: "Configuration view" }).click();
    const asked = page.locator("dialog[open]", { hasText: "Unsaved settings" });
    await asked.waitFor({ timeout: budget(10_000) });
    await asked.getByRole("button", { name: "Discard and leave" }).click();
    await until(async () => new URL(page.url()).pathname, "/configuration");
  },
  60_000,
);

test.skipIf(!usable)(
  "a profile stored by its key is shown as its file, and one no file answers says so",
  async () => {
    const { section } = await openWorkers({
      ...settings.file,
      runner: { backend: "container", container: "workspace:node" },
    });
    const picker = section.getByRole("combobox", { name: "container profile" });
    await until(async () => picker.locator("option:checked").innerText(), "Node with Bun");
    expect(await picker.locator("option").allInnerTexts()).not.toContain("workspace:node (no such profile)");

    // A bare name whose file is offered by key only (its name is off or ambiguous there) is not that
    // file.
    const shadowed = await openWorkers(
      { ...settings.file, runner: { backend: "container", container: "default" } },
      [LOCAL_WORKER_INFO],
      [
        { ...DEFAULT_CONTAINER_CHOICE, reference: "builtin:default", names: ["builtin:default"] },
        NODE_CHOICE,
      ],
    );
    const shadowedPicker = shadowed.section.getByRole("combobox", { name: "container profile" });
    await until(
      async () => shadowedPicker.locator("option:checked").innerText(),
      "default (no such profile)",
    );

    const gone = await openWorkers({ ...settings.file, runner: { backend: "container", container: "rust" } });
    const gonePicker = gone.section.getByRole("combobox", { name: "container profile" });
    await until(async () => gonePicker.locator("option:checked").innerText(), "rust (no such profile)");
  },
  60_000,
);

test.skipIf(!usable)(
  "a stored variable reads as a mask the page hands back, and a typed one is written",
  async () => {
    const { page, file, section } = await openWorkers({
      ...settings.file,
      containerVariables: { NPM_TOKEN: MASK },
    });
    const variables = section.getByRole("group", { name: "Container variables" });
    const stored = variables.getByLabel("NPM_TOKEN value");
    await stored.waitFor({ timeout: budget(10_000) });
    // Drawn as a password, and never anything but the mask.
    expect(await stored.getAttribute("type")).toBe("password");
    expect(await stored.inputValue()).toBe(MASK);

    await variables.getByRole("button", { name: "+ add a variable" }).click();
    await variables.getByRole("textbox", { name: "variable name" }).last().fill("NODE_ENV");
    await variables.getByLabel("NODE_ENV value").fill("test");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().containerVariables, { NPM_TOKEN: MASK, NODE_ENV: "test" });
  },
  60_000,
);

test.skipIf(!usable)(
  "the built images say which profile builds each, and the unused ones are removed when asked",
  async () => {
    let images: BuiltImageDto[] = [
      {
        tag: "corvi-environment:aaaa",
        size: "1.2GB",
        created: "2026-12-20",
        inUse: false,
        profiles: [{ key: "workspace:containers/node", label: "Node with Bun" }],
      },
      { tag: "corvi-environment:bbbb", size: "900MB", created: "2026-12-01", inUse: false, profiles: [] },
      { tag: "corvi-environment:cccc", size: "800MB", created: "2026-11-01", inUse: true, profiles: [] },
    ];
    const page = await open("/settings#workers", {
      answers: { "/api/workers": { workers: [LOCAL_WORKER_INFO] } },
      handle: (request) => {
        if (request.path === "/api/workers/images") return { images };
        if (request.path === "/api/workers/images/remove" && request.method === "POST") {
          const { tag } = request.body as { tag: string };
          if (images.find((image) => image.tag === tag)?.inUse === true)
            return Response.json({ error: "close its sessions first" }, { status: 400 });
          images = images.filter((image) => image.tag !== tag);
          return { removed: [tag], failed: [] };
        }
        if (request.path === "/api/workers/images/remove-unused" && request.method === "POST") {
          images = images.filter((image) => image.tag !== "corvi-environment:bbbb");
          return { removed: ["corvi-environment:bbbb"], failed: [] };
        }
        return undefined;
      },
    });
    const list = page.getByRole("list", { name: "built images" });
    await list
      .getByRole("listitem")
      .first()
      .waitFor({ timeout: budget(10_000) });
    const rows = (await list.getByRole("listitem").allInnerTexts()).map((row) => row.replace(/\s+/g, " "));
    expect(rows[0]).toContain("Node with Bun");
    expect(rows[1]).toContain("no profile builds it now");
    expect(rows[2]).toContain("a container was made from it");
    // Only the one no profile builds and no container uses counts as unused.
    const remove = page.getByRole("button", { name: "Remove unused (1)" });
    await remove.click();
    await page
      .getByRole("status")
      .filter({ hasText: "Removed 1 image." })
      .waitFor({ timeout: budget(10_000) });
    await until(async () => list.getByRole("listitem").count(), 2);
    expect(await page.getByRole("button", { name: "Remove unused (0)" }).isDisabled()).toBe(true);
    // One a profile builds can go too, to be built again; one a container was made from cannot.
    expect(await page.getByRole("button", { name: "Remove corvi-environment:cccc" }).count()).toBe(0);
    // Unless a container was started since the page read the list: the refusal is said, and the list
    // is as it is now.
    const removeNode = page.getByRole("button", { name: "Remove corvi-environment:aaaa" });
    images = images.map((image) => ({ ...image, inUse: true }));
    await removeNode.click();
    await page
      .getByText("close its sessions first")
      .first()
      .waitFor({ timeout: budget(10_000) });
    await until(async () => removeNode.count(), 0);
    images = images.map((image) => ({ ...image, inUse: image.tag !== "corvi-environment:aaaa" }));
    await page.reload();
    await removeNode.click();
    await until(async () => list.getByRole("listitem").count(), 1);
  },
  60_000,
);

test.skipIf(!usable)(
  "a stopped worker's images are asked for by a click, which starts it",
  async () => {
    const page = await open("/settings#workers", {
      answers: { "/api/workers": { workers: [LOCAL_WORKER_INFO] } },
      handle: (request) => {
        if (request.path !== "/api/workers/images") return undefined;
        return request.method === "POST"
          ? {
              images: [
                {
                  tag: "corvi-environment:aaaa",
                  size: "1.2GB",
                  created: "2026-12-20",
                  inUse: false,
                  profiles: [{ key: "workspace:containers/node", label: "Node with Bun" }],
                },
              ],
            }
          : {
              images: [],
              problem: "The local worker has not started yet, so it has not been asked.",
              stopped: true,
            };
      },
    });
    const start = page.getByRole("button", { name: "Start the worker" });
    await start.waitFor({ timeout: budget(10_000) });
    await start.click();
    const rows = page.getByRole("list", { name: "built images" }).getByRole("listitem");
    await rows.first().waitFor({ timeout: budget(10_000) });
    expect(await rows.first().innerText()).toContain("Node with Bun");
    expect(await start.count()).toBe(0);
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
  "a variable's name typed through one that exists keeps both variables, and says the name is taken",
  async () => {
    const { page, file, section } = await openWorkers({
      ...settings.file,
      containerVariables: { NODE_ENV: "test", RUST_LOG: "info" },
    });
    const variables = section.getByRole("group", { name: "Container variables" });
    // By its place: its name is what changes.
    const name = variables.getByRole("textbox", { name: "variable name" }).nth(1);
    await name.waitFor({ timeout: budget(10_000) });
    // Typed a key at a time, as a person does: "NODE_ENV" is on the way to "NODE_ENV_2".
    await name.fill("");
    await name.pressSequentially("NODE_ENV");
    expect(await variables.innerText()).toContain("Another one is called NODE_ENV.");
    // Both are still there: the row kept the name it had.
    expect(await variables.getByRole("textbox", { name: "variable name" }).count()).toBe(2);
    await name.pressSequentially("_2");
    expect(await variables.innerText()).not.toContain("Another one is called");
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().containerVariables, { NODE_ENV: "test", NODE_ENV_2: "info" });
  },
  60_000,
);
