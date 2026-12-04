import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { type Browser, type Locator, type Page } from "playwright";
import {
  closePages,
  openBrowser,
  testTempDir,
  startTestServer,
  stopTestServer,
  withPage,
} from "../helpers.ts";
import { editorText, fillEditor } from "../editor.ts";

/**
 * A file kind's form, through the page (the Actions page stands in for all four kinds: they share
 * the editor frame, `FieldForm` and the list's on/off switch). The Form view edits the same text
 * the Text view shows — only the field changed is rewritten, so a comment and a key the kind does
 * not know survive — and a row's switch turns a file off without opening it. The specs and the
 * edits themselves are pinned in packages/markdown/test/fields.test.ts; this is the product
 * surface.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const source = [
  "---",
  "# shown in the terminal menu",
  "label: Check",
  "kind: prompt",
  "description: for pi",
  "---",
  "Look it over.",
  "",
].join("\n");

const writeAction = async (text: string): Promise<void> => {
  const written = await fetch(`${url}/api/actions/files`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope: "global", id: "check", text }),
  });
  expect(written.status).toBe(200);
};

/** The file as the server reads it from disk now. */
const onDisk = async (): Promise<{ text: string; enabled?: boolean }> => {
  const listing = (await (await fetch(`${url}/api/actions/files`)).json()) as {
    files: { id: string; scope: string; text: string; enabled?: boolean }[];
  };
  const found = listing.files.find((file) => file.id === "check" && file.scope === "global");
  if (found === undefined) throw new Error("check.md is not listed");
  return found;
};

beforeAll(async () => {
  tmp = await testTempDir("field-form-page");
  ({ server, url } = await startTestServer(tmp));
}, 60_000);

afterAll(async () => {
  await closePages(browser, "field-form");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const openList = async (page: Page): Promise<void> => {
  await page.goto(`${url}/actions`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".actions-page");
};

const checkRow = (page: Page): Locator => page.locator(".widget p.file-row", { hasText: "check.md" });

test.skipIf(!usable)(
  "the form edits the fields of the same text, keeping what it does not know",
  async () => {
    await writeAction(source);
    await withPage(browser, async (page) => {
      await openList(page);
      await checkRow(page).getByRole("button", { name: "Edit" }).click();
      await page.waitForSelector(".actions-page.editing");
      await page.getByRole("button", { name: "Form", exact: true }).click();

      // Every field of the kind has a control, named by the field.
      const form = page.locator(".field-form");
      expect(await form.getByLabel("label").inputValue()).toBe("Check");
      await form.getByLabel("label").fill("Check it");
      await form.getByLabel("target").selectOption("agent");
      await form.getByRole("checkbox", { name: "Verification" }).check();
      await form.getByLabel("submit").check();

      // The documentation lights the field being edited.
      await page.waitForFunction(
        () => document.querySelector(".action-docs .field.at h4 code")?.textContent === "submit",
      );

      // The Text view shows the same draft: only the edited fields changed.
      await page.getByRole("button", { name: "Text", exact: true }).click();
      expect(await editorText(page.locator(".action-editor > .md-editor"))).toBe(
        [
          "---",
          "# shown in the terminal menu",
          "label: Check it",
          "kind: prompt",
          "description: for pi",
          "target: agent",
          "phases:",
          "  - Verification",
          "submit: true",
          "---",
          "Look it over.",
          "",
        ].join("\n"),
      );

      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForSelector(".actions-page:not(.editing)");
      expect((await onDisk()).text).toContain("# shown in the terminal menu\nlabel: Check it\n");
    });
  },
);

test.skipIf(!usable)(
  "the form steps aside for YAML it cannot read, and is remembered as chosen",
  async () => {
    await writeAction(source);
    await withPage(browser, async (page) => {
      await openList(page);
      await checkRow(page).getByRole("button", { name: "Edit" }).click();
      await page.waitForSelector(".actions-page.editing");
      await page.getByRole("button", { name: "Text", exact: true }).click();
      await fillEditor(page.locator(".action-editor > .md-editor"), "---\nlabel: [unclosed\n---\nbody");
      await page.getByRole("button", { name: "Form", exact: true }).click();
      expect(await page.locator(".field-form .hint").textContent()).toContain("not valid YAML");
      await page.getByRole("button", { name: "Cancel" }).click();

      // Opened again, the editor is on the view last chosen.
      await checkRow(page).getByRole("button", { name: "Edit" }).click();
      await page.waitForSelector(".field-form");
      expect(await page.locator(".field-form").getByLabel("label").inputValue()).toBe("Check");
    });
  },
);

test.skipIf(!usable)("a harness profile's lists, sections and body are edited in the form", async () => {
  const written = await fetch(`${url}/api/harness-profile-files`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      scope: "global",
      id: "lean",
      text: "---\nlabel: Lean\nbasedOnHarnessProfile: pi-bare\n---\nNotes.\n",
    }),
  });
  expect(written.status).toBe(200);
  await withPage(browser, async (page) => {
    await page.goto(`${url}/harnesses`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".harnesses-page");
    await page
      .locator(".widget p.file-row", { hasText: "lean.md" })
      .getByRole("button", { name: "Edit" })
      .click();
    await page.waitForSelector(".harnesses-page.editing");
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const form = page.locator(".field-form");

    // A list: one row per entry.
    await form.locator(".form-field.list").getByRole("button", { name: "+ add" }).click();
    await form.getByRole("textbox", { name: "enabledModels 1", exact: true }).fill("zai/glm-5.3");
    // A section: its mode and its names.
    await form.getByLabel("skills mode").selectOption("none");
    const skills = form.locator(".form-field.section", { hasText: "skills" });
    await skills.getByRole("button", { name: "+ add" }).first().click();
    await form.getByRole("textbox", { name: "skills include 1", exact: true }).fill("review");
    // The body: the Markdown below the frontmatter, not a field.
    await form.locator(".form-field.body .cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" More.");

    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".action-editor > .md-editor"))).toBe(
      [
        "---",
        "label: Lean",
        "basedOnHarnessProfile: pi-bare",
        "enabledModels:",
        "  - zai/glm-5.3",
        "skills:",
        "  mode: none",
        "  include:",
        "    - review",
        "---",
        "Notes. More.",
        "",
      ].join("\n"),
    );
  });
});

test.skipIf(!usable)("a row's switch turns a file off and on again, rewriting only that field", async () => {
  await writeAction(source);
  await withPage(browser, async (page) => {
    await openList(page);
    const toggle = checkRow(page).getByRole("switch");
    expect(await toggle.isChecked()).toBe(true);
    // The switch shows what the file says: it moves once the write lands.
    await toggle.click();
    await page.locator(".widget p.file-row.off", { hasText: "check.md" }).waitFor();
    const off = await onDisk();
    expect(off.enabled).toBe(false);
    expect(off.text).toBe(source.replace("description: for pi\n", "description: for pi\nenabled: false\n"));

    await toggle.click();
    await page.locator(".widget p.file-row.off", { hasText: "check.md" }).waitFor({ state: "detached" });
    const on = await onDisk();
    expect(on.enabled).toBeUndefined();
    expect(on.text).toBe(source);
  });
});
