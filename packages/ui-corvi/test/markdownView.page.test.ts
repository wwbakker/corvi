import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { FileContent } from "@corvi/contracts/files";
import { budget, until } from "@corvi/test-support/wait";
import { change, changePage } from "./page/answers.ts";
import { fakeChanges } from "./page/changes.ts";
import { fakeConfigFiles } from "./page/configFiles.ts";
import { openConfigFile } from "./page/configuration.ts";
import { editorLoaded, editorText } from "./page/editor.ts";
import { usePageHarness } from "./page/harness.ts";
import { fakePlans, type FakePlans } from "./page/plan.ts";
import { CHANGE, type FakeRequest } from "./page/server.ts";

/**
 * Reading a Markdown document as it reads, beside editing its source: the Edit | View switch on the
 * plan, a checkout's file and a configuration file, and View beside a typed file's Form and Text.
 * What a document's constructs become is pinned in markdownTree.test.ts; this is the way through
 * the page: one draft in every mode, the choice remembered, and where a link goes.
 */
const { usable, open, fake } = await usePageHarness("markdown-view");

const view = (page: Page): Locator => page.locator(".markdown-view");
const mode = (page: Page, name: "Edit" | "View"): Locator =>
  page.getByRole("group", { name: "document mode" }).getByRole("button", { name, exact: true });

const tall = Array.from({ length: 80 }, (_, line) => `Line ${line}.\n`).join("\n");
const plan = [
  "# The plan",
  "",
  "**bold** and <b>raw</b>, a [site](https://example.test), [script](javascript:alert(1)), [end](#the-end)",
  "",
  "- [x] done",
  "- [ ] open",
  "",
  "```json",
  '{ "id": 1 }',
  "```",
  "",
  tall,
  "",
  "## The end",
  "",
].join("\n");

const openPlan = async (id: string): Promise<{ page: Page; plans: FakePlans }> => {
  const changes = fakeChanges([
    { id: "PROJ-1", title: "A plan", state: "Ideation" },
    { id: "PROJ-DONE", title: "A finished plan", state: "Cancelled" },
  ]);
  const plans = fakePlans(fake, { "PROJ-1": plan, "PROJ-DONE": plan }, ["PROJ-DONE"]);
  const page = await open(`/changes/${id}/plan`, {
    handle: (request) => plans.handle(request) ?? changes.handle(request),
  });
  await editorLoaded(page.locator(".plan-page .md-editor"));
  return { page, plans };
};

