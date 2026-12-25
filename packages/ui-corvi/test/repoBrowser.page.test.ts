import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type {
  BranchesDto,
  CardInfoDto,
  DirectoryListingDto,
  RecentRepositoriesDto,
  RepoStateDto,
} from "@corvi/contracts/api";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeHandler } from "./page/server.ts";

/**
 * The repository browser: the disk in the file browser's directories mode, a mark on each
 * repository, Enter or the menu's entry adding one (and taking it out again), and the recent strip
 * with its Alt chords. What the server answers for a listing is pinned in
 * `apps/server/test/repos*.test.ts`, and the browser's own keys in its package's page test; this is
 * the way through the dialog. The fake lists three directories, two of them repositories, and the
 * change has none yet.
 */
const { usable, open, fake } = await usePageHarness("repo-browser");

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
  [`${REPOS}/plain`]: {
    path: `${REPOS}/plain`,
    entries: [{ path: `${REPOS}/plain/inner`, name: "inner", isRepo: true }],
  },
  [`${REPOS}/plain/inner`]: { path: `${REPOS}/plain/inner`, entries: [] },
  "/home/me": {
    path: "/home/me",
    entries: [
      { path: "/home/me/.config", name: ".config", isRepo: false },
      { path: REPOS, name: "repos", isRepo: false },
    ],
  },
  [`${REPOS}/alpha`]: { path: `${REPOS}/alpha`, entries: [] },
  [`${REPOS}/beta`]: { path: `${REPOS}/beta`, entries: [] },
};

/** A listing as the route answers it: dot-directories only when asked for. */
const hiddenOnly = (
  listing: DirectoryListingDto | undefined,
  hidden: boolean,
): DirectoryListingDto | undefined =>
  listing === undefined
    ? undefined
    : { ...listing, entries: listing.entries.filter((entry) => hidden || !entry.name.startsWith(".")) };

/** The repositories recent changes used, as the server answers them: one in the listing, two
 * elsewhere — the strip is how those are reached without walking there. Three, so the chord can be
 * pressed from each place in the browser it is promised from. */
const recent: RecentRepositoriesDto["entries"] = [
  { path: "/work/gamma", name: "gamma", isRepo: true },
  { path: `${REPOS}/alpha`, name: "alpha", isRepo: true },
  { path: "/work/delta", name: "delta", isRepo: true },
];

/** The directories, the recent repositories and a repository's branches. */
const repositories =
  (
    /** What the recent strip is answered, per request: a Response body can be read only once. */
    recentAnswer: () => RecentRepositoriesDto | Response = () => ({ entries: recent }),
  ): FakeHandler =>
  (request) =>
    request.path === "/api/repos"
      ? hiddenOnly(listings[request.search.get("path") ?? REPOS], request.search.get("hidden") === "1")
      : request.path === "/api/repos/recent"
        ? recentAnswer()
        : request.path === "/api/repos/branches"
          ? ({ branches: ["main"], default: "main" } satisfies BranchesDto)
          : undefined;

/** The change's dashboard with the Local changes card, whose Edit opens the browser. */
const openDashboard = async (recentAnswer?: () => RecentRepositoriesDto | Response): Promise<Page> => {
  const page = await open(`/changes/${CHANGE.id}/dashboard`, {
    answers: {
      [`/api/changes/${CHANGE.id}/cards`]: [
        { name: "git", title: "Local changes", perRepo: true, column: "right", editable: true },
      ] satisfies CardInfoDto[],
    },
    handle: repositories(recentAnswer),
  });
  return page;
};

/** The dialog's tree, and a directory's row in it: the browser names it by its path below `/`. */
const tree = (page: Page): Locator => page.locator("dialog[open] .browser .fb-tree");
const row = (page: Page, absolute: string): Locator =>
  tree(page).locator(`[data-path="${absolute.slice(1)}"]`);
const markOf = async (page: Page, absolute: string): Promise<string> => {
  const mark = row(page, absolute).locator(".fb-mark");
  return (await mark.count()) === 0 ? "" : (await mark.innerText()).trim();
};

/** How many repositories the dialog holds so far. */
const chosen = async (page: Page): Promise<number> => {
  const heading = await page.locator("dialog[open] .selected-pane .breadcrumb").innerText();
  return Number(heading.replace(/\D/g, ""));
};

