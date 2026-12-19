import { expect, test } from "bun:test";
import { budget, until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, WINDOW, WINDOWS, type FakeHandler } from "./page/server.ts";

/** The Events page, and the levels in Settings that say which events notify. What is recorded, and
 * what a read answers, is the server's (`apps/server/test/eventLog.test.ts`). */
const { usable, open, fake } = await usePageHarness("event-log");

const event = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  at: "2026-12-19T10:00:00.000Z",
  kind: "terminal.opened",
  title: `Event ${id}`,
  ...more,
});

/** A fake log, newest first, of which a page is two events. */
const log = (
  events: Record<string, unknown>[],
): { handle: FakeHandler; add: (one: Record<string, unknown>) => void } => ({
  add: (one) => void events.unshift(one),
  handle: ({ method, path, search }) => {
    if (`${method} ${path}` !== "GET /api/event-log") return undefined;
    const kinds = search.getAll("kind");
    const change = search.get("change");
    const matching = events.filter(
      (one) =>
        (kinds.length === 0 || kinds.includes(one["kind"] as string)) &&
        (change === null || one["change"] === change),
    );
    const before = search.get("before");
    const from = before === null ? 0 : matching.findIndex((one) => one["id"] === before) + 1;
    const events_ = matching.slice(from, from + 2);
    return {
      events: events_,
      ...(from + 2 < matching.length ? { older: events_.at(-1)?.["id"] } : {}),
    };
  },
});

test.skipIf(!usable)("the page lists events, goes back, follows the log and filters", async () => {
  const api = log([
    event("3", { kind: "agent.done", title: "claude is done", detail: "All green.", change: CHANGE.id }),
    event("2", { change: CHANGE.id }),
    event("1", { kind: "server.started", title: "Corvi started", at: "2026-12-18T10:00:00.000Z" }),
  ]);
  const page = await open("/events", { handle: api.handle });
  const titles = (): Promise<string[]> => page.locator(".event-log-title").allTextContents();
  await until(titles, ["claude is done", "Event 2"], budget(5_000), 50);
  await page.getByText("All green.").waitFor({ timeout: budget(5_000) });

  await page.getByRole("button", { name: "Show older" }).click();
  await until(titles, ["claude is done", "Event 2", "Corvi started"], budget(5_000), 50);
  expect(await page.getByRole("button", { name: "Show older" }).count()).toBe(0);
  expect(await page.locator(".event-log-page h3").count()).toBe(2);

  // A new event appears on top, and the older ones stay.
  api.add(event("4", { title: "A terminal opened", change: CHANGE.id }));
  fake().push("event-log");
  await until(titles, ["A terminal opened", "claude is done", "Event 2", "Corvi started"], budget(5_000), 50);

  await page.getByLabel("Kind of event").selectOption({ label: "Agents" });
  await until(titles, ["claude is done"], budget(5_000), 50);
  await page.getByLabel("Kind of event").selectOption({ label: "Feedback" });
  await page.getByText("No events match these filters.").waitFor({ timeout: budget(5_000) });
});

test.skipIf(!usable)("an event opens its window, or its change once the window is gone", async () => {
  const api = log([
    event("2", { title: "Still there", change: CHANGE.id, window: WINDOW.id }),
    event("1", { title: "Long gone", change: CHANGE.id, window: "closed" }),
  ]);
  const page = await open("/events", {
    // Opening a window selects it on the server.
    handle: (request) =>
      request.method === "POST" && request.path === `/api/changes/${CHANGE.id}/terminal/windows`
        ? WINDOWS
        : api.handle(request),
  });
  await page.getByRole("button", { name: /Long gone/ }).click();
  await page.waitForURL(`**/changes/${CHANGE.id}`, { timeout: budget(5_000) });
  await page.locator(".sidebar .entry", { hasText: "Events" }).click();
  await page.getByRole("button", { name: /Still there/ }).click();
  await page.waitForURL(`**/changes/${CHANGE.id}/terminals`, { timeout: budget(5_000) });
});

test.skipIf(!usable)("an empty log says so", async () => {
  const page = await open("/events", { handle: log([]).handle });
  await page.getByText("Nothing has happened yet.").waitFor({ timeout: budget(5_000) });
});

test.skipIf(!usable)("a toast-level notice shows in the page and leaves the desktop alone", async () => {
  const page = await open("/events", { handle: log([]).handle });
  await page.getByText("Nothing has happened yet.").waitFor({ timeout: budget(5_000) });
  await page.evaluate(() => {
    const shown: string[] = [];
    Object.assign(window, { shown });
    class FakeNotification {
      static permission = "granted";
      constructor(title: string) {
        shown.push(title);
      }
    }
    Object.assign(window, { Notification: FakeNotification });
  });
  const shown = (): Promise<string[]> =>
    page.evaluate(() => (window as unknown as { shown: string[] }).shown);
  fake().push(
    "notify",
    JSON.stringify({
      kind: "change.created",
      level: "toast",
      label: "A was created",
      change: "A",
      sound: false,
    }),
  );
  await page.locator(".toast-title", { hasText: "A was created" }).waitFor({ timeout: budget(5_000) });
  expect(await shown()).toEqual([]);
  fake().push(
    "notify",
    JSON.stringify({
      kind: "change.created",
      level: "silent",
      label: "B was created",
      change: "B",
      sound: false,
    }),
  );
  await until(shown, ["B was created"], budget(5_000), 50);
});
