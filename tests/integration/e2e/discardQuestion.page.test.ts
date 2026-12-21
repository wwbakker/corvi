import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, type Locator, type Page } from "playwright";
import {
  closePages,
  gitRepo,
  openBrowser,
  startTestServer,
  stopTestServer,
  testTempDir,
  VIEWPORT,
  withPage,
} from "../helpers.ts";

/**
 * What happens to untracked files when a worktree goes, through the page: removing a repository
 * from a change stops at a worktree holding them, names them, and goes ahead only once that is
 * acknowledged; cancelling a change shelves them instead, and reopening it brings them back. The
 * server's rules are pinned in repos.test.ts and cancel.test.ts, and the dialog's question on its
 * own (what it names, what an edit does to it) in packages/ui-corvi/test/discardQuestion.page.test.ts;
 * this is the round trip against real worktrees, the files on disk included.
 */
let browser: Browser;
const usable = await openBrowser((opened) => {
  browser = opened;
});

let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

/** A repository with a remote, so a fresh branch has somewhere its work could land. */

/** A started change with one worktree, holding an untracked file a local run left behind. */
const changeWithLeftovers = async (id: string, repo: string): Promise<string> => {
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({
      id,
      state: "Ideation",
      checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
    }),
  });
  expect(created.status).toBe(201);
  // Leaving Ideation is an ordinary phase change: no separate start workflow.
  const started = await fetch(`${url}/api/changes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ state: "Implementation" }),
  });
  expect(started.ok).toBe(true);
  const worktree = join(tmp, "changes", id, "app");
  await Bun.write(join(worktree, "__pycache__", "test.pyc"), "x");
  return worktree;
};

const exists = (path: string): Promise<boolean> => Bun.file(join(path, "README.md")).exists();

beforeAll(async () => {
  if (!usable) return;
  tmp = await testTempDir("discard-question");
  ({ server, url } = await startTestServer(tmp, {
    // The repository browser opens here, not in the home directory of whoever runs the suite.
    env: { CORVI_REPOSITORIES_DIRECTORY: tmp },
  }));
});

afterAll(async () => {
  if (!usable) return;
  // Whatever pages a failed test left open are screenshotted for CI's failure artifacts first.
  await closePages(browser, "discard-question");
  await browser?.close();
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

/** The open dialog's confirm button, by the name it has there. */
const confirm = (page: Page, name: string): Locator =>
  page.locator("dialog[open]").getByRole("button", { name, exact: true });

test.skipIf(!usable)(
  "removing a repository names its untracked files and asks before they go",
  async () => {
    const id = "DISCARD-EDIT";
    const worktree = await changeWithLeftovers(
      id,
      await gitRepo(tmp, "app", { remote: true, configure: false }),
    );

    return withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/dashboard`, { waitUntil: "domcontentloaded" });
        await page.locator('button[title="Edit Local changes"]').click();
        await page.locator("dialog[open]").getByRole("button", { name: "Remove" }).click();
        await confirm(page, "OK").click();

        // Asked in the dialog, naming the files; nothing is removed until it is acknowledged.
        const question = page.locator("dialog[open] li", { hasText: "untracked files" });
        await question.waitFor();
        expect(await question.innerText()).toBe("app: untracked files: __pycache__/");
        expect(await confirm(page, "OK").isDisabled()).toBe(true);
        expect(await exists(worktree)).toBe(true);

        await page.locator("dialog[open] label.ack input").check();
        await confirm(page, "OK").click();
        await page.waitForSelector("dialog[open]", { state: "detached" });
        expect(await exists(worktree)).toBe(false);
      },
      VIEWPORT,
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "cancelling shelves the untracked files without asking, and Reopen brings them back",
  async () => {
    const id = "DISCARD-CANCEL";
    const worktree = await changeWithLeftovers(id, join(tmp, "app"));

    return withPage(
      browser,
      async (page) => {
        await page.goto(`${url}/changes/${id}/plan`, { waitUntil: "domcontentloaded" });
        await page.locator(".change-bar .menu > button.actions").click();
        await page.getByRole("button", { name: "Cancel change" }).click();
        await confirm(page, "Cancel change").click();

        // Nothing is lost, so nothing is asked: the files go onto a shelf with the change.
        await page.waitForSelector("dialog[open]", { state: "detached" });
        await page.locator(".notice", { hasText: "is shelved" }).waitFor();
        const after = (await (await fetch(`${url}/api/changes/${id}`)).json()) as { state?: string };
        expect(after.state).toBe("Cancelled");
        expect(await exists(worktree)).toBe(false);
        // A finished change offers its kept agent sessions.
        expect(await page.locator('.tool-strip .tool-tab[title="Transcripts"]').count()).toBe(1);

        // Reopening: the worktree comes back, and so does the shelved file.
        await page.getByRole("button", { name: "Reopen", exact: true }).click();
        await page.locator(".notice", { hasText: "the shelved work is back" }).waitFor();
        const reopened = (await (await fetch(`${url}/api/changes/${id}`)).json()) as { state?: string };
        expect(reopened.state).toBe("Implementation");
        expect(await exists(worktree)).toBe(true);
        expect(await Bun.file(join(worktree, "__pycache__", "test.pyc")).text()).toBe("x");
      },
      VIEWPORT,
    );
  },
  60_000,
);
