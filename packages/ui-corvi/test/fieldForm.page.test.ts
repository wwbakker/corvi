import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget, until } from "@corvi/test-support/wait";
import { editorText, fillEditor } from "./page/editor.ts";
import { fakeConfigFiles, type FakeConfigFiles } from "./page/configFiles.ts";
import { configRow, openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A file kind's form, through the page (a prompt in the Configuration view stands in for every
 * kind, and a script for its own `notify`: they share the editor frame, `FieldForm` and the row's Turn off). The Form view edits the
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

const CHECK = "default/prompts/check.prompt.md";
const RUN = "default/scripts/run.script.md";

/** The Configuration view over the default workspace holding `check.prompt.md` as `source`, and a
 * script beside it. */
const openList = async (): Promise<{ page: Page; files: FakeConfigFiles }> => {
  const files = fakeConfigFiles({
    workspaces: {
      default: [
        ["prompts/check.prompt.md", source],
        ["scripts/run.script.md", "---\nlabel: Run\ntarget: new\n---\nbun run check\n"],
      ],
    },
  });
  const page = await open("/configuration", { handle: files.handle });
  await configRow(page, "default").waitFor();
  return { page, files };
};

/** The file as the page left it. */
const stored = (files: FakeConfigFiles): string | undefined =>
  files.text({ workspace: "default" }, "prompts/check.prompt.md");

const editCheck = (page: Page): Promise<void> => openConfigFile(page, CHECK);

test.skipIf(!usable)(
  "the form edits the fields of the same text, keeping what it does not know",
  async () => {
    {
      const { page, files } = await openList();
      await editCheck(page);
      await page.getByRole("button", { name: "Form", exact: true }).click();

      // Every field of the kind has a control, named by the field.
      const form = page.locator(".field-form");
      expect(await form.getByLabel("label").inputValue()).toBe("Check");
      // The extension is the kind: there is no field for it, and an old file's `kind:` line is a key
      // the form does not know, kept as written.
      expect(await form.getByLabel("kind").count()).toBe(0);
      await form.getByLabel("label").fill("Check it");
      await form.getByLabel("target").selectOption("agent");
      await form.getByRole("checkbox", { name: "Verification" }).check();
      await form.getByLabel("submit").check();

      // The documentation lights the field being edited.
      await page.waitForFunction(
        () => document.querySelector(".field-docs .field.at h4 code")?.textContent === "submit",
      );

      // The Text view shows the same draft: only the edited fields changed.
      await page.getByRole("button", { name: "Text", exact: true }).click();
      expect(await editorText(page.locator(".file-editor-body > .md-editor"))).toBe(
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
        async () => stored(files)?.includes("# shown in the terminal menu\nlabel: Check it\n"),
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
      await fillEditor(page.locator(".file-editor-body > .md-editor"), "---\nlabel: [unclosed\n---\nbody");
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
    expect(await editorText(page.locator(".file-editor-body > .md-editor"))).toBe(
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
  "a container profile's ports are numbers in the form, and its mounts a row each, with their fields",
  async () => {
    const profiles = fakeConfigFiles({
      workspaces: {
        default: [
          [
            "containers/node.container.md",
            "---\nlabel: Node\nports: [3000]\nmounts:\n  - { source: ~/.cache/npm, target: /cache }\n---\nFROM node:24\n",
          ],
          [
            "containers/odd.container.md",
            "---\nlabel: Odd\nimage: x\nmounts:\n  - { source: /a, cache: true }\n---\n",
          ],
        ],
      },
    });
    const page = await open("/configuration", { handle: profiles.handle });
    await openConfigFile(page, "default/containers/node.container.md");
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const form = page.locator(".field-form");

    // A mount is a row with a control per field.
    expect(await form.getByRole("textbox", { name: "mounts 1 source", exact: true }).inputValue()).toBe(
      "~/.cache/npm",
    );
    expect(await form.getByRole("textbox", { name: "mounts 1 target", exact: true }).inputValue()).toBe(
      "/cache",
    );
    const mounts = form.locator(".form-field.list", { hasText: "mounts" });
    await mounts.getByRole("button", { name: "+ add" }).click();
    await form.getByRole("textbox", { name: "mounts 2 source", exact: true }).fill("~/.npmrc");
    await form.getByRole("checkbox", { name: "mounts 2 readOnly", exact: true }).check();
    // A port added in the form is written as a number, beside the one there was.
    const ports = form.locator(".form-field.list", { hasText: "ports" });
    await ports.getByRole("button", { name: "+ add" }).click();
    await form.getByRole("textbox", { name: "ports 2", exact: true }).fill("5173");

    await page.getByRole("button", { name: "Text", exact: true }).click();
    const text = await editorText(page.locator(".file-editor-body > .md-editor"));
    expect(text).toContain("ports: [ 3000, 5173 ]\n");
    // The list is written again whole: the mount that was there keeps its fields.
    expect(text).toContain(
      "mounts:\n  - source: ~/.cache/npm\n    target: /cache\n  - source: ~/.npmrc\n    readOnly: true\n",
    );

    // A mount with a key the form has no control for is shown, and left to the Text view.
    const odd = await open("/configuration", { handle: profiles.handle });
    await openConfigFile(odd, "default/containers/odd.container.md");
    await odd.getByRole("button", { name: "Form", exact: true }).click();
    const oddForm = odd.locator(".field-form");
    expect(await oddForm.getByLabel("mounts").innerText()).toContain("cache");
    expect(await oddForm.getByRole("textbox", { name: "mounts 1 source", exact: true }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "a row's menu turns a file off and on again, rewriting only that field",
  async () => {
    const { page, files } = await openList();
    await configRow(page, "default").click();
    await configRow(page, "default/prompts").click();
    const turn = async (item: string): Promise<void> => {
      await configRow(page, CHECK).click({ button: "right" });
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: item }).click();
    };
    await turn("Turn off");
    const off = source.replace("description: for pi\n", "description: for pi\nenabled: false\n");
    await until(async () => stored(files), off, budget(10_000));
    // The row shows what the file says once the write lands: faint.
    await page.locator(`.configuration-tree .fb-dimmed[data-path="${CHECK}"]`).waitFor();
    await turn("Turn on");
    await until(async () => stored(files), source, budget(10_000));
    await page.locator(`.configuration-tree .fb-dimmed[data-path="${CHECK}"]`).waitFor({ state: "detached" });
  },
  60_000,
);

test.skipIf(!usable)(
  "keepOpen follows notify in the form, and notify's choice is written as the file has it",
  async () => {
    const { page } = await openList();
    await openConfigFile(page, RUN);
    await page.getByRole("button", { name: "Form", exact: true }).click();
    const form = page.locator(".field-form");
    const keepOpen = form.locator("#field-keepOpen");
    const notify = form.locator("#field-notify");
    expect(await keepOpen.isChecked()).toBe(false);
    // Called only on failure, a success's window is not kept: keepOpen stays off.
    await notify.selectOption("on-failure");
    expect(await keepOpen.isChecked()).toBe(false);
    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".file-editor-body > .md-editor"))).toContain(
      "notify: on-failure\n",
    );
    await page.getByRole("button", { name: "Form", exact: true }).click();

    // `false` picked (rather than the default entry) is written, as the YAML boolean.
    await notify.selectOption("false");
    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".file-editor-body > .md-editor"))).toContain("notify: false\n");
    await page.getByRole("button", { name: "Form", exact: true }).click();

    // `true` is the YAML boolean, not a quoted string, and keepOpen follows it.
    await notify.selectOption("true");
    expect(await keepOpen.isChecked()).toBe(true);
    await keepOpen.uncheck();

    await page.getByRole("button", { name: "Text", exact: true }).click();
    expect(await editorText(page.locator(".file-editor-body > .md-editor"))).toContain(
      "notify: true\nkeepOpen: false\n",
    );
  },
  60_000,
);
