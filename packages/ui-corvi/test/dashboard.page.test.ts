import { expect, test } from "bun:test";
import type { Page } from "playwright";
import type { CardInfoDto, WidgetDto } from "@corvi/contracts/api";
import { settleLayout } from "@corvi/test-support/browser";
import { budget, until } from "@corvi/test-support/wait";
import { fakeChanges } from "./page/changes.ts";
import { editorText, fillEditor } from "./page/editor.ts";
import { usePageHarness } from "./page/harness.ts";
import { fakeNotes } from "./page/notes.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * A change's dashboard: the editors its cards offer, the notes card (its unsaved marker, its grip,
 * and whose notes it shows when you switch changes), and how a long ticket title is laid out. Which
 * cards are editable is the server's (`apps/server/test/cards.test.ts`), and so is keeping the notes
 * (`apps/server/test/notes.test.ts`). The dashboard's columns are in `page.test.ts`.
 */
const { usable, open } = await usePageHarness("dashboard");

const ONE = { id: "PROJ-1", title: "First change", state: "Implementation" } as const;
const TWO = { id: "PROJ-2", title: "Second change", state: "Implementation" } as const;
const DONE = { id: "PROJ-DONE", title: "Finished change", state: "Cancelled" } as const;

/** One change's dashboard, with `handle` answering before the changes and their empty notes do. */
const openDashboard = (
  id: string,
  handle: FakeHandler = () => undefined,
  viewport?: { readonly width: number; readonly height: number },
): Promise<Page> => {
  const changes = fakeChanges([ONE, TWO, DONE]);
  const notes = fakeNotes({ [ONE.id]: "", [TWO.id]: "", [DONE.id]: "" });
  return open(
    `/changes/${id}/dashboard`,
    {
      handle: async (request) => (await handle(request)) ?? notes.handle(request) ?? changes.handle(request),
    },
    viewport === undefined ? {} : { viewport },
  );
};

/** The cards a fresh install's workspace draws, as the server declares them: three with an editor. */
const EDITABLE: readonly CardInfoDto[] = [
  { name: "git", title: "Local changes", perRepo: true, column: "right", editable: true },
  { name: "jira", title: "Jira", perRepo: false, column: "right", editable: true },
  { name: "github-issues", title: "GitHub issues", perRepo: false, column: "right", editable: true },
];

/** Those cards, empty, on every change; and Jira's picker, with no issue to pick. */
const editable: FakeHandler = (request) => {
  if (request.path === "/api/ext/jira/issues") return { issues: [], sprints: [] };
  const at = /^\/api\/changes\/[^/]+\/cards(?:\/([^/]+))?$/.exec(request.path);
  if (at === null) return undefined;
  if (at[1] === undefined) return EDITABLE;
  const card = EDITABLE.find((one) => one.name === at[1]);
  return card === undefined
    ? undefined
    : ({
        integration: card.name,
        title: card.title,
        state: "none",
        summary: "",
        items: [],
      } satisfies WidgetDto);
};

