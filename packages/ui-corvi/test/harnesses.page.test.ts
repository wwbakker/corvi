import { expect, test } from "bun:test";
import type {
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
  HarnessProfileSummaryDto,
} from "@corvi/contracts/harness-profiles";
import { budget } from "@corvi/test-support/wait";
import { change, settings } from "./page/answers.ts";
import { CHANGE } from "./page/server.ts";
import { fakeConfigFiles } from "./page/configFiles.ts";
import { openConfigFile } from "./page/configuration.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * A harness profile file in the Configuration view, the Settings defaults section and the wizard's harness choice,
 * through the page: the resolved view beside the editor, and a profile whose chain does not
 * resolve offered but not choosable. The view is the server's generator's (pinned in
 * apps/server/test/harnesses.test.ts, the route's `views=0` and refusals in
 * harnessProfiles.route.test.ts); here it is a fixed answer of its shape, and what is pinned is how
 * the page shows it. The new-terminal dialog and a broken harness's plain shell need real windows:
 * tests/integration/e2e/harnesses.page.test.ts.
 */
const { usable, open } = await usePageHarness("harnesses");

const source = [
  "---",
  "label: Review environment",
  "basedOnHarnessProfile: pi-bare",
  "---",
  "notes",
  "",
].join("\n");

/** `review-env` as the change's discovery resolves it: based on the built-in `pi-bare`, with
 * Corvi's own extension added to the environment it generates. */
const reviewEnv: HarnessProfileSummaryDto = {
  key: "workspace:harnesses/review-env",
  id: "harnesses/review-env",
  source: "workspace",
  label: "Review environment",
  harness: "pi",
  view: {
    key: "workspace:harnesses/review-env",
    id: "harnesses/review-env",
    label: "Review environment",
    source: "workspace",
    harness: "pi",
    chain: [
      {
        key: "workspace:harnesses/review-env",
        id: "harnesses/review-env",
        label: "Review environment",
        source: "workspace",
      },
      { key: "builtin:pi-bare", id: "pi-bare", label: "Bare Pi", source: "builtin" },
      { key: "builtin:pi", id: "pi", label: "Pi", source: "builtin" },
    ],
    generatedDir: "/home/me/.cache/corvi/harnesses/demo/workspace-default-review-env",
    instructions: { origin: "none" },
    sections: {
      extensions: {
        mode: "none",
        items: [
          {
            name: "corvi",
            state: "included",
            origin: "added-by-corvi",
            location: "corvi",
            byCorvi: true,
          },
        ],
      },
      // Named by the file itself, in and out: the state and its origin are the same word, said once.
      skills: {
        mode: "none",
        items: [
          { name: "adversarial-review", state: "included", origin: "included", location: "skills" },
          { name: "spiega", state: "excluded", origin: "excluded", location: "skills" },
        ],
      },
      packages: {
        mode: "none",
        items: [{ name: "pi-footer", state: "excluded", origin: "inherited", location: "settings" }],
      },
      mcp: { mode: "none", items: [] },
    },
    warnings: [],
  },
};

/** What the change's harness profile route answers: the built-ins and `review-env`. */
const forChange: HarnessProfileListResponseDto = {
  harnessProfiles: [
    { key: "builtin:pi", id: "pi", source: "builtin", label: "Pi", harness: "pi" },
    { key: "builtin:pi-bare", id: "pi-bare", source: "builtin", label: "Bare Pi", harness: "pi" },
    reviewEnv,
  ],
  skipped: [],
  selection: { userDefault: "builtin:pi", subagentDefault: "builtin:pi" },
};

