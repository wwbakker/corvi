import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type {
  BranchesDto,
  CancelledResponseDto,
  CardInfoDto,
  CompletedResponseDto,
  DirectoryListingDto,
  ProvisionedChangeDto,
  RepoStateDto,
} from "@corvi/contracts/api";
import { fakeChanges } from "./page/changes.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * The force question a repository removal asks, through the page: removing a repository whose
 * worktree holds work the server would throw away is answered with a 409 naming it, which the
 * dialog asks once — one line per reason, OK held back until it is acknowledged — before the same
 * edit goes again with force. The fake answers as the server's route does (`needsForce` and the
 * reasons, `apps/server/src/change/routes.ts`); the rule itself is pinned in
 * apps/server/test/repos.test.ts, and the round trip against real worktrees — the files going,
 * cancelling shelving them and Reopen bringing them back — in
 * tests/integration/e2e/discardQuestion.page.test.ts. What a removal or a cancellation said along
 * the way (a global agent extension repointed away from a checkout) is the page's notice, and so
 * is what a completion said.
 */
const { usable, open } = await usePageHarness("discard-question");

const ID = "DISCARD-EDIT";

/** The change's one checkout: a worktree of `app` on the change's branch. */
const app: RepoStateDto = {
  path: "/home/me/app",
  name: "app",
  location: "new",
  branch: { kind: "change" },
};

/** The Local changes card, with its editor: the pencil the removal starts from. */
const localChanges: CardInfoDto = {
  name: "git",
  title: "Local changes",
  perRepo: true,
  column: "left",
  editable: true,
};

/** The repository edits the page sent, in order. */
type Sent = { readonly checkouts: readonly unknown[]; readonly force?: boolean };

/** The dashboard of a change with `app` checked out, whose removal the server asks about until it
 * is repeated with force; the forced edit answers with `notes`, what its removal said. */
const openDashboard = async (notes: readonly string[] = []): Promise<{ page: Page; sent: Sent[] }> => {
  const changes = fakeChanges([{ id: ID, title: "Discard edit", state: "Implementation" }]);
  const sent: Sent[] = [];
  const repos = (request: FakeRequest): unknown => {
    if (request.path === `/api/changes/${ID}/cards`) return [localChanges];
    if (request.path !== `/api/changes/${ID}/repos`) return undefined;
    if (request.method === "GET") return [app];
    const body = request.body as Sent;
    sent.push(body);
    if (body.force !== true)
      return Response.json(
        { needsForce: ["app"], reasons: [{ repository: "app", text: "untracked files: __pycache__/" }] },
        { status: 409 },
      );
    return { change: changes.get(ID)!, provision: [], refresh: [], notes } satisfies ProvisionedChangeDto;
  };
  const page = await open(`/changes/${ID}/dashboard`, {
    // The repository browser opens on the directory holding `app`.
    answers: {
      "/api/repos": {
        path: "/home/me",
        entries: [{ path: app.path, name: app.name, isRepo: true }],
      } satisfies DirectoryListingDto,
      // Its branches, for the checkout's branch choice.
      "/api/repos/branches": { branches: ["main"], default: "main" } satisfies BranchesDto,
    },
    handle: (request) => repos(request) ?? changes.handle(request),
  });
  return { page, sent };
};

/** The open dialog's button, by the name it has there. */
const button = (page: Page, name: string): Locator =>
  page.locator("dialog[open]").getByRole("button", { name, exact: true });

/** Open the Local changes editor and mark `app` for removal. */
const removeApp = async (page: Page): Promise<void> => {
  await page.locator('button[title="Edit Local changes"]').click();
  await page.locator("dialog[open]").getByRole("button", { name: "Remove" }).click();
};

