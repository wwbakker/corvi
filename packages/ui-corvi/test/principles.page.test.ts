import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import { budget, until } from "@corvi/test-support/wait";
import { fakeConfigFiles, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A design principle or decision in the Configuration view: the tree of every one the file sees
 * beside its card — roots first by priority, each decision under its first parent with all it
 * follows from on a second line, filtered, walked by keys — the card's `because` edited into the draft, and a child
 * decision added that follows from the open one. The server's own index and rename are
 * `apps/server/test/fileApiRoots.test.ts`'s.
 */
const { usable, open } = await usePageHarness("principles");

const HOME = { workspace: "default" } as const;
/** Reviewed today: no node is stale but the one a test leaves without a date. */
const TODAY = new Date().toISOString().slice(0, 10);
const principle = (summary: string, priority: number): string =>
  `---\nsummary: ${summary}\npriority: ${priority}\ncontext: Now.\nreviewed: ${TODAY}\n---\n`;
const decision = (summary: string, from: readonly (readonly [string, string])[]): string =>
  `---\nsummary: ${summary}\nfrom:\n${from
    .map(([id, because]) => `  - id: ${id}\n    because: ${because}\n`)
    .join("")}context: Now.\nreviewed: ${TODAY}\n---\n\n## Trade-off\n\nSome.\n`;

const FILES = "default/principles/decisions/files.decision.md";

const configFiles = (extra: readonly (readonly [string, string])[] = []): FakeConfigFiles =>
  fakeConfigFiles({
    workspaces: {
      default: [
        ...extra,
        ["principles/simplicity.principle.md", principle("Simpler is better.", 1)],
        ["principles/local.principle.md", principle("Read the signature.", 2)],
        [
          "principles/decisions/files.decision.md",
          decision("Plain files on disk.", [
            ["simplicity", "No database."],
            ["local", "Open and read it."],
          ]),
        ],
        [
          "principles/decisions/typed.decision.md",
          decision("Types by extension.", [["files", "Files say what they are."]]),
        ],
      ],
    },
  });

const WORKSPACES = {
  workspaces: [{ id: "default", name: "Default workspace" }],
  platform: "linux",
} as WorkspacesResponseDto;

/** The tree beside the editor rather than above it: the docs closed, so two columns fit. */
const beside = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Hide docs" }).click();
  await page.locator(".principles-tree + .resize-edge").waitFor({ timeout: budget(5_000) });
};

const openFiles = async (
  extra: readonly (readonly [string, string])[] = [],
): Promise<{ page: Page; files: FakeConfigFiles; requests: readonly string[] }> => {
  // The files read one by one, by path.
  const requests: string[] = [];
  const files = configFiles(extra);
  const page = await open("/configuration", {
    answers: { "/api/workspaces": WORKSPACES },
    handle: (request) => {
      if (request.path === "/api/files/read") requests.push(request.search.get("file") ?? "");
      return files.handle(request);
    },
  });
  await configRow(page, "default").waitFor();
  await openConfigFile(page, FILES);
  await tree(page)
    .locator(".principles-row")
    .first()
    .waitFor({ timeout: budget(10_000) });
  return { page, files, requests };
};

const tree = (page: Page): Locator => page.locator(".principles-tree");
const rowNames = (page: Page): Promise<string[]> =>
  tree(page)
    .locator(".principles-row")
    .evaluateAll((rows) =>
      rows.map((row) => {
        const name = row.querySelector(".principles-name")?.textContent ?? "";
        const level = row.getAttribute("aria-level") ?? "";
        const also = [...row.querySelectorAll(".principles-parent")].map(
          (one) => one.textContent?.trim() ?? "",
        );
        return [`${level}:${name}`, ...also].join(" ");
      }),
    );
const editorPath = (page: Page): Locator => page.locator(".configuration-editor .hint code").first();