test.skipIf(!usable)(
  "a harness profile file opens in Configuration beside its resolved view",
  async () => {
    const files = fakeConfigFiles({ workspaces: { default: [["harnesses/review-env.harness.md", source]] } });
    const page = await open("/configuration", {
      answers: { [`/api/changes/${CHANGE.id}/harness-profiles`]: forChange },
      handle: files.handle,
    });
    await openConfigFile(page, "default/harnesses/review-env.harness.md");
    await page.waitForSelector(".harness-docs");
    // The docs dock has its own scrollbar, independent of the Markdown editor.
    const dock = await page.locator(".harness-docs").evaluate((element) => ({
      overflow: getComputedStyle(element).overflowY,
      scrolls: element.scrollHeight > element.clientHeight,
    }));
    expect(dock.overflow).toBe("auto");
    expect(dock.scrolls).toBe(true);
    // The dock ends where the editor does: its own frame, never clipped by the window.
    const bottoms = await page.evaluate(() => ({
      editor: document.querySelector(".file-editor-body .md-editor")?.getBoundingClientRect().bottom,
      dock: document.querySelector(".harness-docs")?.getBoundingClientRect().bottom,
    }));
    expect(bottoms.dock).toBe(bottoms.editor);
    // The resolved view is the one for the active change: the chain reaches pi-bare and the
    // extensions section marks Corvi's own extension.
    await page.waitForFunction(
      () => (document.querySelector(".harness-view")?.textContent ?? "").includes("pi-bare"),
      undefined,
      { timeout: budget(10_000) },
    );
    const view = (await page.locator(".harness-view").textContent()) ?? "";
    expect(view).toContain("added by Corvi");
    expect(view).toContain("review-env");
    // The origin is said once per item, not "included · included".
    expect(view).not.toContain("included · included");
    expect(view).not.toContain("excluded · excluded");
    // …while an origin that differs from the state is said beside it.
    expect(view).toContain("excluded · inherited");
    expect(view).toContain("adversarial-review");
    // The field documentation is docked beside it and names the harness fields.
    const fields = await page.locator(".harness-docs .field-docs .field h4 code").allTextContents();
    expect(fields).toContain("harness");
    expect(fields).toContain("basedOnHarnessProfile");
    expect(fields).toContain("extensions");
    // Every control is named: docs toggle, save, cancel, delete.
    for (const name of ["Hide docs", "Cancel", "Save", "Delete"]) {
      expect(await page.getByRole("button", { name }).count()).toBeGreaterThan(0);
    }
  },
  60_000,
);

test.skipIf(!usable)(
  "Settings has Harness profile defaults",
  async () => {
    const page = await open("/settings#harness-defaults");
    await page.waitForSelector("text=Harness profile defaults");
    expect(await page.getByLabel("Shell panes").count()).toBe(1);
    expect(await page.getByLabel("New subagents").count()).toBe(1);
  },
  60_000,
);