test.skipIf(!usable)(
  "removing a repository names its untracked files and asks before they go",
  async () => {
    const { page, sent } = await openDashboard();
    await removeApp(page);
    await button(page, "OK").click();

    // Asked in the dialog, naming the files; nothing more is sent until it is acknowledged.
    const question = page.locator("dialog[open] li", { hasText: "untracked files" });
    await question.waitFor();
    expect(await question.innerText()).toBe("app: untracked files: __pycache__/");
    expect(await button(page, "OK").isDisabled()).toBe(true);
    expect(sent).toEqual([{ checkouts: [], force: false }]);

    // Acknowledged, the same edit goes again with force, and the dialog closes on its answer.
    await page.locator("dialog[open] label.ack input").check();
    await button(page, "OK").click();
    await page.waitForSelector("dialog[open]", { state: "detached" });
    expect(sent).toEqual([
      { checkouts: [], force: false },
      { checkouts: [], force: true },
    ]);
  },
  60_000,
);

test.skipIf(!usable)(
  "a different edit is a different question: putting the repository back withdraws it",
  async () => {
    const { page, sent } = await openDashboard();
    await removeApp(page);
    await button(page, "OK").click();
    await page.locator("dialog[open] li", { hasText: "untracked files" }).waitFor();

    // The answer was about removing `app`; keeping it after all is not that edit, so the question
    // and its acknowledgement go, and with nothing left to change there is nothing to send.
    await page.locator("dialog[open]").getByRole("button", { name: "Add", exact: true }).click();
    await page.locator("dialog[open] li", { hasText: "untracked files" }).waitFor({ state: "detached" });
    expect(await button(page, "OK").isDisabled()).toBe(true);
    expect(sent).toHaveLength(1);
  },
  60_000,
);

test.skipIf(!usable)(
  "what a removal said about an agent extension it repointed is shown once the edit is done",
  async () => {
    const note = "app: repointed Corvi's antigravity extension at /home/me/corvi";
    const { page } = await openDashboard([note]);
    await removeApp(page);
    await button(page, "OK").click();
    await page.locator("dialog[open] label.ack input").check();
    await button(page, "OK").click();
    await page.waitForSelector("dialog[open]", { state: "detached" });
    const notice = page.locator(".notice", { hasText: "repointed" });
    await notice.waitFor();
    expect(await notice.innerText()).toBe(note);
  },
  60_000,
);

test.skipIf(!usable)(
  "cancelling says what it did apart from what it left open",
  async () => {
    const changes = fakeChanges([{ id: ID, title: "Discard edit", state: "Implementation" }]);
    const page = await open(`/changes/${ID}/dashboard`, {
      handle: (request) =>
        request.path === `/api/changes/${ID}/cancel`
          ? ({
              change: { ...changes.get(ID)!, state: "Cancelled" },
              notes: ["repointed Corvi's antigravity extension at /home/me/corvi"],
              loose: ["PROJ-1 is still open in Jira"],
            } satisfies CancelledResponseDto)
          : changes.handle(request),
    });
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "Cancel change" }).click();
    await button(page, "Cancel change").click();
    const notice = page.locator(".notice", { hasText: "Cancelled." });
    await notice.waitFor();
    expect(await notice.innerText()).toBe(
      "Cancelled. repointed Corvi's antigravity extension at /home/me/corvi. Still open: PROJ-1 is still open in Jira",
    );
  },
  60_000,
);

test.skipIf(!usable)(
  "completing says what its steps did",
  async () => {
    const changes = fakeChanges([{ id: ID, title: "Discard edit", state: "Implementation" }]);
    const page = await open(`/changes/${ID}/dashboard`, {
      handle: (request) =>
        request.path === `/api/changes/${ID}/complete`
          ? ({
              change: { ...changes.get(ID)!, state: "Completed", completedAt: "2026-12-02T09:00:00.000Z" },
              notes: ["app: repointed Corvi's antigravity extension at /home/me/corvi"],
            } satisfies CompletedResponseDto)
          : changes.handle(request),
    });
    await page.locator(".change-bar button", { hasText: "Actions" }).click();
    await page.getByRole("button", { name: "Complete change" }).click();
    const notice = page.locator(".notice", { hasText: "Completed." });
    await notice.waitFor();
    expect(await notice.innerText()).toBe(
      "Completed. app: repointed Corvi's antigravity extension at /home/me/corvi",
    );
  },
  60_000,
);
