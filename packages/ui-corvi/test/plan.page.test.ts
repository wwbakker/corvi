import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { budget, poll } from "@corvi/test-support/wait";
import { editorLoaded, editorText, fillEditor } from "./page/editor.ts";
import { fakeChanges } from "./page/changes.ts";
import { usePageHarness } from "./page/harness.ts";
import { fakePlans, type FakePlans } from "./page/plan.ts";

/**
 * The plan tab and the wizard's plan, through the page: `PLAN.md` as Markdown source in the
 * shared editor. The editor must show every character of the markup — colored, monospace —
 * keep its highlighting while typing, save through the existing debounce, follow the file when
 * it changes outside Corvi (asking before either text goes), and hold a finished change's plan
 * read-only. Tab adds a tab rather than leaving the editor. The tab rules are pinned in
 * web.test.ts, the meaning of the colors in markdownTheme.test.ts, and the plan route's revision
 * contract in apps/server/test/plan.route.test.ts; this is the product surface.
 *
 * The fake keeps the plans (`page/plan.ts`) under that contract; a change outside Corvi is the
 * fake's text moving on and its `changes` event, as the server announces an edit on disk.
 */
const { usable, open, fake } = await usePageHarness("plan");

/** The plan the change is created with: something every colored role touches, fenced code
 * included. */
const source = [
  "# The plan",
  "",
  "**bold** and *italic* and ~~struck~~ and `code` and [link](https://example.test)",
  "",
  "> quoted",
  "",
  "- one",
  "- two",
  "",
  "```json",
  '{ "id": "improve-plan-view", "state": "Ideation" }',
  "```",
  "",
  "```python",
  "def plan():",
  "    return True  # shaped as we go",
  "```",
  "",
  "```scala",
  "object Plan extends App { println(1) }",
  "```",
  "",
].join("\n");

/** What the typing test appends to the plan. */
const typed = "typed **more**";

/** The ideas the tests open: one with the plan above, one cancelled (its plan a record), and one
 * whose plan (`outside`) a test sets or edits outside Corvi. */
const openPlan = async (id: string, outside = "start text"): Promise<{ page: Page; plans: FakePlans }> => {
  const changes = fakeChanges([
    { id: "PROJ-1", title: "A plan", state: "Ideation" },
    { id: "PROJ-DONE", title: "A finished plan", state: "Cancelled" },
    { id: "PROJ-3", title: "PROJ-3", state: "Ideation" },
  ]);
  const plans = fakePlans(fake, { "PROJ-1": source, "PROJ-DONE": source, "PROJ-3": outside }, ["PROJ-DONE"]);
  const page = await open(`/changes/${id}/plan`, {
    handle: (request) => plans.handle(request) ?? changes.handle(request),
  });
  return { page, plans };
};

/** Wait for the plan's editor to hold the document. */
const loaded = (page: Page): Promise<void> => editorLoaded(page.locator(".plan-page .md-editor"));

/** Every syntax span's text with the computed style the tokens below assert on. Adjacent
 * ranges wearing exactly the same style merge into one span (the quote's space and word), so a
 * token is found by its trimmed text and asserted by its style. */
type Painted = {
  text: string;
  color: string;
  weight: string;
  style: string;
  decoration: string;
};

const painted = (page: Page): Promise<Painted[]> =>
  page.locator(".md-editor .cm-line span").evaluateAll((nodes) =>
    nodes.map((n) => {
      const s = getComputedStyle(n);
      return {
        text: n.textContent ?? "",
        color: s.color,
        weight: s.fontWeight,
        style: s.fontStyle,
        decoration: s.textDecorationLine,
      };
    }),
  );

/** A token's value in the form the painted spans report, resolved by the browser: the sheet is
 * what the editor follows, so a retuned token is a retuned expectation, not a broken test. */
const resolved = (page: Page, token: string): Promise<string> =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);