test.skipIf(!usable)(
  "the tree shows every principle and decision the file sees, each under its first parent, the open one's ancestors lit",
  async () => {
    const { page, requests } = await openFiles();
    expect(await rowNames(page)).toEqual([
      "1:simplicity",
      "2:files ↖ simplicity ↖ local",
      "3:typed ↖ files",
      "1:local",
    ]);
    // The others' text came with the index: only the open file was read by itself.
    expect(requests.filter((path) => path !== "principles/decisions/files.decision.md")).toEqual([]);
    const openRow = tree(page).locator(".principles-row.open");
    expect(await openRow.locator(".principles-name").innerText()).toBe("files");
    expect(await tree(page).locator(".principles-row.ancestor .principles-name").allInnerTexts()).toEqual([
      "simplicity",
      "local",
    ]);

    // The filter keeps what matches, with the rows it sits under.
    await tree(page).getByLabel("filter principles and decisions").fill("extension");
    await until(
      async () => (await rowNames(page)).join("|"),
      "1:simplicity|2:files ↖ simplicity ↖ local|3:typed ↖ files",
      budget(5_000),
    );
    await tree(page).getByLabel("filter principles and decisions").fill("");

    // A parent on the second line opens.
    await tree(page).locator(".principles-parent", { hasText: "local" }).click();
    await until(async () => editorPath(page).innerText(), "principles/local.principle.md", budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "the tree is walked by keys: arrows move and fold, Enter opens",
  async () => {
    const { page } = await openFiles();
    const focused = (): Promise<string> =>
      page.evaluate(() => document.activeElement?.querySelector(".principles-name")?.textContent ?? "");
    await tree(page).locator(".principles-node", { hasText: "files" }).focus();
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("typed");
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("files");
    // Folded: its child is hidden, and the next row down is the next root.
    await page.keyboard.press("ArrowLeft");
    await until(async () => (await rowNames(page)).length, 3, budget(5_000));
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("local");
    await page.keyboard.press("Enter");
    await until(async () => editorPath(page).innerText(), "principles/local.principle.md", budget(10_000));

    // A filter that hides every row, then Escape: back in the tree, the keys moving in it again.
    await tree(page).getByLabel("filter principles and decisions").fill("nothing matches this");
    await until(async () => (await rowNames(page)).length, 0, budget(5_000));
    await tree(page).getByLabel("filter principles and decisions").press("Escape");
    await until(async () => (await focused()) !== "", true, budget(5_000));
    const before = await focused();
    await page.keyboard.press("ArrowUp");
    await until(async () => (await focused()) !== before, true, budget(5_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "the card edits what a decision follows from and why, and a child decision follows from the open one",
  async () => {
    const { page, files } = await openFiles();
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const because = page.getByLabel("from 2: because");
    await because.fill("Anyone can open and read it.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(
      async () =>
        files
          .text(HOME, "principles/decisions/files.decision.md")
          ?.includes("because: Anyone can open and read it."),
      true,
      budget(10_000),
    );
    // The parent is one click away.
    await page.getByRole("button", { name: "Open simplicity" }).waitFor();

    await tree(page).getByRole("button", { name: "Add child decision…" }).click();
    await tree(page).getByLabel("the new decision's name").fill("readable-names");
    await tree(page).getByRole("button", { name: "Add", exact: true }).click();
    const made = "principles/decisions/readable-names.decision.md";
    await until(async () => files.text(HOME, made)?.includes("  - id: files\n"), true, budget(10_000));
    await until(async () => editorPath(page).innerText(), made, budget(10_000));
    await until(
      async () => (await rowNames(page)).includes("3:readable-names ↖ files"),
      true,
      budget(10_000),
    );

    // A name already taken is said, and the file there is kept.
    const typed = files.text(HOME, "principles/decisions/typed.decision.md");
    await tree(page).getByRole("button", { name: "Add child decision…" }).click();
    await tree(page).getByLabel("the new decision's name").fill("typed");
    await tree(page).getByRole("button", { name: "Add", exact: true }).click();
    await tree(page).locator(".principles-add .error", { hasText: "is already there" }).waitFor();
    expect(files.text(HOME, "principles/decisions/typed.decision.md")).toBe(typed);
    await tree(page).getByLabel("the new decision's name").press("Escape");
    // Opened again: a fresh form, without the last refusal.
    await tree(page).getByRole("button", { name: "Add child decision…" }).click();
    expect(await tree(page).locator(".principles-add .error").count()).toBe(0);
    await tree(page).getByLabel("the new decision's name").press("Escape");

    // A required field cleared while it is retyped: the card says so, and the node keeps its place.
    await page
      .locator(".principles-card label.form-field", { has: page.locator("code", { hasText: /^summary$/ }) })
      .locator("input")
      .fill("");
    await page
      .locator(".principles-card-problems", { hasText: "summary: one sentence is required" })
      .waitFor();
    expect(await rowNames(page)).toContain("3:readable-names ↖ files");
  },
  60_000,
);

test.skipIf(!usable)(
  "a name two nodes answer is a warning on both, in the tree and on the card, and the autocomplete offers their paths",
  async () => {
    const { page } = await openFiles([
      ["principles/old/typed.decision.md", decision("An older take.", [["simplicity", "Still simple."]])],
      ["principles/decisions/which.decision.md", decision("Which one?", [["typed", "Unclear."]])],
    ]);
    const marked = tree(page).locator(".principles-row", { has: page.locator(".principles-warning") });
    await until(
      async () => marked.locator(".principles-name").allInnerTexts(),
      ["typed", "typed"],
      budget(10_000),
    );
    await marked.first().locator(".principles-node").click();
    await page.getByRole("button", { name: "Form", exact: true }).click();
    await page.locator(".principles-card-warnings", { hasText: "name one by its path" }).waitFor();
    const offered = await page
      .locator(".principles-from datalist option")
      .evaluateAll((options) => options.map((one) => (one as HTMLOptionElement).value));
    expect(offered).toContain("workspace:principles/old/typed");
    expect(offered).not.toContain("typed");
  },
  60_000,
);

test.skipIf(!usable)(
  "a node never reviewed is marked, and Mark reviewed dates it today",
  async () => {
    const { page, files } = await openFiles([
      [
        "principles/decisions/stale.decision.md",
        "---\nsummary: Old news.\nfrom:\n  - id: simplicity\n    because: Then.\ncontext: Then.\n---\n",
      ],
    ]);
    const stale = tree(page).locator(".principles-row", { hasText: "stale" });
    await stale.locator(".principles-warning").waitFor({ timeout: budget(10_000) });
    await stale.locator(".principles-node").click();
    await page.getByRole("button", { name: "Form", exact: true }).click();
    await page.locator(".principles-card-warnings", { hasText: "context last reviewed never" }).waitFor();
    expect(await page.locator(".principles-reviewed-date").innerText()).toBe("never");

    await page.getByRole("button", { name: "Mark reviewed" }).click();
    await until(async () => page.locator(".principles-reviewed-date").innerText(), TODAY, budget(5_000));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(
      async () => files.text(HOME, "principles/decisions/stale.decision.md")?.includes(`reviewed: ${TODAY}`),
      true,
      budget(10_000),
    );
    await until(async () => stale.locator(".principles-warning").count(), 0, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "a decision's name is above what it follows from and cut by nothing beside it, its icon between the lines",
  async () => {
    const name = "design-principles-tree";
    const { page } = await openFiles([
      [
        `principles/${name}.decision.md`,
        decision("Follows from three.", [
          ["simplicity", "One."],
          ["local", "Two."],
          ["files", "Three."],
        ]),
      ],
    ]);
    await beside(page);
    const measure = (): Promise<{
      readonly cut: boolean;
      readonly summary: number;
      readonly below: boolean;
      readonly offCentre: number;
      readonly parents: number;
      readonly past: boolean;
    }> =>
      tree(page)
        .locator(".principles-row", { hasText: name })
        .evaluate((row) => {
          const box = (selector: string): DOMRect => {
            const found = row.querySelector(selector);
            if (found === null) throw new Error(`no ${selector}`);
            return found.getBoundingClientRect();
          };
          const label = row.querySelector<HTMLElement>(".principles-name");
          const whole = row.getBoundingClientRect();
          const icon = box(".principles-icon");
          return {
            cut: label === null || label.scrollWidth > label.clientWidth,
            summary: box(".principles-summary").width,
            below: box(".principles-parents").top >= box(".principles-name").bottom,
            offCentre: Math.abs(icon.top + icon.height / 2 - (whole.top + whole.height / 2)),
            parents: row.querySelectorAll(".principles-parent").length,
            past: box(".principles-parents").right > whole.right,
          };
        });
    // Whole at the tree's own width, beside as much of the summary as fits.
    expect(await measure()).toMatchObject({ cut: false, below: true, parents: 3, past: false });

    // Dragged past its minimum, the tree stays at it.
    const handle = page.locator(".principles-tree + .resize-edge");
    const at = await handle.boundingBox();
    if (at === null) throw new Error("the tree has no edge");
    await page.mouse.move(at.x + at.width / 2, at.y + 100);
    await page.mouse.down();
    await page.mouse.move(at.x - 400, at.y + 100, { steps: 4 });
    await page.mouse.up();
    await until(async () => Math.round((await tree(page).boundingBox())?.width ?? 0), 220, budget(5_000));

    const laid = await measure();
    expect(laid).toMatchObject({ below: true, parents: 3, past: false });
    // A wide font may not fit the name here: then the summary has given it all its room.
    if (laid.cut) expect(laid.summary).toBeLessThanOrEqual(1);
    expect(laid.offCentre).toBeLessThanOrEqual(1);

    // The icon is part of the row, which opens its file.
    const icon = await tree(page)
      .locator(".principles-row", { hasText: name })
      .locator(".principles-icon")
      .boundingBox();
    if (icon === null) throw new Error("the row has no icon");
    await page.mouse.click(icon.x + icon.width / 2, icon.y + icon.height / 2);
    await until(async () => editorPath(page).innerText(), `principles/${name}.decision.md`, budget(10_000));
  },
  60_000,
);

test.skipIf(!usable)(
  "the tree is sized by its edge and put away, kept for the next file and over a reload",
  async () => {
    const { page } = await openFiles();
    await beside(page);
    const width = async (): Promise<number> => Math.round((await tree(page).boundingBox())?.width ?? 0);
    const handle = page.locator(".principles-tree + .resize-edge");
    await until(width, 300, budget(5_000));
    await handle.press("ArrowRight");
    await until(width, 316, budget(5_000));
    const opened = async (path: string): Promise<void> => {
      await openConfigFile(page, path);
      await until(async () => editorPath(page).innerText(), path.slice("default/".length), budget(10_000));
    };
    await opened("default/principles/local.principle.md");
    await until(width, 316, budget(5_000));

    await page.getByRole("button", { name: "Hide the principles and decisions" }).click();
    const show = page.getByRole("button", { name: "Show the principles and decisions" });
    await show.waitFor({ timeout: budget(5_000) });
    expect(await handle.count()).toBe(0);
    expect(await width()).toBeLessThan(40);
    await opened(FILES);
    await show.waitFor({ timeout: budget(5_000) });

    await page.reload();
    await configRow(page, "default").waitFor({ timeout: budget(15_000) });
    await openConfigFile(page, FILES);
    await show.click();
    await until(width, 316, budget(10_000));
    expect((await rowNames(page)).length).toBe(4);
  },
  60_000,
);

test.skipIf(!usable)(
  "a decision without a context has nothing to review; writing one offers the review, clearing it removes the field",
  async () => {
    const path = "principles/decisions/bare.decision.md";
    const { page, files } = await openFiles([
      [
        path,
        `---\nsummary: It follows.\nfrom:\n  - id: simplicity\n    because: Less to hold.\nreviewed: ${TODAY}\n---\n`,
      ],
    ]);
    const bare = tree(page).locator(".principles-row", { hasText: "bare" });
    await bare.locator(".principles-node").click();
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const context = page.locator(".principles-card label", { hasText: "context" }).locator("textarea");
    await context.waitFor({ timeout: budget(10_000) });
    const review = page.getByRole("button", { name: "Mark reviewed" });
    expect(await page.locator(".principles-card-problems, .principles-card-warnings").count()).toBe(0);
    expect(await bare.locator(".principles-warning").count()).toBe(0);
    expect(await review.count()).toBe(0);

    await context.fill("A small team.");
    await review.waitFor({ timeout: budget(5_000) });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(HOME, path)?.includes("context: A small team."), true, budget(10_000));

    await context.fill("");
    await until(async () => review.count(), 0, budget(5_000));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => files.text(HOME, path)?.includes("context"), false, budget(10_000));
    // The date is kept, without effect until there is a context again.
    expect(files.text(HOME, path)).toContain(`reviewed: ${TODAY}`);
  },
  60_000,
);

test.skipIf(!usable)(
  "what is typed while Open saves the file on the way keeps it open, unsaved",
  async () => {
    const { page, files } = await openFiles();
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const summary = page
      .locator(".principles-card label.form-field", { has: page.locator("code", { hasText: /^summary$/ }) })
      .locator("input");
    const sent = Promise.withResolvers<void>();
    const landing = Promise.withResolvers<void>();
    await page.route("**/api/files/save*", async (route) => {
      sent.resolve();
      await landing.promise;
      await route.continue();
    });
    await summary.fill("First.");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Open simplicity" }).click();
    await sent.promise;
    await summary.fill("Second.");
    landing.resolve();
    await page
      .getByText("files.decision.md stays open: it was edited while it was being saved")
      .waitFor({ timeout: budget(10_000) });
    const path = "principles/decisions/files.decision.md";
    expect(await editorPath(page).innerText()).toBe(path);
    expect(await summary.inputValue()).toBe("Second.");
    expect(files.text(HOME, path)).toContain("summary: First.");
  },
  60_000,
);