const openBrowser = async (page: Page): Promise<void> => {
  await page.waitForSelector('button[title="Edit Local changes"]');
  await page.locator('button[title="Edit Local changes"]').click();
  await row(page, `${REPOS}/alpha`).waitFor();
};

const focusedRole = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.activeElement?.getAttribute("role") ?? null);

test.skipIf(!usable)(
  "the browser opens on the repositories directory with the tree's keyboard, and marks repositories",
  async () => {
    const page = await openDashboard();
    await openBrowser(page);
    expect(await focusedRole(page)).toBe("tree");
    expect(await markOf(page, `${REPOS}/alpha`)).toBe("repo");
    expect(await markOf(page, `${REPOS}/beta`)).toBe("repo");
    expect(await markOf(page, `${REPOS}/plain`)).toBe("");
    expect(await row(page, `${REPOS}/alpha`).getAttribute("aria-label")).toBe("alpha, a repository");
    // It can walk anywhere from there: up to the disk's root.
    expect(await page.locator("dialog[open] .fb-crumb").first().innerText()).toBe("/");
  },
  120_000,
);

test.skipIf(!usable)(
  "Enter adds the repository under the cursor and takes it out again, and a plain directory is not added",
  async () => {
    const page = await openDashboard();
    await openBrowser(page);

    // The first row: alpha, a repository.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
    expect(await chosen(page)).toBe(1);
    expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe(`${REPOS}/alpha`);
    expect(await markOf(page, `${REPOS}/alpha`)).toBe("added");
    // The tree keeps the keyboard.
    expect(await focusedRole(page)).toBe("tree");

    await page.keyboard.press("Enter");
    await until(async () => await chosen(page), 0, budget(10_000));
    expect(await markOf(page, `${REPOS}/alpha`)).toBe("repo");

    // plain is not a repository: Enter on it adds nothing.
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    expect(await chosen(page)).toBe(0);

    // Closing and opening again starts the browser over.
    await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
    await page.waitForSelector("dialog[open]", { state: "hidden" });
    await openBrowser(page);
    expect(await focusedRole(page)).toBe("tree");
  },
  120_000,
);

test.skipIf(!usable)(
  "a plain folder opens on Enter, the crumbs walk up past the start, and hidden directories come in when asked",
  async () => {
    const page = await openDashboard();
    await openBrowser(page);

    // plain is not a repository: Enter opens it, and the repository inside can be added.
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await row(page, `${REPOS}/plain/inner`).waitFor();
    expect(await chosen(page)).toBe(0);
    await row(page, `${REPOS}/plain/inner`).dblclick();
    await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
    expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe(`${REPOS}/plain/inner`);

    // Up past where it opened, to the home directory.
    await page.locator("dialog[open] .fb-crumb", { hasText: /^me$/ }).click();
    await row(page, REPOS).waitFor();
    expect(await row(page, "/home/me/.config").count()).toBe(0);
    await page.locator("dialog[open]").getByLabel("Show hidden directories").check();
    await row(page, "/home/me/.config").waitFor();
    // The same folder, listed again with them.
    await row(page, REPOS).waitFor();
  },
  120_000,
);

test.skipIf(!usable)(
  "a repository's menu adds it and removes it; a plain directory's offers neither",
  async () => {
    const page = await openDashboard();
    await openBrowser(page);
    const menu = page.locator('[role="menu"] [role="menuitem"]');

    await row(page, `${REPOS}/beta`).click({ button: "right" });
    await menu.filter({ hasText: "Add to the change" }).click();
    await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
    expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe(`${REPOS}/beta`);

    await row(page, `${REPOS}/beta`).click({ button: "right" });
    await menu.filter({ hasText: "Remove from the change" }).click();
    await until(async () => await chosen(page), 0, budget(10_000));

    await row(page, `${REPOS}/plain`).click({ button: "right" });
    await menu.first().waitFor();
    expect((await menu.allInnerTexts()).some((item) => /Add to|Remove from/.test(item))).toBe(false);
    // Nothing here writes to the disk.
    expect((await menu.allInnerTexts()).some((item) => /Rename|Delete|New/.test(item))).toBe(false);
  },
  120_000,
);