test.skipIf(!usable)(
  "the plan tab shows the markup as source: every character visible, colored like an editor",
  async () => {
    const { page, plans } = await openPlan("PROJ-1");
    await loaded(page);

    // The editor is the tab's content, exactly: the document is a surface inset from the
    // panel's edge (the views strip beyond it) by the page's margin (14px) and its hairline, and fills what it is given.
    // (Briefing the agent is the change's Actions menu now, so there is no floating button over
    // the corner.)
    const frame = await page.locator(".plan-page .md-editor").boundingBox();
    const panel = await page.locator(".change-panel").boundingBox();
    if (!frame || !panel) throw new Error("the plan editor did not lay out");
    expect(Math.abs(frame.x + frame.width - (panel.x + panel.width - 15))).toBeLessThan(5);
    expect(Math.abs(frame.y + frame.height - (900 - 15))).toBeLessThan(5);
    // The two tab rows are one block of chrome on this tab too: nothing between them.
    const bar = await page.locator(".change-bar").boundingBox();
    const tabs = await page.locator(".change-tabs").boundingBox();
    if (!bar || !tabs) throw new Error("the change's tab rows did not lay out");
    expect(Math.abs(bar.y + bar.height - tabs.y)).toBeLessThan(2);

    // Every character visible: what the editor shows is the file, markup and all.
    expect(await editorText(page.locator(".md-editor"))).toBe(source);
    expect(plans.text("PROJ-1")).toBe(source);

    // Colored like an editor colors it: structure in color, emphasis in weight/slant/strike,
    // the marks dim. The expected values are the theme's own tokens, resolved here: what is
    // pinned is that they reach the DOM, not which shade the default theme happens to use.
    const { text, heading, code, link, quote, mark } = {
      text: await resolved(page, "--text"),
      heading: await resolved(page, "--md-heading"),
      code: await resolved(page, "--md-code"),
      link: await resolved(page, "--md-link"),
      quote: await resolved(page, "--md-quote"),
      mark: await resolved(page, "--md-mark"),
    };
    const spans = await painted(page);
    const look = (text: string): Omit<Painted, "text"> | undefined => {
      const found = spans.find((s) => s.text.trim() === text);
      return (
        found && {
          color: found.color,
          weight: found.weight,
          style: found.style,
          decoration: found.decoration,
        }
      );
    };
    expect(look("#")).toEqual({ color: mark, weight: "400", style: "normal", decoration: "none" });
    expect(look("The plan")).toEqual({
      color: heading,
      weight: "700",
      style: "normal",
      decoration: "none",
    });
    expect(look("bold")).toEqual({
      color: text,
      weight: "700",
      style: "normal",
      decoration: "none",
    });
    expect(look("italic")).toEqual({
      color: text,
      weight: "400",
      style: "italic",
      decoration: "none",
    });
    expect(look("struck")).toEqual({
      color: text,
      weight: "400",
      style: "normal",
      decoration: "line-through",
    });
    expect(look("code")).toEqual({ color: code, weight: "400", style: "normal", decoration: "none" });
    expect(look("link")).toEqual({ color: link, weight: "400", style: "normal", decoration: "none" });
    expect(look("https://example.test")).toEqual({
      color: link,
      weight: "400",
      style: "normal",
      decoration: "none",
    });
    expect(look(">")).toEqual({ color: mark, weight: "400", style: "normal", decoration: "none" });
    expect(look("quoted")).toEqual({ color: quote, weight: "400", style: "italic", decoration: "none" });
    expect(look("-")).toEqual({ color: mark, weight: "400", style: "normal", decoration: "none" });
    // In a fence whose language the editor knows, the grammar colors the code through the same
    // roles: a key in the keyword blue, a literal purple, the punctuation around them dim —
    // `brace` and `separator` reach `punctuation` through their parents.
    expect(look('"id"')).toEqual({ color: heading, weight: "400", style: "normal", decoration: "none" });
    expect(look('"improve-plan-view"')).toEqual({
      color: link,
      weight: "400",
      style: "normal",
      decoration: "none",
    });
    expect(look("{")).toEqual({ color: mark, weight: "400", style: "normal", decoration: "none" });
    expect(look("}")).toEqual({ color: mark, weight: "400", style: "normal", decoration: "none" });
    // The other curated languages reach the same roles — a Lezer grammar (Python) and a legacy
    // stream parser (Scala) alike: keywords wear the keyword blue, comments the quote grey.
    expect(look("def")).toEqual({ color: heading, weight: "400", style: "normal", decoration: "none" });
    expect(look("object")).toEqual({ color: heading, weight: "400", style: "normal", decoration: "none" });
    expect(look("# shaped as we go")).toEqual({
      color: quote,
      weight: "400",
      style: "italic",
      decoration: "none",
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "typing keeps the highlighting and saves through the debounce",
  async () => {
    const { page, plans } = await openPlan("PROJ-1");
    await loaded(page);

    // Type on the document's empty last line (the plan ends in a newline).
    await page.locator(".md-editor .cm-line").last().click();
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/plan"));
    await page.keyboard.type(typed);
    await saved;

    // The new markup is highlighted as it is typed, and what was saved is what is shown.
    const spans = await painted(page);
    expect(spans.find((s) => s.text === "more")?.weight).toBe("700");
    expect(await editorText(page.locator(".md-editor"))).toBe(source + typed);
    expect(plans.text("PROJ-1")).toBe(source + typed);
  },
  60_000,
);

test.skipIf(!usable)(
  "the editor's affordances are there: a section folds and Ctrl-F finds",
  async () => {
    const { page } = await openPlan("PROJ-1");
    await loaded(page);

    // A heading folds its section at the gutter's mark — the fold ranges are the Markdown
    // grammar's own — and unfolds again. The mark is the gutter's span on foldable lines; the
    // gutter's hidden width-measuring spacer carries copies of every mark, so visible ones.
    await page.locator('.cm-foldGutter span[title="Fold line"]:visible').first().click();
    await page.locator(".cm-foldPlaceholder").first().waitFor();
    await page.locator('.cm-foldGutter span[title="Unfold line"]:visible').first().click();
    await page.waitForSelector(".cm-foldPlaceholder", { state: "detached" });

    // Find opens the search panel and finds the plan's own words. The shortcut needs the
    // editor's focus — the fold marks live outside its keymap.
    await page.locator(".md-editor .cm-content").click();
    await page.keyboard.press("ControlOrMeta+f");
    const panel = page.locator(".cm-panel");
    await panel.waitFor();
    // The panel commits on keystrokes (its field listens for keyup), so type the query.
    await panel.locator("input").first().pressSequentially("quoted");
    await page.locator(".cm-searchMatch").first().waitFor();
    await page.keyboard.press("Escape");
    await page.waitForSelector(".cm-panel", { state: "detached" });
  },
  60_000,
);

test.skipIf(!usable)(
  "a finished change's plan is a read-only record",
  async () => {
    // Finished the way an early change is: abandoned. Its plan is the record it left.
    const { page } = await openPlan("PROJ-DONE");
    await loaded(page);

    // The record is readable and uneditable: the markup is still all there.
    expect(await page.locator(".md-editor .cm-content").getAttribute("contenteditable")).toBe("false");
    expect(await editorText(page.locator(".md-editor"))).toBe(source);
  },
  60_000,
);

test.skipIf(!usable)(
  "the wizard's plan is the same editor, and its heading names the change",
  async () => {
    const page = await open("/new");
    await page.waitForSelector(".wizard-plan .md-editor");

    // Writing over the scaffold: the plan starts as a lone `# ` heading (config.ts), and the
    // person replaces it with their own.
    await editorLoaded(page.locator(".wizard-plan .md-editor"));
    await fillEditor(page.locator(".wizard-plan .md-editor"), "# Starting **plan**");

    expect(await editorText(page.locator(".wizard-plan .md-editor"))).toBe("# Starting **plan**");
    const spans = await painted(page);
    expect(spans.find((s) => s.text === "#")?.color).toBe(await resolved(page, "--md-mark"));
    expect(spans.find((s) => s.text === "plan")?.weight).toBe("700");

    // The heading is the title's one-way source: the read-only field follows it, and the id
    // follows the title until set by hand. (Scoped to the details form: the steps' dialogs carry
    // fields of their own with familiar names.)
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".wizard-sections .form input")].some(
        (i) => (i as HTMLInputElement).value === "starting-plan",
      ),
    );
    const details = page.locator(".wizard-sections .form");
    expect(await details.getByLabel("Title").inputValue()).toBe("Starting **plan**");
    expect(await details.getByLabel("Change id").inputValue()).toBe("starting-plan");

    // A bracket closes itself, and typing its end replaces the offered one.
    await page.keyboard.type(" (parens)");
    expect(await editorText(page.locator(".wizard-plan .md-editor"))).toBe("# Starting **plan** (parens)");
  },
  60_000,
);

