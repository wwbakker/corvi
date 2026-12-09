import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type {
  BranchesDto,
  CardInfoDto,
  DirectoryListingDto,
  RecentRepositoriesDto,
} from "@corvi/contracts/api";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE } from "./page/server.ts";

/**
 * The repository browser as a keyboard drives it: it opens in the filter with a row selected, the
 * arrows walk the list and wrap, Enter goes in, Alt+↑ comes back out, and Shift+Enter presses the
 * row's Add. What the server answers for a listing is pinned in `apps/server/test/repos*.test.ts`;
 * this is the way through the dialog, which is where the keys live. The fake lists three
 * directories, two of them repositories, and the change has none yet, so every row has something
 * to offer.
 */
const { usable, open } = await usePageHarness("repo-browser");

const REPOS = "/home/me/repos";

/** Each directory the browser can open: `plain` is browsable and empty, and not addable. */
const listings: Record<string, DirectoryListingDto> = {
  [REPOS]: {
    path: REPOS,
    entries: [
      { path: `${REPOS}/alpha`, name: "alpha", isRepo: true },
      { path: `${REPOS}/beta`, name: "beta", isRepo: true },
      { path: `${REPOS}/plain`, name: "plain", isRepo: false },
    ],
  },
  [`${REPOS}/plain`]: { path: `${REPOS}/plain`, entries: [] },
  [`${REPOS}/alpha`]: { path: `${REPOS}/alpha`, entries: [] },
  [`${REPOS}/beta`]: { path: `${REPOS}/beta`, entries: [] },
};

/** The repositories recent changes used, as the server answers them: one in the listing, two
 * elsewhere — the strip is how those are reached without walking there. Three, so the chord can be
 * pressed from each place in the browser it is promised from. */
const recent: RecentRepositoriesDto["entries"] = [
  { path: "/work/gamma", name: "gamma", isRepo: true },
  { path: `${REPOS}/alpha`, name: "alpha", isRepo: true },
  { path: "/work/delta", name: "delta", isRepo: true },
];

/** The change's dashboard with the Local changes card, whose Edit opens the browser. */
const openDashboard = async (
  /** What the recent strip is answered, per request: a Response body can be read only once. */
  recentAnswer: () => RecentRepositoriesDto | Response = () => ({ entries: recent }),
): Promise<Page> => {
  const page = await open(`/changes/${CHANGE.id}/dashboard`, {
    answers: {
      [`/api/changes/${CHANGE.id}/cards`]: [
        { name: "git", title: "Local changes", perRepo: true, column: "right", editable: true },
      ] satisfies CardInfoDto[],
    },
    handle: (request) =>
      request.path === "/api/repos"
        ? listings[request.search.get("path") ?? REPOS]
        : request.path === "/api/repos/recent"
          ? recentAnswer()
          : request.path === "/api/repos/branches"
            ? ({ branches: ["main"], default: "main" } satisfies BranchesDto)
            : undefined,
  });
  return page;
};

/** The dialog's own pane: the listing on the left, the chosen repositories on the right. */
const listing = (page: Page): Locator => page.locator("dialog[open] .browser .listing");
const filter = (page: Page): Locator => listing(page).locator("input.filter");
const rows = (page: Page): Locator => listing(page).locator(".entries button.dir");

/** The row the keyboard is on, by its name. */
const selected = async (page: Page): Promise<string> => {
  const row = listing(page).locator(".entries button.dir.selected");
  expect(await row.count()).toBe(1);
  // The row a keypress would act on is the row with the cursor, and it says so to a screen reader.
  expect(await row.getAttribute("aria-current")).toBe("true");
  // A row reads "alpha/" with the repo tag after it; the name is what the list is about.
  return (await row.innerText()).split("\n")[0]!.trim();
};

/** How many repositories the dialog holds so far. */
const chosen = async (page: Page): Promise<number> => {
  const heading = await page.locator("dialog[open] .selected-pane .breadcrumb").innerText();
  return Number(heading.replace(/\D/g, ""));
};

/** Where the keyboard is: the filter's own name is what says the browser opened in it. */
const focusedName = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);