test.skipIf(!usable)(
  "the recent strip adds a repository with one click, and says which are added",
  async () => {
    const page = await openDashboard();
    await page.waitForSelector('button[title="Edit Local changes"]');
    await page.locator('button[title="Edit Local changes"]').click();
    const strip = page.locator('dialog[open] .browser [aria-label="Recent repositories"]');
    await strip.locator("button.chip").first().waitFor();
    await row(page, `${REPOS}/alpha`).waitFor();
    // The strip does not take the keyboard: the tree has it.
    expect(await focusedRole(page)).toBe("tree");

    // Each chip is a repository by name and numbered for its chord, with its full path on hover.
    const gamma = strip.getByRole("button", { name: "gamma" });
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

    // Adding from the tree marks the same repository's chip, so the two never disagree.
    await row(page, `${REPOS}/alpha`).dblclick();
    await page.waitForFunction(() => document.querySelectorAll("dialog[open] .selection").length === 2);
    expect(await strip.getByRole("button", { name: "alpha" }).isDisabled()).toBe(true);
    expect(await markOf(page, `${REPOS}/alpha`)).toBe("added");
  },
  120_000,
);

test.skipIf(!usable)(
  "Alt and a chip's number add that recent repository from anywhere in the browser",
  async () => {
    const page = await openDashboard();
    await page.waitForSelector('button[title="Edit Local changes"]');
    await page.locator('button[title="Edit Local changes"]').click();
    const strip = page.locator('dialog[open] .browser [aria-label="Recent repositories"]');
    await strip.locator("button.chip").first().waitFor();
    await row(page, `${REPOS}/alpha`).waitFor();

    // From the tree, Alt+2 adds the second chip's repository; the keyboard stays where it was.
    await page.keyboard.press("Alt+Digit2");
    await page.locator("dialog[open] .selected-pane .selection").first().waitFor();
    expect(await chosen(page)).toBe(1);
    expect(await page.locator("dialog[open] .selected-pane .path").innerText()).toBe(`${REPOS}/alpha`);
    expect(await strip.getByRole("button", { name: "alpha" }).isDisabled()).toBe(true);
    expect(await focusedRole(page)).toBe("tree");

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

    // And from the browser's filter, Alt+3 adds the third.
    await page.locator("dialog[open] .fb-filter").focus();
    await page.keyboard.press("Alt+Digit3");
    await page.waitForFunction(() => document.querySelectorAll("dialog[open] .selection").length === 3);
    expect(await strip.getByRole("button", { name: "delta" }).isDisabled()).toBe(true);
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
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/repos/recent");
      await page.locator('button[title="Edit Local changes"]').click();
      await answered;
      await row(page, `${REPOS}/alpha`).waitFor();
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      // The tree is there and usable; the strip is simply absent, and nothing is reported.
      expect(await page.locator("dialog[open] .browser .recent-repositories").count()).toBe(0);
      expect(await page.locator("dialog[open] .error-banner").count()).toBe(0);
      expect(await focusedRole(page)).toBe("tree");
    }
  },
  120_000,
);