test.skipIf(!usable)(
  "Tab adds a tab in the editor, and Escape-then-Tab moves on",
  async () => {
    const page = await open("/new");
    await page.waitForSelector(".wizard-plan .md-editor");
    // A line of the writer's own, over the seeded `# ` heading: what this test is about is where
    // a tab goes, not what the scaffold says.
    await editorLoaded(page.locator(".wizard-plan .md-editor"));
    await fillEditor(page.locator(".wizard-plan .md-editor"), "one");

    // A tab goes into the text, and the keystroke is consumed: the focus stays the editor's.
    await page.keyboard.press("Tab");
    expect(await editorText(page.locator(".wizard-plan .md-editor"))).toBe("one\t");
    expect(await page.evaluate(() => document.activeElement?.closest(".md-editor") !== null)).toBe(true);

    // Escape arms the way out — the next Tab moves on to the next control instead.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest(".md-editor") === null)).toBe(true);
  },
  60_000,
);

test.skipIf(!usable)(
  "the plan follows the file when it changes outside Corvi, and asks before either text goes",
  async () => {
    // The agent scenario: PLAN.md is edited on disk while the plan is open on screen. With
    // nothing being typed the text simply follows; with edits in flight the banner asks.
    const { page, plans } = await openPlan("PROJ-3");
    await loaded(page);
    expect(await editorText(page.locator(".plan-page .md-editor"))).toBe("start text");

    // The quiet case: nothing is being typed here, so the file's text simply arrives.
    plans.writeOutside("PROJ-3", "their quiet edit");
    await page.waitForFunction(
      () =>
        document.querySelector(".plan-page .cm-content")?.textContent?.includes("their quiet edit") ?? false,
      undefined,
      { timeout: budget(8_000) },
    );

    // The loud case: edits in flight are never overwritten — the banner asks, and "Keep
    // mine" is the deliberate overwrite.
    await fillEditor(page.locator(".plan-page .md-editor"), "my whole text");
    plans.writeOutside("PROJ-3", "their loud edit");
    const banner = page.locator(".stale-banner");
    await banner.waitFor({ timeout: budget(8_000) });
    await page.getByRole("button", { name: "Keep mine" }).click();
    await banner.waitFor({ state: "detached" });
    expect(plans.text("PROJ-3")).toBe("my whole text");

    // And "Reload" is the other answer: the file's text, the typing gone.
    await fillEditor(page.locator(".plan-page .md-editor"), "my second try");
    plans.writeOutside("PROJ-3", "their last word");
    await banner.waitFor({ timeout: budget(8_000) });
    await page.getByRole("button", { name: "Reload" }).click();
    await banner.waitFor({ state: "detached" });
    expect(await editorText(page.locator(".plan-page .md-editor"))).toBe("their last word");
  },
  60_000,
);

