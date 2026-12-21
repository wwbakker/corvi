import { expect, test } from "bun:test";
import type { WorkspacesResponseDto } from "@corvi/contracts/api";
import type { RemoteAvailabilitySnapshotDto } from "@corvi/contracts/availability";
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

test.skipIf(!usable)("an empty log says so, and leads to the settings of what notifies", async () => {
  const page = await open("/events", { handle: log([]).handle });
  await page.getByText("Nothing has happened yet.").waitFor({ timeout: budget(5_000) });
  await page.getByRole("button", { name: "Choose which events notify you" }).click();
  await page.getByRole("combobox", { name: "Agent is done" }).waitFor({ timeout: budget(5_000) });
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

test.skipIf(!usable)("a remote workspace's events are read from its server, and followed live", async () => {
  const theirs = log([event("1", { title: "Over there", change: "FAR-1" })]);
  const gateway = "/remote/far";
  const page = await open("/events", {
    answers: {
      "/api/workspaces": {
        workspaces: [
          { id: "here", name: "Here" },
          { id: "far", name: "Far away", remote: { url: "http://remote.example:4100", workspace: "theirs" } },
        ],
        platform: "linux",
      } as WorkspacesResponseDto,
      "/api/remotes/availability": {
        instance: "event-log-test",
        revision: 1,
        availability: [{ source: "far", status: { _tag: "available" }, generation: "g1", revision: 1 }],
      } satisfies RemoteAvailabilitySnapshotDto,
      [`${gateway}/api/changes`]: [],
      [`${gateway}/api/terminals`]: {},
      [`${gateway}/api/power`]: { phase: "disarmed", agents: [] },
      [`${gateway}/api/pages`]: [],
      [`${gateway}/api/questions`]: { changes: [], open: 0 },
    },
    handle: (request) =>
      request.path === `${gateway}/api/event-log`
        ? theirs.handle({ ...request, path: "/api/event-log" })
        : undefined,
  });
  await page.locator(".sidebar .workspace-row button.workspace").click();
  await page.locator(".sidebar .workspace-row .menu-items button", { hasText: "Far away" }).click();
  const titles = (): Promise<string[]> => page.locator(".event-log-title").allTextContents();
  await until(titles, ["Over there"], budget(5_000), 50);
  // The settings here do not decide for them.
  await page.getByText("This workspace's own server decides").waitFor({ timeout: budget(5_000) });
  expect(await page.getByRole("button", { name: "Choose which events notify you" }).count()).toBe(0);
  // Asked as the workspace is called on its own server.
  const asked = fake().requests.filter((request) => request.path === `${gateway}/api/event-log`);
  expect(asked.every((request) => request.search.get("workspace") === "theirs")).toBe(true);

  theirs.add(event("2", { title: "Just now", change: "FAR-1" }));
  fake().push("source", JSON.stringify({ source: "far", event: "event-log", data: "" }));
  await until(titles, ["Just now", "Over there"], budget(5_000), 50);
});
