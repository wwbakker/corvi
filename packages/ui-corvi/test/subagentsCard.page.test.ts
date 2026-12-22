import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { ChangeWireDto } from "@corvi/contracts/api";
import type {
  SubagentInstanceDto,
  SubagentListResponseDto,
  SubagentMessageDto,
} from "@corvi/contracts/subagents";
import { budget, until } from "@corvi/test-support/wait";
import { change, changePage } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import { CHANGE, type FakeHandler, type FakeRequest } from "./page/server.ts";

/**
 * The dashboard's Subagents card: the change's instances — attached or not — and the three actions
 * the CLI otherwise owns (Open, Close, Continue). What is asserted here is the card's wiring: which
 * row offers which button, and what pressing it asks the server for. The routes behind them, and
 * how the server derives a row (presence, an interrupted turn, the harness profile its next start
 * runs in) from the records, are the server's (`apps/server/test/subagents.instances.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("subagents-card");

/** A change that never used a subagent: its dashboard has no card. */
const BARE = "bare";
const bare: ChangeWireDto = { ...change, id: BARE, branch: BARE, title: "No subagents" };

const VIEWPORT = { width: 1400, height: 900 };

const listPath = `/api/changes/${CHANGE.id}/subagents`;

/** A listed instance as the card sees it. */
const instance = (
  id: string,
  label: string,
  fields: {
    readonly presence: SubagentInstanceDto["presence"];
    readonly interrupted?: boolean;
    readonly queuedAt?: string;
  },
): SubagentInstanceDto => ({
  id,
  changeId: CHANGE.id,
  profile: "builtin:reviewer",
  label,
  harness: "pi",
  createdBy: "orchestrator",
  createdAt: "2026-01-01T00:00:00.000Z",
  presence: fields.presence,
  activity: "idle",
  interrupted: fields.interrupted === true,
  ...(fields.queuedAt === undefined ? {} : { queuedAt: fields.queuedAt }),
  awaitingReply: false,
  log: [],
  messages: [],
});

/** The change's dashboard, with its subagents listed by `list` and `handle` answering the rest. */
const openDashboard = (
  list: () => SubagentInstanceDto[],
  handle: FakeHandler = () => undefined,
): Promise<Page> =>
  open(
    `/changes/${CHANGE.id}/dashboard`,
    {
      answers: {
        "/api/changes": [change, bare],
        [`/api/changes/${BARE}`]: bare,
        ...changePage(BARE, "No subagents"),
        [`/api/changes/${BARE}/subagents`]: { instances: [] } satisfies SubagentListResponseDto,
      },
      handle: (request) =>
        request.path === listPath && request.method === "GET"
          ? ({ instances: list() } satisfies SubagentListResponseDto)
          : handle(request),
    },
    { viewport: VIEWPORT },
  );

const card = (page: Page): Locator => page.locator('[data-testid="subagents"]');
const row = (page: Page, label: string): Locator => card(page).locator(".item", { hasText: label });

test.skipIf(!usable)(
  "the card lists every subagent, and a change with none has no card",
  async () => {
    const page = await openDashboard(() => [
      instance("reviewer-1", "Reviewer one", { presence: "detached" }),
      instance("reviewer-2", "Interrupted reviewer", { presence: "detached", interrupted: true }),
      instance("reviewer-3", "Unread reviewer", { presence: "unknown" }),
    ]);
    await card(page).waitFor();
    expect((await card(page).locator(".item .label").allInnerTexts()).map((s) => s.trim()).sort()).toEqual([
      "Interrupted reviewer",
      "Reviewer one",
      "Unread reviewer",
    ]);
    expect(await row(page, "Unread reviewer").locator(".detail").innerText()).toContain("unknown");
    expect(await row(page, "Unread reviewer").locator("button").allInnerTexts()).toEqual(["Open"]);
    expect(await card(page).getByRole("button", { name: "Open" }).count()).toBe(3);
    expect(await card(page).getByRole("button", { name: "Close" }).count()).toBe(0);
    const interrupted = row(page, "Interrupted reviewer");
    expect((await interrupted.locator(".badge.warn").allInnerTexts()).map((s) => s.trim())).toEqual([
      "interrupted",
    ]);
    expect(await interrupted.getByRole("button", { name: "Continue" }).count()).toBe(1);
    expect(await row(page, "Reviewer one").getByRole("button", { name: "Continue" }).count()).toBe(0);

    // A change with none: its dashboard asks, and shows no card; its Subagents tab is not offered,
    // so the path lands on the Plan.
    const asked = (): number =>
      fake().requests.filter((r) => r.path === `/api/changes/${BARE}/subagents`).length;
    await page.goto(new URL(`/changes/${BARE}/dashboard`, page.url()).href, {
      waitUntil: "domcontentloaded",
    });
    await until(async () => asked() > 0, true, budget(10_000));
    expect(await card(page).count()).toBe(0);
    await page.goto(new URL(`/changes/${BARE}/subagents`, page.url()).href, {
      waitUntil: "domcontentloaded",
    });
    await page.locator(".tool-strip .tool-tab.current").waitFor();
    expect(await page.locator(".tool-strip .tool-tab.current").getAttribute("title")).toBe("Plan");
  },
  60_000,
);

