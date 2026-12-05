import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import { budget } from "@corvi/test-support/wait";
import { CORVI_COLOURS, coloursOf, THEMES, type ThemeId } from "../src/domain/theme.ts";
import { change, changePage } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE } from "./page/server.ts";

/**
 * The themes through the UI: chosen in Settings, applied to the page at once without a reload,
 * remembered per device, every one dark with an opaque terminal well, the editor following a live
 * switch, and Spaces lighting the page from the open change's own pair.
 *
 * What a theme is made of stays in `styles.css`, so assertions that are about *following* a token
 * compare against the token's resolved value rather than a copy of it; only the vocabulary and the
 * id → pair mapping are pinned (`theme.test.ts`). That the app's `index.html` sets the stored theme
 * before the bundle runs, and that a real terminal follows a switch, are the app's page tests.
 */
const { usable, open, fake } = await usePageHarness("theme");

/** The cookie the page keeps the choice in (`src/app-root/prefs.ts`). */
const THEME_COOKIE = "corvi:theme";

/** An idea beside the fake's change: an idea keeps Corvi's own pair in Spaces. */
const IDEA = "idea";
const idea: ChangeWireDto = { ...change, id: IDEA, branch: IDEA, title: "An idea", state: "Ideation" };

const chooseByCookie = (page: Page, theme: ThemeId): Promise<void> =>
  page.context().addCookies([{ name: THEME_COOKIE, value: theme, url: fake().url }]);

/** Switch the page the way a theme switch does: the cookie this device keeps, and the attribute
 * every rule and reader follows. `chooseTheme` does the same two things in the app. */
const switchOnScreen = (page: Page, theme: ThemeId): Promise<void> =>
  page
    .evaluate((wanted) => {
      document.cookie = `corvi:theme=${wanted}; path=/; SameSite=Lax`;
      document.documentElement.dataset.theme = wanted;
    }, theme)
    .then(() => onScreen(page, theme));

const onScreen = (page: Page, theme: ThemeId): Promise<void> =>
  page
    .waitForFunction((wanted) => document.documentElement.dataset.theme === wanted, theme)
    .then(() => undefined);

/** A token's value as the sheet declared it (a hex, a colour-mix, a var reference). */
const rawToken = (page: Page, name: string): Promise<string> =>
  page.evaluate((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(), name);

/** A token's value in the form `getComputedStyle` reports colours (`rgb(...)`), resolved by the
 * browser rather than converted from a copy in the test. */
const resolvedToken = (page: Page, name: string): Promise<string> =>
  page.evaluate((token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, name);

interface RootTokens {
  readonly theme: string;
  readonly scheme: string;
  readonly well: string;
  readonly text: string;
  readonly bg: string;
  readonly meta: string;
}

/** The tokens a theme puts on the root, as the page resolved them. */
const rootTokens = (page: Page): Promise<RootTokens> =>
  page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const token = (name: string): string => style.getPropertyValue(name).trim();
    return {
      theme: document.documentElement.dataset.theme ?? "",
      scheme: style.colorScheme,
      well: token("--well"),
      text: token("--text"),
      bg: token("--bg"),
      meta: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? "",
    };
  });

/** A page on `path` with the theme stored first, as a device that chose it earlier has it. */
const openIn = async (theme: ThemeId, path: string): Promise<Page> => {
  const page = await open("/", {
    answers: {
      "/api/changes": [change, idea],
      [`/api/changes/${IDEA}`]: idea,
      ...changePage(IDEA, "An idea"),
    },
  });
  await chooseByCookie(page, theme);
  await page.goto(new URL(path, fake().url).href, { waitUntil: "domcontentloaded" });
  await onScreen(page, theme);
  return page;
};

