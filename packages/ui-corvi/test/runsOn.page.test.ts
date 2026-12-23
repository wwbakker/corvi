import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { MachinesResponseDto } from "@corvi/contracts/machines";
import type { ContainerProfileChoiceDto } from "@corvi/contracts/runners";
import { WorkerId } from "@corvi/contracts/runners";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import { budget, until } from "@corvi/test-support/wait";
import { DEFAULT_CONTAINER_CHOICE, LOCAL_MACHINE, poolOf, settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Settings › Runs on: the machines and pools of a scope, in order, and whether its sessions run in a
 * container. What a placement does with them is the server's (`packages/terminals/test/placement.test.ts`);
 * what is pinned here is what the page shows and writes.
 */
const { usable, open } = await usePageHarness("runs-on");

const NODE_CHOICE: ContainerProfileChoiceDto = {
  reference: "node",
  key: "workspace:node",
  label: "Node with Bun",
  source: "workspace",
  names: ["node", "workspace:node"],
};
const MACHINES: MachinesResponseDto = {
  machines: [
    LOCAL_MACHINE,
    {
      ...LOCAL_MACHINE,
      id: WorkerId.make("7f0c"),
      name: "mac",
      local: false,
      pools: [poolOf("7f0c", "agents"), poolOf("7f0c", "heavy")],
    },
  ],
  unplaced: [],
};

const openRunsOn = async (
  start: Settings,
  containers: readonly ContainerProfileChoiceDto[] = [DEFAULT_CONTAINER_CHOICE, NODE_CHOICE],
): Promise<{ page: Page; file: () => Settings; section: Locator }> => {
  let file: Settings = start;
  const view = (): SettingsView => ({
    ...settings,
    file,
    effective: {
      ...settings.effective,
      runner: file.runner ?? {},
      runsOn: file.runsOn ?? ["local"],
    },
  });
  const page = await open("/settings#runs-on", {
    answers: { "/api/machines": MACHINES, "/api/container-profiles": { containers } },
    handle: (request) => {
      if (request.path !== "/api/settings") return undefined;
      if (request.method === "PUT") file = request.body as Settings;
      return view();
    },
  });
  const section = page.locator(".form[aria-label='runs on']");
  await section.waitFor({ timeout: budget(10_000) });
  return { page, file: () => file, section };
};
const rows = async (section: Locator): Promise<string[]> =>
  (
    await section
      .getByRole("list", { name: "machines it runs on" })
      .locator("li > span:first-child")
      .allInnerTexts()
  ).map((text) => text.trim());
const save = (page: Page): Promise<void> => page.getByRole("button", { name: "Save" }).click();

test.skipIf(!usable)(
  "machines and pools are added, ordered and removed, and Save writes the list",
  async () => {
    const { page, file, section } = await openRunsOn(settings.file);
    await until(async () => rows(section), ["This machine"]);
    const add = section.getByRole("combobox", { name: "add a machine or pool" });
    expect(await add.locator("option").allInnerTexts()).toEqual(["+ add…", "mac/agents", "mac/heavy"]);
    await add.selectOption({ label: "mac/heavy" });
    await add.selectOption({ label: "mac/agents" });
    await section.getByRole("button", { name: "Move mac/heavy up" }).click();
    expect(await rows(section)).toEqual(["mac/heavy", "This machine", "mac/agents"]);
    await section.getByRole("textbox", { name: "Keep an agent's place, in seconds" }).fill("30");
    await save(page);
    // A machine's first pool is stored as the machine.
    await until(async () => file().runsOn, ["7f0c/heavy", "local", "7f0c"]);
    expect(file().poolCooldownSeconds).toBe(30);

    for (const name of ["mac/heavy", "This machine", "mac/agents"])
      await section.getByRole("button", { name: `Remove ${name}` }).click();
    await section.getByText("No machine: nothing can start here.").waitFor();
    await save(page);
    await until(async () => file().runsOn, []);
    const said = await page.locator(".settings-detail").innerText();
    expect(said).not.toMatch(/\b(workers?|hosts?|backends?|targets?|global)\b/i);
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace has this machine's list until it has its own, and can go back to it",
  async () => {
    const { page, file, section } = await openRunsOn({
      ...settings.file,
      // A name, and one that was removed: each is shown as what it says, and kept.
      runsOn: ["mac/heavy", "gone"],
      workspaces: [{ id: "client", name: "Client" }],
    });
    await page.locator(".tabs.scopes").getByRole("button", { name: "Client", exact: true }).click();
    await section.getByText("inherited from this machine").waitFor({ timeout: budget(10_000) });
    await until(async () => rows(section), ["mac/heavy", "gone (not there any more)"]);
    await section.getByRole("combobox", { name: "add a machine or pool" }).selectOption("local");
    await save(page);
    await until(async () => file().workspaces?.[0]?.settings?.runsOn, ["mac/heavy", "gone", "local"]);
    expect(file().runsOn).toEqual(["mac/heavy", "gone"]);
    await section.getByRole("button", { name: "use this machine's" }).click();
    await save(page);
    await until(async () => file().workspaces?.[0]?.settings?.runsOn, undefined);
  },
  60_000,
);

test.skipIf(!usable)(
  "a profile file is chosen by its label, and Save writes its reference",
  async () => {
    const { page, file, section } = await openRunsOn(settings.file);
    const where = section.getByRole("combobox", { name: "directly or in a container" });
    await where.selectOption("container");
    const picker = section.getByRole("combobox", { name: "container profile" });
    expect(await picker.locator("option").allInnerTexts()).toEqual([
      "default (Corvi's own)",
      "Corvi's own (Node, git, the agent programs)",
      "Node with Bun",
    ]);
    await picker.selectOption({ label: "Node with Bun" });
    await save(page);
    await until(async () => file().runner, { backend: "container", container: "node" });

    // Back to the default: the key goes away, so the file stays a page of decisions.
    await where.selectOption("");
    await save(page);
    await until(async () => file().runner, undefined);

    // Profiles are files: the page goes to where they are made, and asks first while an edit is
    // unsaved, as every way out of the page does.
    await where.selectOption("container");
    await section.getByRole("button", { name: "Container profiles" }).click();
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
    const pickedIn = async (
      container: string,
      containers?: readonly ContainerProfileChoiceDto[],
    ): Promise<{ readonly picked: () => Promise<string>; readonly options: () => Promise<string[]> }> => {
      const { section } = await openRunsOn(
        { ...settings.file, runner: { backend: "container", container } },
        containers,
      );
      const picker = section.getByRole("combobox", { name: "container profile" });
      return {
        picked: () => picker.locator("option:checked").innerText(),
        options: () => picker.locator("option").allInnerTexts(),
      };
    };
    const byKey = await pickedIn("workspace:node");
    await until(byKey.picked, "Node with Bun");
    expect(await byKey.options()).not.toContain("workspace:node (no such profile)");
    // A bare name whose file is offered by key only (its name is off or ambiguous there) is not that
    // file.
    const shadowed = await pickedIn("default", [
      { ...DEFAULT_CONTAINER_CHOICE, reference: "builtin:default", names: ["builtin:default"] },
      NODE_CHOICE,
    ]);
    await until(shadowed.picked, "default (no such profile)");
    await until((await pickedIn("rust")).picked, "rust (no such profile)");
  },
  60_000,
);
