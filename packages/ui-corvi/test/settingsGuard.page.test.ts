import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { Settings, SettingsView } from "@corvi/contracts/settings-view";
import { budget, until } from "@corvi/test-support/wait";
import { settings } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeHandler } from "./page/server.ts";

/**
 * Leaving the settings page with unsaved edits, by a click and by Back, and a save that fails on the
 * way out; what is typed while a save is on its way; and the one setting the page itself obeys everywhere, the right-click menu. The fake keeps
 * the file Save writes. The server's half is pinned in `apps/server/test/settings.test.ts`, and one
 * write through the real file in `tests/integration/e2e/pages.test.ts`.
 */
const { usable, open } = await usePageHarness("settings-guard");

/** The settings file as the fake keeps it: Save writes it, and a test may write it too. */
const fakeSettings = (): {
  readonly handle: FakeHandler;
  readonly file: () => Settings;
  readonly write: (next: Settings) => void;
} => {
  let file: Settings = settings.file;
  return {
    file: () => file,
    write: (next) => {
      file = next;
    },
    handle: (request) => {
      if (request.path !== "/api/settings") return undefined;
      if (request.method === "PUT") file = request.body as Settings;
      const effective = { ...settings.effective, contextMenu: file.contextMenu ?? true };
      return { ...settings, file, effective } satisfies SettingsView;
    },
  };
};

/** The settings page over a file Save keeps. `refuse` answers the saves instead. */
const openSettings = async (
  refuse?: () => Response,
): Promise<{ readonly page: Page; readonly file: () => Settings }> => {
  const store = fakeSettings();
  const page = await open("/settings", {
    handle: (request) =>
      refuse !== undefined && request.method === "PUT" && request.path === "/api/settings"
        ? refuse()
        : store.handle(request),
  });
  await page.waitForSelector(".settings-tree");
  return { page, file: store.file };
};

/** The settings tree's row for one section, by its label. */
const settingsNode = (page: Page, label: string): Locator =>
  page.locator(".settings-tree").getByRole("button", { name: label, exact: true });

/** Make one unsaved edit on the open settings page: the Jira transition, filled and not saved. */
const editField = async (page: Page, value: string): Promise<void> => {
  await settingsNode(page, "Jira").click();
  await page.getByLabel("Transition on completing one").fill(value);
};

test.skipIf(!usable)(
  "leaving settings with unsaved edits asks first",
  async () => {
    // The draft is the page's until Save, so leaving would take it with it — unless the question
    // is answered first (docs/manual/configuration.md). Stay keeps the edit where it is, Discard
    // leaves without writing it, Save and leave writes it on the way out.
    const { page, file } = await openSettings();
    const before = file();

    // The prompt by its own words: the directory fields keep their pickers in the DOM, closed.
    const prompt = page.locator("dialog", { hasText: "Unsaved settings" });
    await editField(page, "typed and left behind");

    // Stay: asked, and nothing else happens.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    expect(new URL(page.url()).pathname).toBe("/settings");
    await page.getByRole("button", { name: "Stay", exact: true }).click();
    await prompt.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/settings");
    expect(await page.getByLabel("Transition on completing one").inputValue()).toBe("typed and left behind");

    // Discard and leave: the overview shows, and the file never saw the edit.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Discard and leave", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    await page.locator(".change-card").first().waitFor();
    expect(file()).toEqual(before);

    // Save and leave: the same question, and the edit is written on the way out.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.waitForSelector(".settings-tree");
    await editField(page, "saved past the guard");
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await prompt.waitFor();
    await page.getByRole("button", { name: "Save and leave", exact: true }).click();
    await page.waitForFunction(() => location.pathname === "/");
    await page.locator(".change-card").first().waitFor();
    expect(file().extensionSettings?.["jira"]?.["doneTransition"]).toBe("saved past the guard");
  },
  60_000,
);

test.skipIf(!usable)(
  "what is typed while a save is on its way stays, unsaved, and the next save writes it",
  async () => {
    const store = fakeSettings();
    const sent = Promise.withResolvers<void>();
    const landing = Promise.withResolvers<void>();
    const page = await open("/settings", {
      handle: async (request) => {
        if (request.method === "PUT" && request.path === "/api/settings") {
          sent.resolve();
          await landing.promise;
        }
        return store.handle(request);
      },
    });
    await page.waitForSelector(".settings-tree");
    const field = page.getByLabel("Transition on completing one");
    const save = page.getByRole("button", { name: "Save", exact: true });
    const onDisk = (): unknown => store.file().extensionSettings?.["jira"]?.["doneTransition"];
    await editField(page, "first");
    await save.click();
    await sent.promise;
    await field.fill("second");
    landing.resolve();
    // The button is back once the answer is in.
    await save.and(page.locator(":enabled")).waitFor({ timeout: budget(10_000) });
    expect(onDisk()).toBe("first");
    expect(await field.inputValue()).toBe("second");
    expect(await page.locator(".hint.saved").count()).toBe(0);

    await save.click();
    await page.locator(".hint.saved").waitFor({ timeout: budget(10_000) });
    expect(onDisk()).toBe("second");
  },
  60_000,
);

test.skipIf(!usable)(
  "the guard holds Back too, and leaves the history usable",
  async () => {
    // Back is the likeliest accidental exit, so it gets the same question — with the settings URL
    // put back while the answer is pending, so the address bar and the page never disagree. After
    // answering, Back and Forward still walk the history in both directions: the guard's restore
    // strands no entry.
    const { page } = await openSettings();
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
  60_000,
);

test.skipIf(!usable)(
  "a save that fails keeps you there with the draft",
  async () => {
    // Save and leave runs the page's own save, so its failure is the page's own: the dialog
    // closes, the error banner explains, and the draft is still there to retry or to leave.
    const { page } = await openSettings(() => Response.json({ error: "the disk is full" }, { status: 500 }));
    await editField(page, "kept when the save fails");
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
  60_000,
);

test.skipIf(!usable)(
  "the right-click menu follows the setting",
  async () => {
    // Two worlds, one setting (docs/manual/interface.md). The host draws the menu in the
    // app — Electron has none of Chromium's own — and here the page is what can be checked: with the
    // setting off, a right-click the page does not handle is cancelled, which is what "no menu" means
    // in a browser and what keeps the click from reaching the host at all.
    const settings = fakeSettings();
    const page = await open(`/changes/${CHANGE.id}`, { handle: settings.handle });
    const rightClick = (): Promise<boolean> =>
      page.evaluate(() => {
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
        return event.defaultPrevented;
      });

    // Shown is the default: the page leaves the menu to the browser.
    await page.waitForSelector(".change-bar");
    expect(await rightClick()).toBe(false);

    // Turned off, the page cancels it — after the setting has arrived, which is a fetch behind the
    // first paint.
    settings.write({ ...settings.file(), contextMenu: false });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".change-bar");
    await until(rightClick, true, budget(5_000), 50);
  },
  60_000,
);
