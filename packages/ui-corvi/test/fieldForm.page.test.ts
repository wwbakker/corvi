import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { editorText, fillEditor } from "./page/editor.ts";
import { fakeFileStore, type FakeFileStore } from "./page/files.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A file kind's form, through the page (the Actions page stands in for all four kinds: they share
 * the editor frame, `FieldForm` and the list's on/off switch). The Form view edits the same text
 * the Text view shows — only the field changed is rewritten, so a comment and a key the kind does
 * not know survive — and a row's switch turns a file off without opening it. The specs and the
 * edits themselves are pinned in packages/markdown/test/fields.test.ts; this is the product
 * surface. The fake keeps the files (`page/files.ts`): what the page writes is what lands there.
 */
const { usable, open } = await usePageHarness("field-form");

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

/** The Actions page over a store holding `check.md` as `source`. */
const openList = async (): Promise<{ page: Page; actions: FakeFileStore }> => {
  const actions = fakeFileStore("/api/actions/files", "actions", [
    { scope: "global", id: "check", text: source },
  ]);
  const page = await open("/actions", { handle: actions.handle });
  await page.waitForSelector(".actions-page");
  return { page, actions };
};

/** The file as the page left it in the store. */
const stored = (actions: FakeFileStore): string => {
  const file = actions.file("global", "check");
  if (file === undefined) throw new Error("check.md is gone");
  return file.text;
};

const checkRow = (page: Page): Locator => page.locator(".widget p.file-row", { hasText: "check.md" });

test.skipIf(!usable)(
  "the form edits the fields of the same text, keeping what it does not know",
  async () => {
    {
      const { page, actions } = await openList();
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
      expect(stored(actions)).toContain("# shown in the terminal menu\nlabel: Check it\n");
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the form steps aside for YAML it cannot read, and is remembered as chosen",
  async () => {
    {
      const { page } = await openList();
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
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a harness profile's lists, sections and body are edited in the form",
  async () => {
    const profiles = fakeFileStore(
      "/api/harness-profile-files",
      "harnesses",
      [
        {
          scope: "builtin",
          id: "pi",
          text: "---\nlabel: Pi\nharness: pi\n---\nCorvi's default environment.\n",
        },
        {
          scope: "builtin",
          id: "pi-bare",
          text: "---\nlabel: Bare Pi\nbasedOnHarnessProfile: pi\nextensions: { mode: none }\nskills: { mode: none }\n---\nPi without skills and extensions.\n",
        },
        {
          scope: "global",
          id: "lean",
          text: "---\nlabel: Lean\nbasedOnHarnessProfile: pi-bare\n---\nNotes.\n",
        },
      ],
      { withKey: true },
    );
    const page = await open("/harnesses", { handle: profiles.handle });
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
  },
  60_000,
);

test.skipIf(!usable)(
  "a row's switch turns a file off and on again, rewriting only that field",
  async () => {
    const { page, actions } = await openList();
    const toggle = checkRow(page).getByRole("switch");
    expect(await toggle.isChecked()).toBe(true);
    // The switch shows what the file says: it moves once the write lands.
    await toggle.click();
    await page.locator(".widget p.file-row.off", { hasText: "check.md" }).waitFor();
    expect(stored(actions)).toBe(
      source.replace("description: for pi\n", "description: for pi\nenabled: false\n"),
    );

    await toggle.click();
    await page.locator(".widget p.file-row.off", { hasText: "check.md" }).waitFor({ state: "detached" });
    expect(stored(actions)).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "keepOpen follows notify in the form, and notify's choice is written as the file has it",
  async () => {
    const { page } = await openList();
    await checkRow(page).getByRole("button", { name: "Edit" }).click();
    await page.waitForSelector(".actions-page.editing");
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const form = page.locator(".field-form");
    const keepOpen = form.locator("#field-keepOpen");
    const notify = form.locator("#field-notify");
    expect(await keepOpen.isChecked()).toBe(false);
    // Called only on failure, a success's window is not kept: keepOpen stays off.
    await notify.selectOption("on-failure");
    expect(await keepOpen.isChecked()).toBe(false);
    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".action-editor > .md-editor"))).toContain("notify: on-failure\n");
    await page.getByRole("button", { name: "Form", exact: true }).click();

    // `false` picked (rather than the default entry) is written, as the YAML boolean.
    await notify.selectOption("false");
    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".action-editor > .md-editor"))).toContain("notify: false\n");
    await page.getByRole("button", { name: "Form", exact: true }).click();

    // `true` is the YAML boolean, not a quoted string, and keepOpen follows it.
    await notify.selectOption("true");
    expect(await keepOpen.isChecked()).toBe(true);
    await keepOpen.uncheck();

    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".action-editor > .md-editor"))).toContain(
      "notify: true\nkeepOpen: false\n",
    );
  },
  60_000,
);