test.skipIf(!usable)(
  "the cards offer their editors, and a finished change offers none",
  async () => {
    const page = await openDashboard(ONE.id, editable);
    await page.waitForSelector(".widget");

    // The three cards that own something editable: the repository list and the two ticket links.
    await page.waitForSelector('button[title="Edit Local changes"]');
    expect(await page.locator('button[title="Edit Jira"]').count()).toBe(1);
    expect(await page.locator('button[title="Edit GitHub issues"]').count()).toBe(1);

    // The editor opens over its picker, and Escape closes it again.
    await page.locator('button[title="Edit Jira"]').click();
    await page.waitForSelector("dialog[open] .issues");
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog[open]", { state: "hidden" });

    // A finished change is a record: nothing on its page offers an edit.
    const closed = await openDashboard(DONE.id, editable);
    await closed.waitForSelector(".widget");
    await closed.getByRole("heading", { name: "Jira" }).waitFor();
    expect(await closed.locator('button[title^="Edit "]').count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "the unsaved marker does not resize the notes card",
  async () => {
    // The marker sits in the heading's flex line and comes and goes as you type, so any size or
    // margin it contributes changes the height of the heading — and of what the card contains —
    // on every keystroke. It must be smaller than the title and take no space of its own. The
    // boxes measured are the ones the marker can move: the heading and the editor.
    const page = await openDashboard(ONE.id);
    const card = page.locator(".widget:has(.md-editor)");
    await card.waitFor();
    const heading = card.locator("h3");
    const editor = card.locator(".md-editor");
    await editor.locator(".cm-content").waitFor();
    // A sibling card's first read, or the bundled font, can settle after the card appears;
    // measuring the marker against that would be measuring the page, not the marker.
    await settleLayout(page);
    const headingHeight = (): Promise<number> => heading.evaluate((h) => h.getBoundingClientRect().height);
    const editorHeight = (): Promise<number> =>
      editor.evaluate((section) => section.getBoundingClientRect().height);

    const before = { heading: await headingHeight(), editor: await editorHeight() };
    await fillEditor(editor, "a note");
    await card.locator("h3 .summary", { hasText: "unsaved" }).waitFor();
    await settleLayout(page);

    expect(await headingHeight()).toBe(before.heading);
    expect(await editorHeight()).toBe(before.editor);
    const sizes = await heading.evaluate((h) => ({
      title: parseFloat(getComputedStyle(h).fontSize),
      marker: parseFloat(getComputedStyle(h.querySelector(".summary")!).fontSize),
    }));
    expect(sizes.marker).toBeLessThan(sizes.title);
  },
  60_000,
);

test.skipIf(!usable)(
  "the notes editor is still yours to resize",
  async () => {
    // The textarea it replaced had a resize grip, and a long note deserves more than one fixed
    // window: the corner drags the box taller and the text scrolls inside it.
    const page = await openDashboard(ONE.id);
    const editor = page.locator(".widget:has(.md-editor) .md-editor");
    await editor.waitFor();
    const before = await editor.boundingBox();
    if (!before) throw new Error("the notes editor did not lay out");
    await page.mouse.move(before.x + before.width - 1, before.y + before.height - 1);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width - 1, before.y + before.height + 80, { steps: 5 });
    await page.mouse.up();
    const after = await editor.boundingBox();
    if (!after) throw new Error("the notes editor went away");
    expect(after.height).toBeGreaterThan(before.height + 40);
  },
  60_000,
);

test.skipIf(!usable)(
  "a long ticket title wraps inside its card, and an identity label stays whole",
  async () => {
    // A ticket row's label is prose — Jira's `PROJ-123 <summary>`, GitHub's `#123 <title>` — in a row
    // whose label was styled for an identifier. It must wrap rather than widen the card. Beside it,
    // a shipped identity row (a repository name beside its long status and path) must keep its label
    // on one line: the detail may never take the label's line away. Every width the
    // dashboard lays out at is measured, from a wide panel to the narrowest.
    const cardTitle = "Long ticket";
    const longLabel =
      "PROJ-123 When the deployment fails because the configuration file references a secret that is " +
      "missing from the environment the error message repeats the whole path and the token " +
      "unbreakabletokenwithoutanyspacesatallthatcannotfitonasinglelineanywhere";
    const identityLabel = "corvi-shot-src";
    // A shipped identity row: the repository name beside its state and path. The path is long
    // enough to wrap, which is what the detail is for.
    const identityDetail = "clean, no upstream · /Users/me/.corvi/changes/PROJ-123/checkouts/corvi-shot-src";
    type LabelLayout = {
      readonly scrollWidth: number;
      readonly clientWidth: number;
      readonly height: number;
      readonly lineHeight: number;
      readonly lines: number;
      readonly text: string;
      readonly textOverflow: string;
    };
    type Layout = {
      readonly prose: LabelLayout;
      readonly identity: LabelLayout;
      readonly cardStaysInPage: boolean;
      readonly pageScrollWidth: number;
      /** The layout viewport: narrower than `window.innerWidth` when a classic scrollbar is drawn,
       * so it is the width a page must not overflow. */
      readonly layoutWidth: number;
    };

    const page = await openDashboard(
      ONE.id,
      (request) => {
        if (request.path === `/api/changes/${ONE.id}/cards`)
          return [
            { name: "long-ticket", title: cardTitle, perRepo: false, column: "right" },
          ] satisfies CardInfoDto[];
        if (request.path !== `/api/changes/${ONE.id}/cards/long-ticket`) return undefined;
        return {
          integration: "jira",
          title: cardTitle,
          state: "ok",
          summary: "",
          items: [
            { label: longLabel, detail: "Open" },
            { label: identityLabel, detail: identityDetail },
          ],
        } satisfies WidgetDto;
      },
      { width: 1440, height: 900 },
    );
    const measure = (): Promise<Layout | null> =>
      page.evaluate(
        ({ title, identity }: { title: string; identity: string }) => {
          const card = [...document.querySelectorAll<HTMLElement>(".widget")].find((widget) =>
            (widget.querySelector("h3")?.textContent ?? "").includes(title),
          );
          const rowOf = (prefix: string): HTMLElement | null =>
            [...(card?.querySelectorAll<HTMLElement>(".item .label") ?? [])].find((label) =>
              (label.textContent ?? "").startsWith(prefix),
            ) ?? null;
          const prose = rowOf("PROJ-123");
          const identityLabel = rowOf(identity);
          if (!card || !prose || !identityLabel) return null;
          const layout = (label: HTMLElement): LabelLayout => {
            const box = label.getBoundingClientRect();
            const style = getComputedStyle(label);
            // A range over the label's own contents reports one rect per line box, which a block's
            // own rect cannot.
            const range = document.createRange();
            range.selectNodeContents(label);
            const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
            return {
              scrollWidth: label.scrollWidth,
              clientWidth: label.clientWidth,
              height: box.height,
              lineHeight: Number.parseFloat(style.lineHeight),
              lines: lines.size,
              text: label.textContent ?? "",
              textOverflow: style.textOverflow,
            };
          };
          // The panel is clipped to its width, so the dashboard's own scroller is what says
          // whether anything inside it is wider than the room it has.
          const panel = document.querySelector<HTMLElement>(".change-panel");
          const scroller = document.querySelector<HTMLElement>(".change-panel .widgets-fieldset");
          return {
            prose: layout(prose),
            identity: layout(identityLabel),
            cardStaysInPage:
              card.getBoundingClientRect().right <= (panel?.getBoundingClientRect().right ?? 0) + 0.5,
            pageScrollWidth: scroller?.scrollWidth ?? Number.POSITIVE_INFINITY,
            layoutWidth: scroller?.clientWidth ?? 0,
          };
        },
        { title: cardTitle, identity: identityLabel },
      );

    const check = async (width: number): Promise<void> => {
      // This change has no terminal, so its view has the whole page: the panel is sized itself.
      await page.locator(".change-panel").evaluate((panel, w) => {
        Object.assign((panel as HTMLElement).style, { flex: "none", width: `${String(w)}px` });
      }, width);
      // The reflow is what the measurement depends on: waited for rather than slept through.
      await settleLayout(page);
      const layout = await measure();
      if (!layout) throw new Error(`the stubbed ticket card did not render at ${width}px`);
      // The prose label wraps: it fits its own box, is all there, and is more than one line.
      expect(layout.prose.scrollWidth).toBeLessThanOrEqual(layout.prose.clientWidth);
      expect(layout.prose.text).toBe(longLabel);
      expect(layout.prose.textOverflow).not.toBe("ellipsis");
      expect(layout.prose.lines).toBeGreaterThan(1);
      expect(layout.prose.height).toBeGreaterThan(layout.prose.lineHeight);

      // The identity label is whole: one line, its own height, not squeezed into the detail.
      expect(layout.identity.text).toBe(identityLabel);
      expect(layout.identity.lines).toBe(1);
      expect(layout.identity.height).toBeLessThanOrEqual(layout.identity.lineHeight + 0.5);
      expect(layout.identity.scrollWidth).toBeLessThanOrEqual(layout.identity.clientWidth);

      // Neither the card nor the page reaches past the layout viewport.
      expect(layout.cardStaysInPage).toBe(true);
      expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.layoutWidth);
    };

    await page.locator(".widget", { hasText: cardTitle }).first().waitFor({ timeout: 15_000 });
    await page.locator(".column.documents .md-editor").waitFor({ timeout: 15_000 });
    await check(900);
    await check(640);
    await check(560);
    // The narrowest panel there is: still nothing past its edge.
    await check(320);
  },
  60_000,
);