test.skipIf(!usable)(
  "the plan reads as a document, follows the file, and the choice is remembered",
  async () => {
    const { page, plans } = await openPlan("PROJ-1");
    expect(await mode(page, "Edit").getAttribute("aria-pressed")).toBe("true");
    await mode(page, "View").click();

    await view(page).getByRole("heading", { name: "The plan" }).waitFor();
    expect(await page.locator(".plan-page .md-editor").count()).toBe(0);
    expect(await view(page).locator("strong").innerText()).toBe("bold");
    // The document's own HTML is text, and a link that would run a script is no link.
    expect(await view(page).locator("p").first().innerText()).toContain("<b>raw</b>");
    expect(await view(page).locator("a").allInnerTexts()).toEqual(["site"]);
    expect(await view(page).getByRole("checkbox").count()).toBe(2);
    expect(await view(page).getByRole("checkbox").first().isChecked()).toBe(true);
    // Code wears the editor's colors.
    const key = view(page).locator("pre span", { hasText: '"id"' });
    const heading = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--md-heading)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(await key.evaluate((node) => getComputedStyle(node).color)).toBe(heading);

    // A link to a heading goes down to it, inside the view.
    await view(page).getByRole("button", { name: "end" }).click();
    await until(async () => (await view(page).evaluate((node) => node.scrollTop)) > 0, true, budget(10_000));

    // An agent writes the file: the view follows.
    plans.writeOutside("PROJ-1", "# Rewritten\n");
    await view(page).getByRole("heading", { name: "Rewritten" }).waitFor();

    // The next page opens as the last was read.
    await page.reload();
    await view(page).getByRole("heading", { name: "Rewritten" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "the keyboard switches the modes and goes with them, and leaving Edit saves what was typed",
  async () => {
    const { page, plans } = await openPlan("PROJ-1");
    await page.locator(".plan-page .cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/plan"));
    await page.keyboard.type("# Typed");
    await page.keyboard.press("ControlOrMeta+e");
    await view(page).getByRole("heading", { name: "Typed" }).waitFor();
    await saved;
    expect(plans.text("PROJ-1")).toBe("# Typed");

    await page.keyboard.press("ControlOrMeta+e");
    await editorLoaded(page.locator(".plan-page .md-editor"));
    await until(
      () => page.evaluate(() => (document.activeElement?.closest(".md-editor") ?? null) !== null),
      true,
      budget(10_000),
    );
    await page.keyboard.press("ControlOrMeta+e");
    await until(
      () => page.evaluate(() => document.activeElement?.className ?? ""),
      "markdown-view",
      budget(10_000),
    );
    await page.keyboard.press("ControlOrMeta+e");
    await editorLoaded(page.locator(".plan-page .md-editor"));
    expect(await editorText(page.locator(".plan-page .md-editor"))).toBe("# Typed");
  },
  60_000,
);

test.skipIf(!usable)(
  "a finished change's plan can be read too, and the keyboard goes back to its source and out again",
  async () => {
    const { page } = await openPlan("PROJ-DONE");
    await mode(page, "View").click();
    await view(page).focus();
    await page.keyboard.press("ControlOrMeta+e");
    await editorLoaded(page.locator(".plan-page .md-editor"));
    await page.keyboard.press("ControlOrMeta+e");
    await view(page).getByRole("heading", { name: "The plan" }).waitFor();
  },
  60_000,
);

/** The first line of the editor that is in sight, as shown. */
const topOfEditor = (page: Page): Promise<string> =>
  page.locator(".plan-page .md-editor").evaluate((editor) => {
    const edge = editor.querySelector(".cm-scroller")!.getBoundingClientRect().top;
    const lines = [...editor.querySelectorAll(".cm-line")];
    return lines.find((line) => line.getBoundingClientRect().bottom > edge + 2)?.textContent ?? "";
  });
/** The first block of the view that is in sight. */
const topOfView = (page: Page): Promise<string> =>
  view(page).evaluate((node) => {
    const edge = node.getBoundingClientRect().top;
    const blocks = [...node.querySelectorAll("[data-line]")];
    return blocks.find((block) => block.getBoundingClientRect().bottom > edge + 2)?.textContent ?? "";
  });

test.skipIf(!usable)(
  "switching goes on where the reader is, both ways",
  async () => {
    const { page } = await openPlan("PROJ-1");
    await mode(page, "View").click();
    // The top edge in the space between two paragraphs: the one below it is the one read.
    await view(page).evaluate((node) => {
      const line = [...node.querySelectorAll("p")].find((one) => one.textContent === "Line 40.")!;
      node.scrollTop += line.getBoundingClientRect().top - node.getBoundingClientRect().top - 6;
    });
    await until(() => topOfView(page), "Line 40.", budget(10_000));

    await mode(page, "Edit").click();
    await until(() => topOfEditor(page), "Line 40.", budget(10_000));

    // On, in the editor, and back: read and left in one step, so nothing scrolls in between.
    await page.locator(".plan-page .cm-scroller").evaluate((node) => node.scrollBy(0, -400));
    await until(async () => (await topOfEditor(page)) !== "Line 40.", true, budget(10_000));
    const there = await page.evaluate(() => {
      const editor = document.querySelector(".plan-page .md-editor")!;
      const edge = editor.querySelector(".cm-scroller")!.getBoundingClientRect().top;
      const lines = [...editor.querySelectorAll(".cm-line")];
      const top = lines.findIndex((line) => line.getBoundingClientRect().bottom > edge + 2);
      document.querySelector<HTMLElement>('[aria-label="document mode"] button:last-child')!.click();
      // An empty line belongs to the paragraph above it.
      return lines[top]!.textContent || lines[top - 1]!.textContent;
    });
    expect(there).toMatch(/^Line \d+\.$/);
    await until(() => topOfView(page), there, budget(10_000));

    // From the keyboard, what is typed next goes in where the reader is.
    await view(page).focus();
    await page.keyboard.press("ControlOrMeta+e");
    await until(() => topOfEditor(page), there, budget(10_000));
    await page.keyboard.type("Here: ");
    const typed = page.locator(".plan-page .cm-line", { hasText: "Here: " });
    expect(await typed.innerText()).toBe(`Here: ${there}`);
    const [line, editor] = [
      await typed.boundingBox(),
      await page.locator(".plan-page .md-editor").boundingBox(),
    ];
    expect(Math.abs(line!.y - editor!.y)).toBeLessThan(40);
  },
  60_000,
);

test.skipIf(!usable)(
  "the view comes back where it was left, and a button keeps the keyboard the chord once moved",
  async () => {
    const { page } = await openPlan("PROJ-1");
    await page.locator(".plan-page .cm-content").click();
    await page.keyboard.press("ControlOrMeta+e");
    await view(page).getByRole("heading", { name: "The plan" }).waitFor();
    await mode(page, "Edit").click();
    await editorLoaded(page.locator(".plan-page .md-editor"));
    await mode(page, "View").click();
    expect(await mode(page, "View").evaluate((node) => node === document.activeElement)).toBe(true);

    // To another view of the change at once: the scroll's own event may not have come.
    const strip = (name: string): Locator =>
      page.locator(".change-body").getByRole("button", { name }).last();
    await strip("Dashboard").waitFor();
    await view(page).evaluate((node) => {
      node.scrollTop = 600;
    });
    await strip("Dashboard").click();
    await view(page).waitFor({ state: "detached" });
    await strip("Plan").click();
    await until(() => view(page).evaluate((node) => Math.round(node.scrollTop)), 600, budget(10_000));
  },
  60_000,
);

const REPO = "/repos/api";
const documents: Readonly<Record<string, string>> = {
  "README.md": "# Read me\n\nSee [the guide](docs/guide.md) and ![a picture](logo.png).\n",
  "docs/guide.md": "# The guide\n\nAsk with [a prompt](../.corvi/check.prompt.md).\n",
  ".corvi/check.prompt.md": "---\nlabel: Check\n---\nBack to [the start](/README.md).\n",
  "main.ts": "export const a = 1;\n",
};
const checkoutFiles = (request: FakeRequest): unknown => {
  const review = `/api/ext/review/changes/${CHANGE.id}/`;
  if (request.path === `${review}shelves`) return [];
  if (request.path === `${review}local`)
    return { repo: REPO, name: "api", files: [], unpushed: 0, tracked: true };
  if (request.path === "/api/files/list") {
    if (request.search.get("root") !== "checkout" || request.search.get("dir")) return { entries: [] };
    return { entries: ["README.md", "main.ts"].map((name) => ({ name, path: name, kind: "file" })) };
  }
  if (request.path !== "/api/files/read") return undefined;
  const text = documents[request.search.get("file") ?? ""] ?? "";
  return { _tag: "Text", text, revision: "1", bytes: text.length } satisfies FileContent;
};

test.skipIf(!usable)(
  "a checkout's Markdown file reads as a document whose links open its files; other files have no View",
  async () => {
    const shown = {
      ...change,
      checkouts: [{ path: REPO, location: "new", branch: { kind: "change" } }],
    };
    const page = await open(`/changes/${CHANGE.id}/review`, {
      answers: {
        "/api/changes": [shown],
        [`/api/changes/${CHANGE.id}`]: shown,
        ...changePage(CHANGE.id, CHANGE.title),
        [`/api/changes/${CHANGE.id}/tabs`]: {
          tabs: [{ id: "review", title: "Files", extension: "review", layout: "full" }],
        },
      },
      handle: checkoutFiles,
    });
    await page.locator(".local").getByRole("tab", { name: "Files", exact: true }).click();
    const row = (path: string): Locator => page.locator(`.local .fb-tree [data-path="${path}"]`);
    await row("api").waitFor();
    if ((await row("api").getAttribute("aria-expanded")) !== "true") await row("api").click();

    await row("api/main.ts").click();
    await page.locator(".local .viewer.text .cm-content").waitFor();
    expect(await mode(page, "View").count()).toBe(0);

    await row("api/README.md").click();
    await mode(page, "View").click();
    await view(page).getByRole("heading", { name: "Read me" }).waitFor();
    // An image is named, not fetched.
    expect(await view(page).locator("img").count()).toBe(0);
    await view(page).getByRole("button", { name: "a picture" }).waitFor();
    await view(page).getByRole("button", { name: "the guide" }).click();
    await view(page).getByRole("heading", { name: "The guide" }).waitFor();
    expect(await page.locator(".local .viewer-path").innerText()).toContain("docs/guide.md");

    // A typed file has its own editor, and its View's links open files too.
    await view(page).getByRole("button", { name: "a prompt" }).click();
    await page.getByRole("group", { name: "editor view" }).getByRole("button", { name: "View" }).click();
    await view(page).getByRole("button", { name: "the start" }).click();
    await view(page).getByRole("heading", { name: "Read me" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "configuration files: a plain document has the switch, a typed one a View of its draft, a script none",
  async () => {
    const files = fakeConfigFiles({
      workspaces: {
        default: [
          ["notes.md", "# Notes\n"],
          ["prompts/check.prompt.md", "---\nlabel: Check\n---\nLook it over.\n"],
          ["scripts/run.script.md", "---\nlabel: Run\ntarget: new\n---\n# a comment\nbun run check\n"],
        ],
      },
    });
    const page = await open("/configuration", { handle: files.handle });
    await openConfigFile(page, "default/notes.md");
    await mode(page, "View").click();
    await view(page).getByRole("heading", { name: "Notes" }).waitFor();

    await openConfigFile(page, "default/prompts/check.prompt.md");
    const views = page.getByRole("group", { name: "editor view" });
    const editor = page.locator(".file-editor-body .md-editor");
    await editorLoaded(editor);
    await editor.locator(".cm-line").last().click();
    await page.keyboard.type("And **again**.");
    await views.getByRole("button", { name: "View" }).click();
    expect(await view(page).locator("strong").innerText()).toBe("again");
    expect(await view(page).locator(".markdown-frontmatter").innerText()).toContain("label: Check");
    await views.getByRole("button", { name: "Text" }).click();
    expect(await editorText(editor)).toContain("And **again**.");
    await views.getByRole("button", { name: "View" }).click();

    // The body of a script is a shell script: it opens as text whatever was chosen last.
    await page.getByRole("button", { name: "Cancel" }).click();
    await openConfigFile(page, "default/scripts/run.script.md");
    await editorLoaded(editor);
    expect(await views.getByRole("button").allInnerTexts()).toEqual(["Form", "Text"]);
    expect(await views.getByRole("button", { name: "Text" }).getAttribute("aria-pressed")).toBe("true");
  },
  60_000,
);

test.skipIf(!usable)(
  "a file Corvi ships can be read as a document",
  async () => {
    const page = await open("/configuration", { handle: fakeConfigFiles({ workspaces: {} }).handle });
    await openConfigFile(page, "Built-in/brief.prompt.md");
    await mode(page, "View").click();
    await view(page).locator(".markdown-frontmatter").waitFor();
    expect(await view(page).locator("p").count()).toBeGreaterThan(0);
  },
  60_000,
);

const typedFiles = {
  "prompts/check.prompt.md": "---\nlabel: Check\n---\nAs [the other](review/other.prompt.md) says.\n",
  "prompts/review/other.prompt.md": "---\nlabel: Other\n---\n# The other\n",
};

test.skipIf(!usable)(
  "a typed file switches by key, its draft with it, and its links open other files, with the way back",
  async () => {
    const files = fakeConfigFiles({ workspaces: { default: Object.entries(typedFiles) } });
    const page = await open("/configuration", { handle: files.handle });
    await openConfigFile(page, "default/prompts/check.prompt.md");
    const editor = page.locator(".file-editor-body .md-editor");
    await editorLoaded(editor);
    await editor.locator(".cm-line").last().click();
    await page.keyboard.type("# Mine");
    await page.keyboard.press("ControlOrMeta+e");
    await view(page).getByRole("heading", { name: "Mine" }).waitFor();
    await page.keyboard.press("ControlOrMeta+e");
    await editorLoaded(editor);
    expect(await editorText(editor)).toContain("# Mine");
    await page.keyboard.press("ControlOrMeta+e");

    // The link asks about the edits first, as every way out of a file does.
    page.once("dialog", (dialog) => void dialog.accept());
    await view(page).getByRole("button", { name: "the other" }).click();
    await view(page).getByRole("heading", { name: "The other" }).waitFor();
    expect(files.text({ workspace: "default" }, "prompts/check.prompt.md")).toContain("# Mine");

    await page.getByRole("button", { name: "Back to check" }).click();
    await view(page).getByRole("heading", { name: "Mine" }).waitFor();
  },
  60_000,
);
