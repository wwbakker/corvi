import { expect, test } from "bun:test";
import { Result } from "effect";
import { parseHarnessProfileFile } from "@corvi/agents/harness-profile";
import type {
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
  HarnessProfileSummaryDto,
} from "@corvi/contracts/harness-profiles";
import { budget } from "@corvi/test-support/wait";
import { CHANGE } from "./page/server.ts";
import { fakeFileStore, type ParsedFile } from "./page/files.ts";
import { usePageHarness } from "./page/harness.ts";

/**
 * The Harness profiles page, the Settings defaults section and the wizard's harness choice,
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

/** A harness profile file as the server lists it. */
const parse = (text: string): ParsedFile => {
  const parsed = parseHarnessProfileFile(text);
  return Result.isSuccess(parsed)
    ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
    : { problems: parsed.failure.reasons };
};

/** `review-env` as the change's discovery resolves it: based on the built-in `pi-bare`, with
 * Corvi's own extension added to the environment it generates. */
const reviewEnv: HarnessProfileSummaryDto = {
  key: "global:review-env",
  id: "review-env",
  source: "global",
  label: "Review environment",
  harness: "pi",
  view: {
    key: "global:review-env",
    id: "review-env",
    label: "Review environment",
    source: "global",
    harness: "pi",
    chain: [
      { key: "global:review-env", id: "review-env", label: "Review environment", source: "global" },
      { key: "builtin:pi-bare", id: "pi-bare", label: "Bare Pi", source: "builtin" },
      { key: "builtin:pi", id: "pi", label: "Pi", source: "builtin" },
    ],
    generatedDir: "/home/me/.cache/corvi/harnesses/demo/global-review-env",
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
  "the Harness profiles page edits a file beside its resolved view",
  async () => {
    const files = fakeFileStore(
      "/api/harness-profile-files",
      "harnesses",
      [{ scope: "global", id: "review-env", text: source }],
      { withKey: true, parse },
    );
    const page = await open("/harnesses", {
      answers: { [`/api/changes/${CHANGE.id}/harness-profiles`]: forChange },
      handle: files.handle,
    });
    await page.waitForSelector(".harnesses-page");
    // The cards share the Actions/Subagents rhythm.
    const gaps = await page
      .locator(".harnesses-page > .widget")
      .evaluateAll((cards) =>
        cards
          .slice(1)
          .map(
            (card, index) => card.getBoundingClientRect().top - cards[index]!.getBoundingClientRect().bottom,
          ),
      );
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((gap) => gap >= 16)).toBe(true);
    const row = page.locator(".widget p", { hasText: "review-env.md" }).first();
    await row.getByRole("button", { name: "Edit" }).click();
    await page.waitForSelector(".harnesses-page.editing");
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
      editor: document.querySelector(".action-editor .md-editor")?.getBoundingClientRect().bottom,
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
    const fields = await page.locator(".harness-docs .action-docs .field h4 code").allTextContents();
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
          key: "global:bad-env",
          id: "bad-env",
          source: "global",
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