test.skipIf(!usable)(
  "switching changes shows the new change's notes, not the one just left",
  async () => {
    // A change's notes are its own: the change you open must show them, not the ones you were
    // typing into the change you left. The read is asynchronous, so this waits for what ends up
    // on screen rather than for a single tick.
    const left = "notes of the change you leave";
    const opened = "notes of the change you open";
    const notesOf = fakeNotes({ [ONE.id]: left, [TWO.id]: opened });

    const page = await openDashboard(ONE.id, notesOf.handle);
    const notes = page.locator(".md-editor");
    await notes.waitFor();
    // The load is asynchronous like every other, so these wait for the page's own answer.
    const notesAre = (want: string): Promise<unknown> =>
      until(async () => editorText(notes), want, budget(5_000), 50);
    await notesAre(left);

    // Type into it, then switch before the debounced save has landed: the in-flight text must not
    // be inherited by the change you open.
    await fillEditor(notes, "typed into the change you leave");
    await page.locator(".sidebar .entry.change", { hasText: TWO.title }).click();
    await page.waitForFunction((want) => location.pathname === `/changes/${want}`, TWO.id);
    // A change opens on its plan now; its notes are on the dashboard beside it.
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.waitForURL(`**/changes/${TWO.id}/dashboard`);
    await notesAre(opened);

    // Leaving flushed: the card going away wrote what was typed into the change you left, without
    // waiting for the debounce.
    await until(async () => notesOf.text(ONE.id), "typed into the change you leave", budget(5_000), 50);
  },
  60_000,
);

