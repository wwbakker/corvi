import { expect, test } from "bun:test";
import type { HarnessProfileListResponseDto } from "@corvi/contracts/harness-profiles";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import { CHANGE } from "./page/answers.ts";
import { until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";
import type { Page } from "playwright";

/**
 * The new-terminal dialog's sessions to resume: what it lists, and what resuming one sends — the
 * session's harness and id, the directory it ran in, and a profile of its own program. Which
 * sessions exist and the command that resumes one are the server's (`apps/server/test/harnesses.test.ts`,
 * `packages/agents/test/transcripts.test.ts`).
 */
const { usable, open } = await usePageHarness("new-terminal");

const root = `/changes/${CHANGE.id}`;
const sessions: readonly HarnessSessionDto[] = [
  {
    harness: "claude",
    sessionId: "c-1",
    cwd: `${root}/corvi`,
    where: "corvi",
    title: "Fix the dialog",
    updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  },
  {
    harness: "pi",
    sessionId: "p-1",
    cwd: root,
    where: "",
    updatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  },
];

const profiles = {
  harnessProfiles: [
    { key: "builtin:pi", id: "pi", label: "Pi", source: "builtin", harness: "pi" },
    { key: "builtin:claude", id: "claude", label: "Claude", source: "builtin", harness: "claude" },
  ],
  skipped: [],
  selection: { userDefault: "builtin:pi", subagentDefault: "builtin:pi" },
} satisfies HarnessProfileListResponseDto;

/** The change page with the sessions and profiles above, keeping the harness windows it asks for. */
const openWithSessions = async (): Promise<{ page: Page; opened: FakeRequest[] }> => {
  const opened: FakeRequest[] = [];
  const page = await open(`/changes/${CHANGE.id}`, {
    answers: {
      [`/api/changes/${CHANGE.id}/harness-sessions`]: sessions,
      [`/api/changes/${CHANGE.id}/harness-profiles`]: profiles,
    },
    handle: (request) => {
      if (request.method !== "POST" || request.path !== `/api/changes/${CHANGE.id}/harness-window`)
        return undefined;
      opened.push(request);
      return { window: "w-1", windows: [] };
    },
  });
  await page.getByRole("button", { name: "new terminal" }).click();
  await page.getByRole("option", { name: /Fix the dialog/ }).waitFor();
  return { page, opened };
};

test.skipIf(!usable)(
  "a session from the change is resumed where it ran, with a profile of its own harness",
  async () => {
    const opened: FakeRequest[] = [];
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: {
        [`/api/changes/${CHANGE.id}/harness-sessions`]: sessions,
        [`/api/changes/${CHANGE.id}/harness-profiles`]: profiles,
      },
      handle: (request) => {
        if (request.method !== "POST" || request.path !== `/api/changes/${CHANGE.id}/harness-window`)
          return undefined;
        opened.push(request);
        return { window: "w-1", windows: [] };
      },
    });
    await page.getByRole("button", { name: "new terminal" }).click();
    const list = page.getByRole("listbox", { name: "sessions to resume" });
    await list.getByRole("option", { name: /Fix the dialog/ }).waitFor();
    const rows = await list.getByRole("option").allInnerTexts();
    expect(rows.map((row) => row.replace(/\s+/g, " ").trim())).toEqual([
      "New session",
      "Fix the dialog claude · corvi 2h ago",
      "Untitled session pi 3d ago",
    ]);

    await list.getByRole("option", { name: /Fix the dialog/ }).click();
    expect(await page.getByRole("combobox", { name: "terminal harness profile" }).inputValue()).toBe(
      "builtin:claude",
    );
    expect(await page.getByRole("combobox", { name: "terminal directory" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Resume session" }).click();
    await page.getByRole("dialog", { name: "new terminal" }).waitFor({ state: "hidden" });
    expect(opened.map((request) => request.body)).toEqual([
      {
        harnessProfile: "builtin:claude",
        directory: `${root}/corvi`,
        resume: { harness: "claude", sessionId: "c-1" },
      },
    ]);
  },
);

test.skipIf(!usable)("picking New session again starts a harness as before", async () => {
  const opened: FakeRequest[] = [];
  const page = await open(`/changes/${CHANGE.id}`, {
    answers: {
      [`/api/changes/${CHANGE.id}/harness-sessions`]: sessions,
      [`/api/changes/${CHANGE.id}/harness-profiles`]: profiles,
    },
    handle: (request) => {
      if (request.method !== "POST" || request.path !== `/api/changes/${CHANGE.id}/harness-window`)
        return undefined;
      opened.push(request);
      return { window: "w-1", windows: [] };
    },
  });
  await page.getByRole("button", { name: "new terminal" }).click();
  const list = page.getByRole("listbox", { name: "sessions to resume" });
  await list.getByRole("option", { name: /Untitled session/ }).click();
  await list.getByRole("option", { name: "New session" }).click();
  await page.getByRole("button", { name: "Start harness" }).click();
  await page.getByRole("dialog", { name: "new terminal" }).waitFor({ state: "hidden" });
  expect(opened).toHaveLength(1);
  expect((opened[0]?.body as { resume?: unknown }).resume).toBeUndefined();
});

test.skipIf(!usable)("switching to Shell lets go of the picked session", async () => {
  const { page, opened } = await openWithSessions();
  const list = page.getByRole("listbox", { name: "sessions to resume" });
  await list.getByRole("option", { name: /Fix the dialog/ }).click();
  await page.getByRole("radio", { name: /Shell/ }).click();
  const fresh = list.getByRole("option", { name: "New session" });
  expect(await until(async () => (await fresh.getAttribute("aria-selected")) === "true", true)).toBe(true);
  // Back on Harness profile, the harness starts new rather than resuming what was picked before.
  await page.getByRole("radio", { name: /Harness profile/ }).click();
  await page.getByRole("button", { name: "Start harness" }).click();
  await page.getByRole("dialog", { name: "new terminal" }).waitFor({ state: "hidden" });
  expect((opened[0]?.body as { resume?: unknown }).resume).toBeUndefined();
});

test.skipIf(!usable)("the list is walked with the arrows and Enter resumes the focused session", async () => {
  const { page, opened } = await openWithSessions();
  const list = page.getByRole("listbox", { name: "sessions to resume" });
  await list.getByRole("option", { name: "New session" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const untitled = list.getByRole("option", { name: /Untitled session/ });
  expect(await until(async () => (await untitled.getAttribute("aria-selected")) === "true", true)).toBe(true);
  // Focus followed the pick, so Enter starts that row.
  expect(await until(() => untitled.evaluate((row) => row === document.activeElement), true)).toBe(true);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "new terminal" }).waitFor({ state: "hidden" });
  expect(opened.map((request) => request.body)).toEqual([
    { harnessProfile: "builtin:pi", directory: root, resume: { harness: "pi", sessionId: "p-1" } },
  ]);
});