test.skipIf(!usable)(
  "the wizard disables a harness whose chain does not resolve",
  async () => {
    const choices: HarnessProfileChoicesResponseDto = {
      harnessProfiles: [
        { key: "builtin:pi", id: "pi", source: "builtin", label: "Pi", harness: "pi" },
        {
          key: "workspace:bad-env",
          id: "bad-env",
          source: "workspace",
          label: "Bad environment",
          problem: 'unknown harness profile "missing" (chain: bad-env → missing)',
        },
      ],
      skipped: [],
    };
    const page = await open("/new", { answers: { "/api/harness-profiles": choices } });
    await page.waitForSelector(".wizard");
    const bad = page.getByLabel("new change harness").locator("option", { hasText: "Bad environment" });
    await bad.waitFor({ state: "attached", timeout: budget(10_000) });
    expect(await bad.count()).toBe(1);
    expect(await bad.isDisabled()).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "Settings defaults leave out a profile whose harness cannot run, and mark a selected one with why",
  async () => {
    const reason = "Claude Code is not installed here: `claude` is not on the PATH Corvi's panes get";
    const choices: HarnessProfileChoicesResponseDto = {
      harnessProfiles: [
        { key: "builtin:pi", id: "pi", source: "builtin", label: "Pi", harness: "pi" },
        {
          key: "builtin:claude",
          id: "claude",
          source: "builtin",
          label: "Claude Code",
          harness: "claude",
          unavailable: reason,
        },
      ],
      skipped: [],
    };
    const page = await open("/settings#harness-defaults", {
      answers: {
        "/api/harness-profiles": choices,
        "/api/settings": {
          ...settings,
          file: { ...settings.file, harnessProfileDefaults: { user: "builtin:claude" } },
        },
      },
    });
    await page.waitForSelector("text=Harness profile defaults");
    // Selected already: still shown, so it can be changed, with why it cannot run.
    const selected = page.getByLabel("Shell panes").locator("option", { hasText: "Claude Code" });
    await selected.waitFor({ state: "attached", timeout: budget(10_000) });
    expect(await selected.textContent()).toContain(reason);
    // Not selected: not offered.
    await page
      .getByLabel("New subagents")
      .locator("option", { hasText: "Pi" })
      .first()
      .waitFor({
        state: "attached",
        timeout: budget(10_000),
      });
    expect(await page.getByLabel("New subagents").locator("option", { hasText: "Claude Code" }).count()).toBe(
      0,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "typing harness: in a harness profile offers the server's harnesses",
  async () => {
    const files = fakeConfigFiles({ workspaces: { default: [["harnesses/review-env.harness.md", source]] } });
    const page = await open("/configuration", {
      answers: { [`/api/changes/${CHANGE.id}/harness-profiles`]: forChange },
      handle: files.handle,
    });
    await openConfigFile(page, "default/harnesses/review-env.harness.md");
    // The catalog answers after the editor opens: its ids must still reach the Text view.
    await page.locator(".cm-content .cm-line", { hasText: "label: Review environment" }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("harness: ");
    await page.keyboard.press("Control+Space");
    const offered = page.locator(".cm-tooltip-autocomplete li");
    await offered.first().waitFor({ timeout: budget(10_000) });
    // The editor sorts what it offers.
    expect((await offered.allTextContents()).sort()).toEqual(["claude", "pi"]);
  },
  60_000,
);

test.skipIf(!usable)(
  "the change's selects say why a default moved, each for its own kind, and mark a selected profile that cannot run",
  async () => {
    const note = "Pi is turned off in Settings › Harnesses, so Claude Code is the default";
    const reason = "Pi is turned off in Settings › Harnesses";
    const listed: HarnessProfileListResponseDto = {
      harnessProfiles: [
        { key: "builtin:pi", id: "pi", source: "builtin", label: "Pi", harness: "pi", unavailable: reason },
        { key: "builtin:claude", id: "claude", source: "builtin", label: "Claude Code", harness: "claude" },
      ],
      skipped: [],
      // Shell panes take the built-in default; new subagents a configured one, so they have no note.
      selection: { userDefault: "builtin:claude", subagentDefault: "builtin:pi", userDefaultNote: note },
    };
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: {
        [`/api/changes/${CHANGE.id}/harness-profiles`]: listed,
        "/api/changes": [{ ...change, subagentHarnessProfile: "builtin:pi" }],
        [`/api/changes/${CHANGE.id}`]: { ...change, subagentHarnessProfile: "builtin:pi" },
      },
    });
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.locator(".change-bar .menu-items").getByRole("button", { name: "Harness profiles…" }).click();
    const dialog = page.getByRole("dialog", { name: "change harness profiles" });
    const user = dialog.locator("label", { has: page.getByLabel("change user harness") });
    await user.locator(".hint").waitFor({ timeout: budget(10_000) });
    expect(await user.locator(".hint").textContent()).toBe(`${note}.`);
    const subagents = dialog.locator("label", { has: page.getByLabel("subagent harness", { exact: true }) });
    expect(await subagents.locator(".hint").count()).toBe(0);
    // The subagent profile selected for the change cannot run: still shown, with why.
    const selected = page
      .getByLabel("subagent harness", { exact: true })
      .locator("option", { hasText: "Pi" })
      .last();
    expect(await selected.textContent()).toContain(reason);
  },
  60_000,
);

test.skipIf(!usable)(
  "the docs beside a harness profile say why it cannot run here",
  async () => {
    const reason = "Pi is turned off in Settings › Harnesses";
    const files = fakeConfigFiles({ workspaces: { default: [["harnesses/review-env.harness.md", source]] } });
    const page = await open("/configuration", {
      answers: {
        [`/api/changes/${CHANGE.id}/harness-profiles`]: {
          ...forChange,
          harnessProfiles: forChange.harnessProfiles.map((one) =>
            one.key === reviewEnv.key ? { ...one, unavailable: reason } : one,
          ),
        },
      },
      handle: files.handle,
    });
    await openConfigFile(page, "default/harnesses/review-env.harness.md");
    const banner = page.locator(".harness-docs .error-banner", { hasText: reason });
    await banner.waitFor({ timeout: budget(10_000) });
    expect(await banner.count()).toBe(1);
  },
  60_000,
);