test.skipIf(!usable)(
  "the browser opens in the filter, on the first row, and walks from there",
  async () => {
    {
      const page = await openDashboard();
      await page.waitForSelector('button[title="Edit Local changes"]');
      await page.locator('button[title="Edit Local changes"]').click();
      await rows(page).first().waitFor();

      // Open, the keyboard is in the filter rather than on the dialog or the breadcrumb.
      expect(await focusedName(page)).toBe("Filter directories");
      expect(await selected(page)).toBe("alpha/");

      // Down and Up walk the list and wrap at both ends.
      await page.keyboard.press("ArrowDown");
      expect(await selected(page)).toBe("beta/");
      await page.keyboard.press("ArrowDown");
      expect(await selected(page)).toBe("plain/");
      await page.keyboard.press("ArrowDown");
      expect(await selected(page)).toBe("alpha/");
      await page.keyboard.press("ArrowUp");
      expect(await selected(page)).toBe("plain/");

      // Enter walks into the selected directory, and the pane says it is empty rather than stuck.
      await page.keyboard.press("Enter");
      await listing(page).locator(".entries .hint", { hasText: "empty" }).waitFor();
      expect(await listing(page).locator(".breadcrumb").innerText()).toContain("repos/plain");

      // Alt+↑ walks back out, and the selection starts over at the top of the new listing.
      await page.keyboard.press("Alt+ArrowUp");
      await rows(page).first().waitFor();
      expect(await listing(page).locator(".breadcrumb").innerText()).toContain("repos");
      expect(await selected(page)).toBe("alpha/");

      // The filter narrows the list and the selection goes back to what is left.
      await filter(page).fill("bet");
      expect(await rows(page).count()).toBe(1);
      expect(await selected(page)).toBe("beta/");
      await filter(page).fill("");
      expect(await selected(page)).toBe("alpha/");
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "Shift+Enter presses the row's Add, and only where the button could be pressed",
  async () => {
    {
      const page = await openDashboard();
      await page.waitForSelector('button[title="Edit Local changes"]');
      await page.locator('button[title="Edit Local changes"]').click();
      await rows(page).first().waitFor();

      // A directory that is not a repository: the Add button is disabled, and so is the key.
      await filter(page).fill("plain");
      await page.keyboard.press("Shift+Enter");
      expect(await chosen(page)).toBe(0);
      expect(
        await page.locator("dialog[open] .selected-pane").getByText("no repositories selected").count(),
      ).toBe(1);

      // A repository: the key adds it, and the row says so — one Add, not a toggle.
      await filter(page).fill("alpha");
      await page.keyboard.press("Shift+Enter");
      await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
      expect(await chosen(page)).toBe(1);
      const add = listing(page).locator(".entries li", { hasText: "alpha" }).getByRole("button", {
        name: "Added",
      });
      expect(await add.count()).toBe(1);
      expect(await add.isDisabled()).toBe(true);

      // The same key on the same row is a disabled button: nothing happens, nothing is removed.
      await page.keyboard.press("Shift+Enter");
      expect(await chosen(page)).toBe(1);

      // The keymap names what this pane can do, including the chord it just used.
      await page.locator("dialog[open] button.keys").click();
      const keymap = page.locator("dialog[open] .keymap");
      await keymap.waitFor();
      const lines = await keymap.innerText();
      expect(lines).toContain("choose");
      expect(lines).toContain("open");
      expect(lines).toContain("up");
      expect(lines).toContain("add");
      // The recent strip's chord is listed with the listing's own, so there is one keymap to read.
      expect(lines).toContain("add recent");
      // Nothing in the pane is left looking truncated or unnamed.
      expect(await keymap.locator("li").count()).toBe(5);

      // Closing and opening again starts the browser over: the start directory, an empty
      // filter, the first row selected — the same place the first opening was.
      await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
      await page.waitForSelector("dialog[open]", { state: "hidden" });
      await page.locator('button[title="Edit Local changes"]').click();
      await rows(page).first().waitFor();
      expect(await focusedName(page)).toBe("Filter directories");
      expect(await selected(page)).toBe("alpha/");
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "the recent strip adds a repository with one click, and says which are added",
  async () => {
    {
      const page = await openDashboard();
      await page.waitForSelector('button[title="Edit Local changes"]');
      await page.locator('button[title="Edit Local changes"]').click();
      const strip = page.locator('dialog[open] .browser [aria-label="Recent repositories"]');
      await strip.locator("button.chip").first().waitFor();

      // The strip does not take the keyboard: the browser still opens in the filter.
      await rows(page).first().waitFor();
      expect(await focusedName(page)).toBe("Filter directories");

      // Each chip is a repository by name and numbered for its chord, with its full path on hover.
      const gamma = strip.getByRole("button", { name: "gamma" });
      // The number is its own key beside the name, so the text runs them together.
      expect(await strip.locator("button.chip").allInnerTexts()).toEqual(["1gamma", "2alpha", "3delta"]);
      expect(await gamma.getAttribute("title")).toBe("/work/gamma · Alt+1");
      expect(await gamma.getAttribute("aria-keyshortcuts")).toBe("Alt+1");

      // A click adds it, outside the directory on screen, and the chip then says it is added.
      await gamma.click();
      await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
      expect(await chosen(page)).toBe(1);
      expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe("/work/gamma");
      expect(await gamma.isDisabled()).toBe(true);
      expect(await gamma.innerText()).toContain("✓");

      // Adding from the listing marks the same repository's chip, so the two never disagree.
      await filter(page).fill("alpha");
      await page.keyboard.press("Shift+Enter");
      await page.waitForFunction(() => document.querySelectorAll("dialog[open] .selection").length === 2);
      expect(await strip.getByRole("button", { name: "alpha" }).isDisabled()).toBe(true);
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "Alt and a chip's number add that recent repository from anywhere in the browser",
  async () => {
    {
      const page = await openDashboard();
      await page.waitForSelector('button[title="Edit Local changes"]');
      await page.locator('button[title="Edit Local changes"]').click();
      const strip = page.locator('dialog[open] .browser [aria-label="Recent repositories"]');
      await strip.locator("button.chip").first().waitFor();
      await rows(page).first().waitFor();

      // The keymap lists the chord, numbered as far as the strip goes.
      expect(await listing(page).locator("button.keys").getAttribute("title")).toContain(
        "Alt+1–3 add recent",
      );

      // From the filter, Alt+2 adds the second chip's repository; the keyboard stays where it was.
      await filter(page).focus();
      await page.keyboard.press("Alt+Digit2");
      await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
      expect(await chosen(page)).toBe(1);
      expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe(`${REPOS}/alpha`);
      expect(await strip.getByRole("button", { name: "alpha" }).isDisabled()).toBe(true);
      expect(await focusedName(page)).toBe("Filter directories");

      // Again on an added chip, or on a number with no chip, adds nothing.
      await page.keyboard.press("Alt+Digit2");
      await page.keyboard.press("Alt+Digit5");
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      expect(await chosen(page)).toBe(1);

      // An added chip no longer advertises the chord it would ignore.
      expect(await strip.getByRole("button", { name: "alpha" }).getAttribute("aria-keyshortcuts")).toBeNull();

      // From a chip itself, Alt+1 adds the first one.
      await strip.getByRole("button", { name: "gamma" }).focus();
      await page.keyboard.press("Alt+Digit1");
      await page.waitForFunction(() => document.querySelectorAll("dialog[open] .selection").length === 2);
      expect(await strip.getByRole("button", { name: "gamma" }).isDisabled()).toBe(true);

      // And from a row of the listing, Alt+3 adds the third.
      await rows(page).first().focus();
      await page.keyboard.press("Alt+Digit3");
      await page.waitForFunction(() => document.querySelectorAll("dialog[open] .selection").length === 3);
      expect(await strip.getByRole("button", { name: "delta" }).isDisabled()).toBe(true);
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "no strip when there is nothing recent, and no error when the server cannot say",
  async () => {
    for (const answer of [
      (): RecentRepositoriesDto => ({ entries: [] }),
      (): Response => Response.json({ error: "recent repositories are unavailable" }, { status: 500 }),
    ]) {
      const page = await openDashboard(answer);
      await page.waitForSelector('button[title="Edit Local changes"]');
      // The strip's request is independent of the listing's, so an absence only means something
      // once its answer has arrived and the page has drawn what it made of it.
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/repos/recent");
      await page.locator('button[title="Edit Local changes"]').click();
      await answered;
      await rows(page).first().waitFor();
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      // The listing is there and usable; the strip is simply absent, and nothing is reported.
      expect(await page.locator("dialog[open] .browser .recent-repositories").count()).toBe(0);
      expect(await page.locator("dialog[open] .error-banner").count()).toBe(0);
      expect(await focusedName(page)).toBe("Filter directories");
      // And no chord for chips that are not there.
      expect(await listing(page).locator("button.keys").getAttribute("title")).not.toContain("add recent");
    }
  },
  120_000,
);