test.skipIf(!usable)(
  "a subagent whose turn failed says so, with why, instead of a reply to read",
  async () => {
    const failed = "You've hit your 5-hour limit · resets 11:40pm (Europe/Amsterdam)";
    const page = await openDashboard(() => [
      { ...instance("reviewer-1", "Limited reviewer", { presence: "attached" }), failed },
    ]);
    const badge = row(page, "Limited reviewer").locator(".badge.warn");
    await badge.waitFor();
    expect((await badge.allInnerTexts()).map((text) => text.trim())).toEqual(["failed"]);
    expect(await badge.getAttribute("title")).toBe(failed);
  },
  60_000,
);

test.skipIf(!usable)(
  "an unpinned row names the harness profile its next start runs in, what decided it, or why it cannot start",
  async () => {
    const unpinned = (
      id: string,
      label: string,
      fields: Partial<SubagentInstanceDto>,
    ): SubagentInstanceDto => ({
      ...instance(id, label, { presence: "detached" }),
      ...fields,
    });
    const page = await openDashboard(() => [
      unpinned("by-default", "By default", {
        currentHarnessProfileKey: "workspace:subagents-base",
        currentHarnessProfileFrom: "default",
      }),
      unpinned("by-change", "By the change", {
        currentHarnessProfileKey: "workspace:review-env",
        currentHarnessProfileFrom: "change",
      }),
      unpinned("refused", "Refused", {
        currentHarnessProfileProblem: 'unknown harness profile "workspace:gone"',
      }),
    ]);
    await row(page, "Refused").waitFor();
    const detail = async (label: string): Promise<{ text: string; title: string | null }> => {
      const cell = row(page, label).locator(".detail");
      return { text: (await cell.innerText()).trim(), title: await cell.getAttribute("title") };
    };
    expect(await detail("By default")).toEqual({
      text: "detached · idle · workspace:subagents-base · default",
      title:
        "workspace:subagents-base: not pinned, so the settings-chain default decides the harness profile at each start",
    });
    expect((await detail("By the change")).text).toBe("detached · idle · workspace:review-env · change");
    expect(await detail("Refused")).toEqual({
      text: "detached · idle · pi · cannot start",
      title: 'Its next start will be refused: unknown harness profile "workspace:gone"',
    });
  },
  60_000,
);

test.skipIf(!usable)(
  "Open reopens a closed subagent and lands on the terminal it opened",
  async () => {
    const page = await openDashboard(
      () => [instance("reviewer-1", "Reviewer one", { presence: "detached" })],
      (request) =>
        request.path === `${listPath}/reviewer-1/open`
          ? instance("reviewer-1", "Reviewer one", { presence: "attached" })
          : undefined,
    );
    await row(page, "Reviewer one").getByRole("button", { name: "Open" }).click();
    await page.waitForURL(`**/changes/${CHANGE.id}/terminals`);
    expect(fake().requests.filter((r) => r.path === `${listPath}/reviewer-1/open`)).toHaveLength(1);
    expect(await card(page).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "Close leaves the row closed, and the card offers to reopen it",
  async () => {
    let attached = true;
    const page = await openDashboard(
      () => [instance("reviewer-1", "Reviewer one", { presence: attached ? "attached" : "detached" })],
      (request) => {
        if (request.path !== `${listPath}/reviewer-1/close`) return undefined;
        attached = false;
        return instance("reviewer-1", "Reviewer one", { presence: "detached" });
      },
    );
    const reviewer = row(page, "Reviewer one");
    await reviewer.getByRole("button", { name: "Close" }).click();
    await until(async () => (await reviewer.innerText()).includes("detached"), true, budget(10_000));
    expect(await reviewer.getByRole("button", { name: "Open" }).count()).toBe(1);
    expect(await reviewer.getByRole("button", { name: "Close" }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "Continue sends the fixed note once, as a submitted message",
  async () => {
    const messages = `${listPath}/reviewer-2/messages`;
    const page = await openDashboard(
      () => [instance("reviewer-2", "Interrupted reviewer", { presence: "detached", interrupted: true })],
      (request) => {
        if (request.path !== messages) return undefined;
        const key = request.headers.get("idempotency-key");
        return {
          number: 2,
          role: "orchestrator",
          at: "2026-01-01T00:06:00.000Z",
          body: "the note",
          ...(key === null ? {} : { key }),
        } satisfies SubagentMessageDto;
      },
    );
    await row(page, "Interrupted reviewer").getByRole("button", { name: "Continue" }).click();
    const sent = (): FakeRequest[] => fake().requests.filter((r) => r.path === messages);
    await until(async () => sent().length, 1, budget(10_000));
    const [request] = sent();
    expect(String((request!.body as { text?: unknown }).text)).toContain("interrupted mid-task");
    expect(request!.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
  },
  60_000,
);

test.skipIf(!usable)(
  "a subagent that waits for a slot says it is queued, until the pools change",
  async () => {
    let queuedAt: string | undefined = "2026-01-01T00:00:00.000Z";
    const page = await openDashboard(() => [
      instance("waits", "Reviewer", {
        presence: "detached",
        ...(queuedAt === undefined ? {} : { queuedAt }),
      }),
    ]);
    const badge = page.getByTestId("subagents").getByText("queued", { exact: true });
    await badge.waitFor({ timeout: budget(10_000) });
    queuedAt = undefined;
    fake().push("pools");
    await until(async () => badge.count(), 0);
  },
);