test.skipIf(!usable)(
  "a read from the change you left does not land on the one you opened",
  async () => {
    // The load is asynchronous, so a change's notes can still be on their way when you switch.
    // The card that asked for them is the one that must take the answer: a response from the
    // change you left, arriving after the new change's, would otherwise write its text into the
    // notes you are now looking at — and nothing would read them again until the page remounts.
    const notesOf = fakeNotes({
      [ONE.id]: "notes of the change you leave",
      [TWO.id]: "notes of the change you open",
    });
    // Held until the switch has happened, which is the race: a slow read, not a wrong one.
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow: FakeHandler = async (request) => {
      if (request.path === `/api/ext/notes/changes/${ONE.id}/notes`) await held;
      return notesOf.handle(request);
    };

    const page = await openDashboard(ONE.id, slow);
    await page.locator(".md-editor").waitFor();
    await page.locator(".sidebar .entry.change", { hasText: TWO.title }).click();
    await page.waitForFunction((want) => location.pathname === `/changes/${want}`, TWO.id);
    // A change opens on its plan now; its notes are on the dashboard beside it.
    await page.locator('.tool-strip .tool-tab[title="Dashboard"]').click();
    await page.waitForURL(`**/changes/${TWO.id}/dashboard`);

    // The change you opened answered first, and stays: the late answer is for a page that is gone.
    const notes = page.locator(".md-editor");
    await until(async () => editorText(notes), "notes of the change you open", budget(5_000), 50);
    // The left change's read was given up with its page; its answer is let go all the same, and
    // a read made after it is through the page before the notes are looked at again.
    release();
    await page.evaluate(() => fetch("/api/changes").then((response) => response.text()));
    await settleLayout(page);
    expect(await editorText(notes)).toBe("notes of the change you open");
  },
  60_000,
);