test.skipIf(!usable)(
  "the repository browser asks where the checkout lives and which branch it uses",
  async () => {
    const page = await open("/", { handle: repositories() });
    await page.waitForSelector(".change-card");

    await page.locator(".sidebar .ideas-row .create").click();
    await page.waitForSelector(".wizard");
    // Straight to the repositories: the wizard is one screen, and the section's Edit… opens
    // the browser dialog — this is about the browser, not the idea's fields.
    await page.locator(".wizard-sections .repos-field").getByRole("button", { name: "Edit…" }).click();
    await page.waitForSelector("dialog .browser");

    await row(page, `${REPOS}/alpha`).dblclick();
    const selection = page.locator(".selected-pane li.selection");
    await selection.waitFor();

    // Every field is named, with its explanation an icon away: the two questions and the two
    // branch questions say which is which instead of reading as anonymous boxes.
    expect(
      (await selection.locator(".field .caption").allInnerTexts()).map((s) => s.replace("ⓘ", "").trim()),
    ).toEqual(["Checkout", "Branch", "Starts from", "Merges into"]);
    expect(await selection.locator(".field .info[title]").count()).toBe(4);

    // The two questions, as the selects say them — and where the row starts: a worktree on the
    // change's own branch.
    const location = selection.locator("select").nth(0);
    const branchKind = selection.locator("select").nth(1);
    expect(await location.inputValue()).toBe("worktree");
    expect((await location.locator("option").allInnerTexts()).map((s) => s.trim())).toEqual([
      "New worktree",
      "New clone",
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
    expect(await selection.locator("select.base").count()).toBe(1);
    expect(await selection.locator("select.name").count()).toBe(0);
    expect(await selection.locator("select.target").count()).toBe(1);
    await branchKind.selectOption("existing");
    expect(await selection.locator("select.name").count()).toBe(1);
    expect(await selection.locator("select.base").count()).toBe(0);
    expect(await selection.locator("select.target").count()).toBe(1);
    expect(
      (await selection.locator(".field .caption").allInnerTexts()).map((s) => s.replace("ⓘ", "").trim()),
    ).toEqual(["Checkout", "Branch", "Branch name", "Merges into"]);

    // In place, the current branch becomes the offer — and taking it drops both branch pickers:
    // what a pull request merges into is the one branch question left.
    await location.selectOption("original");
    expect(await current.getAttribute("disabled")).toBeNull();
    await branchKind.selectOption("current");
    expect(await selection.locator("select.name").count()).toBe(0);
    expect(await selection.locator("select.base").count()).toBe(0);
    expect(await selection.locator("select.target").count()).toBe(1);

    // Going back to a worktree cannot keep it: the row falls back to the change's own branch.
    await location.selectOption("worktree");
    expect(await branchKind.inputValue()).toBe("change");
  },
  60_000,
);

test.skipIf(!usable)(
  "the editor keeps a clone a clone, and switching it to a worktree is an edit of its own",
  async () => {
    const repos = `/api/changes/${CHANGE.id}/repos`;
    const alpha: RepoStateDto = {
      path: `${REPOS}/alpha`,
      name: "alpha",
      location: "new",
      kind: "clone",
      branch: { kind: "change" },
      base: "main",
      target: "main",
    };
    const page = await open(`/changes/${CHANGE.id}/dashboard`, {
      answers: {
        [`/api/changes/${CHANGE.id}/cards`]: [
          { name: "git", title: "Local changes", perRepo: true, column: "right", editable: true },
        ] satisfies CardInfoDto[],
        [repos]: [alpha],
      },
      handle: (request) =>
        request.method === "POST" && request.path === repos
          ? { change: CHANGE, provision: [], refresh: [], notes: [] }
          : repositories()(request),
    });
    await openBrowser(page);
    const dialog = page.locator("dialog[open]");
    const selection = dialog.locator(".selected-pane li.selection");
    await selection.first().waitFor();
    // The change's checkout is shown as what it is, and nothing is an edit yet.
    expect(await selection.locator("select").nth(0).inputValue()).toBe("clone");
    const ok = dialog.locator(".dialog-actions button.primary");
    expect(await ok.isDisabled()).toBe(true);

    // Another kind of checkout is the repository set up again, so it is an edit — and back is none.
    await selection.locator("select").nth(0).selectOption("worktree");
    await until(() => ok.isDisabled(), false, budget(10_000));
    expect(await dialog.locator("p.hint").first().innerText()).toContain("1 to add, 0 to remove");
    await selection.locator("select").nth(0).selectOption("clone");
    await until(() => ok.isDisabled(), true, budget(10_000));

    // Adding a second repository sends the first as the clone it is: left out, the server would
    // take the clone down and make a worktree in its place.
    await row(page, `${REPOS}/beta`).click();
    await page.keyboard.press("Enter");
    await until(() => chosen(page), 2, budget(10_000));
    await ok.click();
    await until(
      async () => fake().requests.some((r) => r.method === "POST" && r.path === repos),
      true,
      budget(10_000),
    );
    const sent = fake().requests.find((r) => r.method === "POST" && r.path === repos)!.body as {
      checkouts: { path: string; location: string; kind?: string }[];
    };
    expect(sent.checkouts.map((c) => [c.path, c.location, c.kind])).toEqual([
      [`${REPOS}/alpha`, "new", "clone"],
      [`${REPOS}/beta`, "new", undefined],
    ]);
  },
  120_000,
);