test.skipIf(!usable)(
  "the plan is where you left it: its scroll comes back",
  async () => {
    // In memory only: a fresh page — or a restart of the app — opens the document at the top
    // again (packages/ui-corvi/src/app-root/remember.ts).
    const long = Array.from({ length: 120 }, (_, i) => `paragraph ${i + 1}`).join("\n\n");
    const { page } = await openPlan("PROJ-3", long);

    // Every move of the plan's scroller, in order — what a failure below reports, so it says
    // what moved the scroll rather than only where it ended.
    await page.addInitScript(() => {
      const trace: string[] = [];
      Object.assign(window, { planScrollTrace: trace });
      const start = performance.now();
      document.addEventListener(
        "scroll",
        (event) => {
          const el = event.target;
          if (el instanceof HTMLElement && el.matches(".plan-page .cm-scroller")) {
            const at = Math.round(performance.now() - start);
            trace.push(`${at}ms top=${el.scrollTop} height=${el.scrollHeight} view=${el.clientHeight}`);
          }
        },
        true,
      );
    });
    const failWithTrace = async (holds: boolean, what: string): Promise<void> => {
      if (holds) return;
      const trace = await page.evaluate(() =>
        (window as unknown as { planScrollTrace: string[] }).planScrollTrace.join("\n"),
      );
      throw new Error(`${what}\nthe plan's scroll, event by event:\n${trace}`);
    };

    // The document itself, in the editor. Not "the placeholder is gone": that holds before the
    // plan page is there at all, and a scroll then lands in the empty editor still loading.
    const longLoaded = (): Promise<void> =>
      page.locator(".plan-page .cm-line", { hasText: "paragraph 1" }).first().waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await longLoaded();

    // Scroll the document well down…
    const scroller = page.locator(".plan-page .cm-scroller");
    const scrolled = await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
      return el.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    // …and let it come to rest: the freshly filled editor measures its lines and the scroll
    // settles with them, a line or so at a time — but it stays where the reader put it, give
    // or take those lines. What is remembered is where that leaves the reader.
    const rested = async (): Promise<number> => {
      let top = await scroller.evaluate((el) => el.scrollTop);
      for (let i = 0; i < 30; i++) {
        await Bun.sleep(150); // the sampling interval
        const now = await scroller.evaluate((el) => el.scrollTop);
        if (Math.abs(now - top) < 2) return now;
        top = now;
      }
      return top;
    };
    const left = await rested();
    await failWithTrace(
      Math.abs(left - scrolled) < 70,
      `scrolled to ${scrolled}, the plan came to rest at ${left}: the scroll did not stay put`,
    );

    // Leave for the dashboard and come back: the same place in the document, to the pixel. It
    // comes back as the rebuilt editor measures the remembered line, a frame or a few after it
    // is on the page, so wait for the place itself.
    const comeBack = async (): Promise<void> => {
      await page.waitForURL(`**/changes/PROJ-3/dashboard`);
      await page.locator('.tool-strip .tool-tab[title="Plan"]').click();
      await page.waitForURL("**/changes/PROJ-3");
      await longLoaded();
    };
    const cameBackTo = (place: number): Promise<number> =>
      poll(
        () => scroller.evaluate((el) => el.scrollTop),
        (top) => Math.abs(top - place) < 2,
        budget(5_000),
      );
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await comeBack();
    const restored = await cameBackTo(left);
    await failWithTrace(Math.abs(restored - left) < 2, `left the plan at ${left}, came back to ${restored}`);

    // Leaving the moment the reader has scrolled — before the scroll is announced — keeps that
    // place too: it is read as the editor goes. Within the lines already measured, so the place
    // is where the reader sees it.
    const moved = await scroller.evaluate((el) => {
      el.scrollTop -= 200;
      const top = el.scrollTop;
      document.querySelector<HTMLElement>('.tool-strip .tool-tab[title="Dashboard"]')?.click();
      return top;
    });
    await comeBack();
    const again = await cameBackTo(moved);
    await failWithTrace(
      Math.abs(again - moved) < 2,
      `left the plan at ${moved} at once, came back to ${again}`,
    );
  },
  60_000,
);
