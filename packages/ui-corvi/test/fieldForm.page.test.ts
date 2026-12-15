import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget, until } from "@corvi/test-support/wait";
import { editorText, fillEditor } from "./page/editor.ts";
import { fakeConfigFiles, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A file kind's form, through the page (an action in the Configuration view stands in for every
 * kind: they share the editor frame, `FieldForm` and the row's Turn off). The Form view edits the
 * same text the Text view shows — only the field changed is rewritten, so a comment and a key the
 * kind does not know survive — and a row's menu turns a file off without opening it. The specs and
 * the edits themselves are pinned in packages/markdown/test/fields.test.ts; this is the product
 * surface. The fake keeps the files (`page/configFiles.ts`): what the page writes is what lands
 * there.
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

const CHECK = "default/actions/check.prompt.md";

/** The Configuration view over the default workspace holding `check.prompt.md` as `source`. */
const openList = async (): Promise<{ page: Page; actions: FakeConfigFiles }> => {
  const actions = fakeConfigFiles({ workspaces: { default: [["actions/check.prompt.md", source]] } });
  const page = await open("/configuration", { handle: actions.handle });
  await configRow(page, "default").waitFor();
  return { page, actions };
};

/** The file as the page left it. */
const stored = (actions: FakeConfigFiles): string | undefined =>
  actions.text({ workspace: "default" }, "actions/check.prompt.md");

const editCheck = (page: Page): Promise<void> => openConfigFile(page, CHECK);

test.skipIf(!usable)(
  "the form edits the fields of the same text, keeping what it does not know",
  async () => {
    {
      const { page, actions } = await openList();
      await editCheck(page);
      await page.getByRole("button", { name: "Form", exact: true }).click();

      // Every field of the kind has a control, named by the field.
      const form = page.locator(".field-form");
      expect(await form.getByLabel("label").inputValue()).toBe("Check");
      // The extension is the kind: a prompt's form offers no other.
      const kinds = await form
        .getByLabel("kind")
        .locator("option")
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      expect(kinds.filter((value) => value !== "")).toEqual(["prompt"]);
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
      await until(
        async () => stored(actions)?.includes("# shown in the terminal menu\nlabel: Check it\n"),
        true,
        budget(10_000),
      );
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "the form steps aside for YAML it cannot read, and is remembered as chosen",
  async () => {
    {
      const { page } = await openList();
      await editCheck(page);
      await page.getByRole("button", { name: "Text", exact: true }).click();
      await fillEditor(page.locator(".action-editor > .md-editor"), "---\nlabel: [unclosed\n---\nbody");
      await page.getByRole("button", { name: "Form", exact: true }).click();
      expect(await page.locator(".field-form .hint").textContent()).toContain("not valid YAML");
      await page.getByRole("button", { name: "Cancel" }).click();

      // Opened again, the editor is on the view last chosen.
      await page.reload({ waitUntil: "domcontentloaded" });
      await editCheck(page);
      await page.waitForSelector(".field-form");
      expect(await page.locator(".field-form").getByLabel("label").inputValue()).toBe("Check");
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "a harness profile's lists, sections and body are edited in the form",
  async () => {
    const profiles = fakeConfigFiles({
      workspaces: {
        default: [
          ["harnesses/lean.harness.md", "---\nlabel: Lean\nbasedOnHarnessProfile: pi-bare\n---\nNotes.\n"],
        ],
      },
    });
    const page = await open("/configuration", { handle: profiles.handle });
    await openConfigFile(page, "default/harnesses/lean.harness.md");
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
  "a row's menu turns a file off and on again, rewriting only that field",
  async () => {
    const { page, actions } = await openList();
    await configRow(page, "default").click();
    await configRow(page, "default/actions").click();
    const turn = async (item: string): Promise<void> => {
      await configRow(page, CHECK).click({ button: "right" });
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: item }).click();
    };
    await turn("Turn off");
    const off = source.replace("description: for pi\n", "description: for pi\nenabled: false\n");
    await until(async () => stored(actions), off, budget(10_000));
    // The row shows what the file says once the write lands: faint.
    await page.locator(`.configuration-tree .fb-dimmed[data-path="${CHECK}"]`).waitFor();
    await turn("Turn on");
    await until(async () => stored(actions), source, budget(10_000));
    await page.locator(`.configuration-tree .fb-dimmed[data-path="${CHECK}"]`).waitFor({ state: "detached" });
  },
  60_000,
);

test.skipIf(!usable)(
  "keepOpen follows notify in the form, and notify's choice is written as the file has it",
  async () => {
    const { page } = await openList();
    await editCheck(page);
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
