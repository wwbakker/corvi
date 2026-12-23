import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import type { HarnessCatalogEntryDto, HarnessCatalogResponseDto } from "@corvi/contracts/harness-profiles";
import { budget, until } from "@corvi/test-support/wait";
import { settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * Settings › Harnesses through the page: every harness the server lists, whether it is installed,
 * turned on and off per scope, and which one is the default as saved. The catalog here answers from
 * the file the page last saved, as the server does (`availability.ts`, pinned in
 * apps/server/test/harnessAvailability.test.ts); what is pinned is how the page shows and writes it.
 */
const { usable, open, fake } = await usePageHarness("harnesses-settings");

const ALPHA = { id: "alpha", name: "Alpha" };

/** The harnesses this fake machine has: pi and Claude Code installed, opencode not. */
const HARNESSES: readonly Omit<HarnessCatalogEntryDto, "default" | "enabled" | "unavailable">[] = [
  {
    id: "pi",
    label: "Pi",
    program: "pi",
    builtinProfile: "builtin:pi",
    efforts: "any",
    resumes: true,
    skills: "corvi",
    installed: true,
    programPath: "/usr/bin/pi",
  },
  {
    id: "claude",
    label: "Claude Code",
    program: "claude",
    builtinProfile: "builtin:claude",
    efforts: ["low"],
    resumes: true,
    skills: "corvi-keeps-own",
    installed: true,
    programPath: "/usr/bin/claude",
  },
  {
    id: "opencode",
    label: "opencode",
    program: "opencode",
    builtinProfile: "builtin:opencode",
    efforts: "none",
    resumes: true,
    skills: "corvi",
    installed: false,
  },
];

/** The catalog for a list of harnesses turned off: the first that can run is the default. */
const catalogFor = (disabled: readonly string[]): HarnessCatalogResponseDto => {
  const runs = (one: (typeof HARNESSES)[number]): boolean => one.installed && !disabled.includes(one.id);
  const first = HARNESSES.find(runs);
  return {
    harnesses: HARNESSES.map((one) => ({
      ...one,
      default: one.id === first?.id,
      enabled: !disabled.includes(one.id),
      ...(runs(one)
        ? {}
        : {
            unavailable: disabled.includes(one.id)
              ? `${one.label} is turned off`
              : `${one.label} is not installed`,
          }),
    })),
    ...(first !== undefined && first.id !== "pi"
      ? { defaultNote: `Pi is turned off in Settings › Harnesses, so ${first.label} is the default` }
      : {}),
  };
};

/** A workspace the file has but the server does not know yet: added, not saved. */
const BETA = { id: "beta", name: "Beta" };

/** The settings page over a file Save keeps, and a catalog read from the file as saved. */
const openHarnesses = async (
  start: Settings = { ...settings.file, workspaces: [ALPHA] },
): Promise<{ page: Page; file: () => Settings }> => {
  let file: Settings = start;
  const view = (): SettingsView => ({
    ...settings,
    file,
    effective: {
      ...settings.effective,
      workspaces: [ALPHA],
      disabledHarnesses: file.disabledHarnesses ?? [],
    },
  });
  const page = await open("/settings#harnesses", {
    handle: (request) => {
      if (request.path === "/api/harnesses") {
        const workspace = request.search.get("workspace");
        // The server refuses a workspace it does not have, as it does.
        if (workspace !== null && workspace !== ALPHA.id) throw new Error(`unknown workspace ${workspace}`);
        const own = (file.workspaces ?? []).find((one) => one.id === workspace)?.settings?.disabledHarnesses;
        return catalogFor(own ?? file.disabledHarnesses ?? []);
      }
      if (request.path !== "/api/settings") return undefined;
      if (request.method === "PUT") file = request.body as Settings;
      return view();
    },
  });
  await page.waitForSelector(".settings-tree");
  return { page, file: () => file };
};

const checkbox = (page: Page, label: string): Locator =>
  page.locator("[aria-label='harnesses']").getByRole("checkbox", { name: label });

const scopeTab = (page: Page, label: string): Locator =>
  page.locator(".settings-detail .tabs.scopes").getByRole("button", { name: label, exact: true });

test.skipIf(!usable)(
  "every harness is listed with where its program is, and turning the default off moves the default on Save",
  async () => {
    const { page, file } = await openHarnesses();
    await checkbox(page, "Pi (default)").waitFor({ timeout: budget(10_000) });
    expect(await page.locator("[aria-label='harnesses']").innerText()).toContain("pi at /usr/bin/pi");
    expect(await page.locator("[aria-label='harnesses']").innerText()).toContain(
      "Not installed: opencode is not on the PATH Corvi's panes get.",
    );
    expect(await checkbox(page, "opencode").isChecked()).toBe(true);
    // A harness that keeps its own skills on says so.
    expect(await page.locator("[aria-label='harnesses']").innerText()).toContain(
      "Gets Corvi's skills; its own stay on whatever a profile says.",
    );

    await checkbox(page, "Pi (default)").uncheck();
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().disabledHarnesses, ["pi"]);
    // Asked again after the save: the default is now the next harness that runs, and says why.
    await checkbox(page, "Claude Code (default)").waitFor({ timeout: budget(10_000) });
    expect(await page.locator("[aria-label='harnesses']").innerText()).toContain(
      "Pi is turned off in Settings › Harnesses, so Claude Code is the default.",
    );
    // Turning the last one back on at this machine drops the key: none off is the default.
    await checkbox(page, "Pi").check();
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().disabledHarnesses, undefined);
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace turns a harness off for itself, and 'use this machine's' takes this machine's list again",
  async () => {
    const { page, file } = await openHarnesses();
    await scopeTab(page, "Alpha").click();
    await checkbox(page, "Claude Code").waitFor({ timeout: budget(10_000) });
    await checkbox(page, "Claude Code").uncheck();
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().workspaces?.[0]?.settings?.disabledHarnesses, ["claude"]);
    // this machine is untouched: the workspace's list replaces it only there.
    expect(file().disabledHarnesses).toBeUndefined();
    expect(
      fake().requests.some(
        (request) => request.path === "/api/harnesses" && request.search.get("workspace") === "alpha",
      ),
    ).toBe(true);

    await page.getByRole("button", { name: "use this machine's" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().workspaces?.[0]?.settings?.disabledHarnesses, undefined);
    expect(await checkbox(page, "Claude Code").isChecked()).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "a workspace not saved yet shows this machine's harnesses, and asks about none of its own",
  async () => {
    const { page } = await openHarnesses({
      ...settings.file,
      disabledHarnesses: ["claude"],
      workspaces: [ALPHA, BETA],
    });
    await scopeTab(page, "Beta").click();
    // this machine's list, inherited: Claude Code is off here too until the workspace says otherwise.
    await checkbox(page, "Claude Code").waitFor({ timeout: budget(10_000) });
    expect(await checkbox(page, "Claude Code").isChecked()).toBe(false);
    expect(await checkbox(page, "Pi (default)").isChecked()).toBe(true);
    expect(
      fake().requests.some(
        (request) => request.path === "/api/harnesses" && request.search.get("workspace") === BETA.id,
      ),
    ).toBe(false);
  },
  60_000,
);

test.skipIf(!usable)(
  "a hand-edited list is read as the server reads it: a padded id is off, and Save writes it clean",
  async () => {
    const { page, file } = await openHarnesses({
      ...settings.file,
      disabledHarnesses: [" claude ", " "],
      workspaces: [ALPHA],
    });
    await checkbox(page, "Claude Code").waitFor({ timeout: budget(10_000) });
    expect(await checkbox(page, "Claude Code").isChecked()).toBe(false);
    await checkbox(page, "Claude Code").check();
    await checkbox(page, "Claude Code").uncheck();
    await page.getByRole("button", { name: "Save" }).click();
    await until(async () => file().disabledHarnesses, ["claude"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "Harness profile defaults on a workspace not saved yet offers this machine's profiles, and asks about none of its own",
  async () => {
    const view = { ...settings, file: { ...settings.file, workspaces: [ALPHA, BETA] } };
    view.effective = { ...settings.effective, workspaces: [ALPHA] };
    const page = await open("/settings#harness-defaults", {
      handle: (request) => {
        if (request.path === "/api/harness-profiles") {
          // The server refuses a workspace it does not have, as it does.
          const workspace = request.search.get("workspace");
          if (workspace !== null && workspace !== ALPHA.id) throw new Error(`unknown workspace ${workspace}`);
          return undefined;
        }
        return request.path === "/api/settings" ? view : undefined;
      },
    });
    await page.waitForSelector(".settings-tree");
    const asked = (): number =>
      fake().requests.filter((request) => request.path === "/api/harness-profiles").length;
    await page
      .getByLabel("Shell panes")
      .locator("option", { hasText: "Bare Pi" })
      .waitFor({ state: "attached", timeout: budget(10_000) });
    const before = asked();
    await scopeTab(page, "Beta").click();
    // Beta's own answer, not this machine's left over: the section asks again when the scope changes.
    await until(async () => asked() > before, true);
    // The request is counted when it arrives, before it is answered: wait for the answer, which
    // turns both selects on (a workspace the server refused would leave them off).
    // The section may ask more than once while the scope settles; both selects end up on.
    const shell = page.getByLabel("Shell panes");
    const subagents = page.getByLabel("New subagents");
    await until(async () => !(await shell.isDisabled()) && !(await subagents.isDisabled()), true);
    // The select turns on before its options are in when an answer lands between two asks: wait for
    // this machine's profiles, as above, rather than count them at once.
    await shell
      .locator("option", { hasText: "Bare Pi" })
      .waitFor({ state: "attached", timeout: budget(10_000) });
    expect(
      fake().requests.some(
        (request) => request.path === "/api/harness-profiles" && request.search.get("workspace") === BETA.id,
      ),
    ).toBe(false);
  },
  60_000,
);
