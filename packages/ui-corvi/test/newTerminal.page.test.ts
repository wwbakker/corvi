import { expect, test } from "bun:test";
import type { HarnessProfileListResponseDto } from "@corvi/contracts/harness-profiles";
import type { HarnessSessionDto } from "@corvi/contracts/transcripts";
import type { TerminalWindowDto } from "@corvi/contracts/api";
import { CHANGE, DEFAULT_CONTAINER_CHOICE, WINDOWS } from "./page/answers.ts";
import { until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";
import type { Locator, Page } from "playwright";

/**
 * The new-terminal dialog's sessions to resume: what it lists, and what resuming one sends — the
 * session's harness and id, the directory it ran in, and a profile of its own program. Which
 * sessions exist and the command that resumes one are the server's (`apps/server/test/harnesses.test.ts`,
 * `packages/agents/test/transcripts.test.ts`).
 */
const { usable, open, fake } = await usePageHarness("new-terminal");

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

const [shell] = WINDOWS;
if (shell === undefined) throw new Error("the fake change has no window");
/** A window that has the first session open. */
const agent: TerminalWindowDto = {
  ...shell,
  index: 1,
  id: "w-agent",
  label: "Dialog work",
  active: false,
  panes: ["w-agent"],
  activePane: "w-agent",
  agentSessions: [{ pane: "w-agent", harness: "claude", sessionId: "c-1" }],
};

/** The dialog beside `windows`, which a test may replace and announce, and what the page posted. */
const openBeside = async (
  initial: readonly TerminalWindowDto[],
  offered: HarnessProfileListResponseDto = profiles,
): Promise<{
  page: Page;
  row: Locator;
  posted: FakeRequest[];
  setWindows: (windows: readonly TerminalWindowDto[]) => void;
}> => {
  let windows = initial;
  const posted: FakeRequest[] = [];
  const page = await open(`/changes/${CHANGE.id}`, {
    answers: {
      [`/api/changes/${CHANGE.id}/harness-sessions`]: sessions,
      [`/api/changes/${CHANGE.id}/harness-profiles`]: offered,
    },
    handle: (request) => {
      if (request.method === "GET" && request.path === "/api/terminals") return { [CHANGE.id]: windows };
      if (request.method !== "POST" || !request.path.startsWith(`/api/changes/${CHANGE.id}/`))
        return undefined;
      posted.push(request);
      return windows.map((window) => ({ ...window, active: window.id === agent.id }));
    },
  });
  await page.getByRole("button", { name: "new terminal" }).click();
  const row = page.getByRole("option", { name: /Fix the dialog/ });
  await row.waitFor();
  return {
    page,
    row,
    posted,
    setWindows: (next) => {
      windows = next;
      fake().push("windows");
    },
  };
};

/** Nothing was started: the one request shows the window that has the session. */
const expectSwitched = async (page: Page, posted: readonly FakeRequest[]): Promise<void> => {
  await page.getByRole("dialog", { name: "new terminal" }).waitFor({ state: "hidden" });
  expect(posted.map(({ path, body }) => ({ path, body }))).toEqual([
    {
      path: `/api/changes/${CHANGE.id}/terminal/windows`,
      body: { action: "focus-pane", window: "w-agent", pane: "w-agent" },
    },
  ]);
};

test.skipIf(!usable)("a session open in a window is marked, and picking it switches there", async () => {
  const { page, row, posted } = await openBeside([shell, agent]);
  expect((await row.innerText()).replace(/\s+/g, " ").trim()).toBe(
    "Fix the dialog claude · corvi · open in Dialog work 2h ago",
  );
  await row.click();
  expect(await page.getByRole("combobox", { name: "terminal harness profile" }).isDisabled()).toBe(true);
  await page.getByRole("button", { name: "Switch to window" }).click();
  await expectSwitched(page, posted);
});

test.skipIf(!usable)("Enter and a double-click on an open session switch to its window too", async () => {
  const keyed = await openBeside([shell, agent]);
  await keyed.page.getByRole("option", { name: "New session" }).focus();
  await keyed.page.keyboard.press("ArrowDown");
  await keyed.page.keyboard.press("Enter");
  await expectSwitched(keyed.page, keyed.posted);

  const clicked = await openBeside([shell, agent]);
  await clicked.row.dblclick();
  await expectSwitched(clicked.page, clicked.posted);
});

test.skipIf(!usable)(
  "a picked session whose window closes is resumed again, with its own profile",
  async () => {
    const { page, row, setWindows } = await openBeside([shell, agent]);
    await row.click();
    await page.getByRole("button", { name: "Switch to window" }).waitFor();
    setWindows([shell]);
    await page.getByRole("button", { name: "Resume session" }).waitFor();
    const profile = page.getByRole("combobox", { name: "terminal harness profile" });
    expect(await until(() => profile.inputValue(), "builtin:claude")).toBe("builtin:claude");
  },
);

test.skipIf(!usable)("a session no profile runs can be switched to once a window has it open", async () => {
  const onlyPi = { ...profiles, harnessProfiles: profiles.harnessProfiles.slice(0, 1) };
  const { page, row, setWindows } = await openBeside([shell], onlyPi);
  await row.click();
  const problem = page.getByText("no harness profile runs claude");
  await problem.waitFor();
  setWindows([shell, agent]);
  await page.getByRole("button", { name: "Switch to window" }).waitFor();
  await problem.waitFor({ state: "hidden" });
});

test.skipIf(!usable)(
  "a shell asked to run in a container says so in its request, and its tab says where it runs",
  async () => {
    const posted: FakeRequest[] = [];
    const contained: TerminalWindowDto = {
      ...shell,
      runner: { worker: "local", backend: "container", container: "node" },
    };
    let windows: readonly TerminalWindowDto[] = [shell];
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: {
        [`/api/changes/${CHANGE.id}/harness-sessions`]: [],
        [`/api/changes/${CHANGE.id}/harness-profiles`]: profiles,
        [`/api/changes/${CHANGE.id}/runner`]: {
          target: { pool: "local/desk" },
          containers: [
            DEFAULT_CONTAINER_CHOICE,
            {
              reference: "node",
              key: "workspace:containers/node",
              label: "Node",
              source: "workspace",
              names: ["node", "containers/node", "workspace:containers/node"],
            },
          ],
          pools: [
            { reference: "local/desk", label: "desk", local: true, connected: true, containers: true },
            { reference: "7f0c/mac", label: "mac", local: false, connected: true, containers: false },
          ],
        },
      },
      handle: (request) => {
        if (request.method === "GET" && request.path === "/api/terminals") return { [CHANGE.id]: windows };
        if (request.method !== "POST" || request.path !== `/api/changes/${CHANGE.id}/terminal/windows`)
          return undefined;
        posted.push(request);
        windows = [contained];
        return windows;
      },
    });
    // Directly on this machine, a tab says nothing about where it runs.
    expect(await page.locator(".window-tab .runner").count()).toBe(0);
    await page.getByRole("button", { name: "new terminal" }).click();
    const runs = page.getByRole("combobox", { name: "directly or in a container" });
    await runs.waitFor();
    expect(await runs.locator("option").allInnerTexts()).toEqual([
      "As the change says (directly on the machine)",
      "Directly on the machine",
      "In a container: Corvi's own (Node, git, the agent programs)",
      "In a container: Node",
    ]);
    // The other machine runs no containers.
    const machine = page.getByRole("combobox", { name: "machine the terminal runs on" });
    await machine.selectOption({ label: "mac" });
    const node = runs.locator("option", { hasText: "In a container: Node" });
    expect(await node.isDisabled()).toBe(true);
    await machine.selectOption({ label: "This machine" });
    await runs.selectOption("container:node");
    await page.getByRole("radio", { name: /Shell/ }).dblclick();
    await until(async () => posted.length, 1);
    expect(posted[0]?.body).toMatchObject({
      action: "new",
      runner: { pool: "local/desk", backend: "container", container: "node" },
    });
    const badge = page.locator(".window-tab .runner");
    await badge.waitFor();
    expect(await badge.innerText()).toBe("container node");
  },
);

test.skipIf(!usable)(
  "a container is offered without a runtime too, and says why it cannot be picked",
  async () => {
    const { page } = await openWithSessions();
    const runs = page.getByRole("combobox", { name: "directly or in a container" });
    await runs.waitFor();
    const container = runs.locator("option", { hasText: "In a container: Corvi's own" });
    expect(await container.innerText()).toBe(
      "In a container: Corvi's own (Node, git, the agent programs) — that machine runs no containers",
    );
    expect(await container.isDisabled()).toBe(true);
  },
);