test.skipIf(!usable)(
  "a theme is picked in Settings and applies without a reload",
  async () => {
    const page = await open("/settings");
    await page.waitForSelector(".settings-tree");
    await page.locator(".settings-tree").getByRole("button", { name: "Appearance", exact: true }).click();
    await page.waitForSelector(".theme-choices");

    // All of them, with Dusk marked as the default and on screen.
    expect(await page.locator(".theme-choice").count()).toBe(THEMES.length);
    expect(await page.locator(".theme-choice.current .name").textContent()).toContain("Dusk");
    expect(await page.locator(".theme-choice .badge").textContent()).toBe("default");
    await onScreen(page, "dusk");
    const before = await rootTokens(page);

    // A marker a reload would clear: picking a theme must not reload the page.
    await page.evaluate(() => {
      (window as Window & { corviSameDocument?: boolean }).corviSameDocument = true;
    });
    await page.locator(".theme-choice", { hasText: "Raven Black" }).click();
    await onScreen(page, "raven");
    expect(
      await page.evaluate(
        () => (window as Window & { corviSameDocument?: boolean }).corviSameDocument === true,
      ),
    ).toBe(true);

    // The tokens the page resolved are another theme's, and the browser chrome takes that theme's
    // base colour. The values themselves live in the sheet: what matters here is that they moved,
    // and that the meta tag and `--bg` agree.
    const after = await rootTokens(page);
    expect(after.theme).toBe("raven");
    expect(after.scheme).toBe("dark");
    expect(after.well).not.toBe(before.well);
    expect(after.text).not.toBe(before.text);
    expect(after.meta).toBe(after.bg);
    expect(await page.locator(".theme-choice.current .name").textContent()).toContain("Raven Black");
    expect(await page.getByRole("radio", { name: /Raven Black/ }).isChecked()).toBe(true);

    // The choice is this device's: it is still Raven Black on a fresh visit.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-tree");
    await onScreen(page, "raven");
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "every theme is dark and keeps the terminal's well opaque",
  async () => {
    for (const theme of THEMES) {
      const page = await openIn(theme.id, "/");
      const tokens = await rootTokens(page);
      expect(tokens.theme).toBe(theme.id);
      // No light theme: every one says so to the platform's controls.
      expect(tokens.scheme).toBe("dark");
      // The well is a solid colour — no alpha — in every theme, because a terminal's background
      // never has a translucent or blurred surface behind it.
      expect(tokens.well).toMatch(/^#[0-9a-f]{6}$/);
      expect(tokens.text).toMatch(/^#[0-9a-f]{6}$/);
      expect(tokens.meta).toBe(tokens.bg);
      await page.close();
    }
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "the plan editor follows a live theme switch",
  async () => {
    const page = await openIn("dusk", `/changes/${CHANGE.id}/plan`);
    await page.waitForSelector(".md-editor .cm-line");

    const heading = page.locator(".md-editor .cm-line span", { hasText: CHANGE.title }).first();
    const before = await heading.evaluate((element) => getComputedStyle(element).color);
    expect(before).toBe(await resolvedToken(page, "--md-heading"));

    // The editor is mounted; the switch happens under it. Its colours are the sheet's tokens, so it
    // follows without a reload or a re-render.
    const duskHeading = await rawToken(page, "--md-heading");
    await switchOnScreen(page, "raven");
    await page.waitForFunction(
      (previous) =>
        getComputedStyle(document.documentElement).getPropertyValue("--md-heading").trim() !== previous,
      duskHeading,
    );
    const after = await heading.evaluate((element) => getComputedStyle(element).color);
    expect(after).toBe(await resolvedToken(page, "--md-heading"));
    expect(after).not.toBe(before);
    expect(
      await page.locator(".md-editor .cm-content").evaluate((element) => getComputedStyle(element).color),
    ).toBe(await resolvedToken(page, "--text"));
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "reduced motion stills the sky as soon as it is asked for",
  async () => {
    const page = await openIn("dusk", "/");
    await page.waitForSelector(".sidebar");

    // Following, while the reader allows motion.
    await page.mouse.move(1200, 800);
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--sky-x") !== "");

    // The preference changes mid-session: the sky stops without waiting for a theme switch.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    await page.mouse.move(40, 40);
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--sky-x"))).toBe("");

    // And it comes back when the reader allows motion again. The media change and the pointer's
    // next move race for the same tick, so the move is retried until the handler is attached.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.mouse.move(600 + attempt, 300);
      const moved = await page.evaluate(() => document.documentElement.style.getPropertyValue("--sky-x"));
      if (moved !== "") break;
      await Bun.sleep(50);
    }
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--sky-x") !== "");
  },
  budget(60_000),
);

test.skipIf(!usable)(
  "Spaces lights the page from the change, and keeps Corvi's pair for ideas and the overview",
  async () => {
    const hues = (page: Page): Promise<{ a: string; b: string; swatch: string }> =>
      page.evaluate(() => {
        const swatch = document.querySelector(".sidebar .entry.change .swatch");
        return {
          a: document.documentElement.style.getPropertyValue("--hue-a"),
          b: document.documentElement.style.getPropertyValue("--hue-b"),
          swatch: swatch === null ? "missing" : getComputedStyle(swatch).display,
        };
      });

    // A change's pair comes from its id, from the fixed palette.
    const changePair = coloursOf(CHANGE.id, false);
    const page = await openIn("spaces", `/changes/${CHANGE.id}`);
    await page.waitForSelector(".sidebar .entry.change");
    const opened = await hues(page);
    expect({ a: opened.a, b: opened.b }).toEqual({ a: changePair.from, b: changePair.to });
    // The pair resolves: the tokens the mapping names are the ones the sheet writes, so the page's
    // light and the swatch beside the change's name are real colours, not a missing var().
    const painted = await page.evaluate(() => {
      const swatch = document.querySelector(".sidebar .entry.change .swatch");
      return {
        swatch: swatch === null ? "none" : getComputedStyle(swatch).backgroundImage,
        hue: getComputedStyle(document.documentElement).getPropertyValue("--hue-a").trim(),
      };
    });
    expect(painted.swatch).toContain("linear-gradient");
    expect(painted.hue).not.toBe("");
    // The same pair is drawn beside the change's name here, and only here.
    expect(opened.swatch).not.toBe("none");

    // An idea is not a job yet, so it keeps Corvi's own pair.
    await page.goto(new URL(`/changes/${IDEA}`, fake().url).href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".sidebar .entry.change");
    const ofIdea = await hues(page);
    expect({ a: ofIdea.a, b: ofIdea.b }).toEqual({ a: CORVI_COLOURS.from, b: CORVI_COLOURS.to });

    // The overview is painted by Corvi's pair too.
    await page.goto(fake().url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".sidebar");
    const overview = await hues(page);
    expect({ a: overview.a, b: overview.b }).toEqual({ a: CORVI_COLOURS.from, b: CORVI_COLOURS.to });

    // Outside Spaces the pair is still set (the theme's tokens read it), but no swatch is drawn.
    await chooseByCookie(page, "raven");
    await page.goto(new URL(`/changes/${CHANGE.id}`, fake().url).href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".sidebar .entry.change");
    await onScreen(page, "raven");
    expect((await hues(page)).swatch).toBe("none");
  },
  budget(60_000),
);
