import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import type { InstallOnPhoneDto, PhoneInstallDto, PhonesDto } from "@corvi/contracts/android-app";
import type { AppUpdateStatusDto } from "@corvi/contracts/api";
import { until } from "@corvi/test-support/wait";
import { usePageHarness } from "./page/harness.ts";
import type { FakeHandler } from "./page/server.ts";

/**
 * The auto-update surface: the notice, the icon, and the dialog from "new version" to "Restart
 * now". The fake plays the update API (`/api/app/update…`) and the test hands the page a host
 * bridge with a restart counter, so the flow runs end to end without a remote, without
 * `bun install` and without the installed app. What the server does with a run, a check and an
 * install is the server's (`apps/server/test/appUpdate.test.ts`).
 */
const { usable, open } = await usePageHarness("update");

type Status = AppUpdateStatusDto;

const commits = [
  {
    sha: "1111111aaaa",
    subject: "Fix the sidebar layout",
    url: "https://github.com/acme/app/commit/1111111aaaa",
  },
  {
    sha: "2222222bbbb",
    subject: "Refactor the widget rows",
    url: "https://github.com/acme/app/commit/2222222bbbb",
  },
];

const now = (): string => new Date().toISOString();

const available = (): Status => ({
  eligible: true,
  checkedAt: now(),
  behind: 2,
  commits,
  compareUrl: "https://github.com/acme/app/compare/x...y",
  progress: null,
  restartPending: false,
});

const runningPlan = (): Status["progress"] => ({
  startedAt: now(),
  steps: [
    { id: "pull", label: "pull the latest code", state: "running" },
    { id: "install", label: "install dependencies", state: "waiting" },
    { id: "reinstall", label: "rebuild and reinstall the app", state: "waiting" },
  ],
});

const stoppedRun = (): Status => ({
  ...available(),
  progress: {
    startedAt: now(),
    finishedAt: now(),
    error: "bun install failed: boom",
    steps: [
      { id: "pull", label: "pull the latest code", state: "done" },
      { id: "install", label: "install dependencies", state: "failed", detail: "bun install failed: boom" },
      { id: "reinstall", label: "rebuild and reinstall the app", state: "waiting" },
    ],
  },
});

const updated = (): Status => ({
  eligible: true,
  behind: 0,
  commits: [],
  progress: {
    startedAt: now(),
    finishedAt: now(),
    steps: [
      { id: "pull", label: "pull the latest code", state: "done" },
      { id: "install", label: "install dependencies", state: "done" },
      { id: "reinstall", label: "rebuild and reinstall the app", state: "done" },
    ],
  },
  restartPending: true,
});

type InstallBody = { path: string; extensions?: boolean };

/** The update API for one test: what `GET` serves next, and what the POSTs counted. */
type UpdateApi = {
  status: Status;
  starts: number;
  checks: number;
  installs: InstallBody[];
  handle: FakeHandler;
};

const updateApi = (initial: Status): UpdateApi => {
  const api: UpdateApi = {
    status: initial,
    starts: 0,
    checks: 0,
    installs: [],
    handle: (request) => {
      if (!request.path.startsWith("/api/app/update")) return undefined;
      if (request.method === "POST" && request.path === "/api/app/update/check") {
        api.checks += 1;
        return api.status;
      }
      if (request.method === "POST" && request.path === "/api/app/update/install") {
        const body = request.body as InstallBody;
        api.installs.push(body);
        api.status = {
          ...api.status,
          progress: {
            startedAt: now(),
            finishedAt: now(),
            steps: [
              { id: "install", label: "install dependencies", state: "done" },
              { id: "reinstall", label: "rebuild and reinstall the app", state: "done" },
              ...(body.extensions
                ? [{ id: "extensions", label: "update agent extensions", state: "done" as const }]
                : []),
            ],
          },
          restartPending: true,
          installingWorktree: body.path,
          installingExtensions: Boolean(body.extensions),
        };
        return Response.json(
          {
            ...api.status,
            restartPending: false,
            progress: {
              startedAt: now(),
              steps: [
                { id: "install", label: "install dependencies", state: "running" },
                { id: "reinstall", label: "rebuild and reinstall the app", state: "waiting" },
              ],
            },
          },
          { status: 202 },
        );
      }
      if (request.method === "POST") {
        api.starts += 1;
        // The run's verdict arrives through the journal the dialog polls — the POST itself only
        // ever carries the opening (202).
        api.status = api.starts === 1 ? stoppedRun() : updated();
        return Response.json({ ...api.status, progress: runningPlan() }, { status: 202 });
      }
      return api.status;
    },
  };
  return api;
};

/** The bridge's whole contract, restart included, with the restart counted where the test can read
 * it (the pattern `src/domain/host.ts` documents). */
const hostBridge = (): void => {
  const win = window as unknown as { corviHost?: unknown; restarts: number };
  win.restarts = 0;
  win.corviHost = {
    platform: "linux",
    notify: () => {},
    onOpenWindow: () => {},
    setContextMenu: () => {},
    restart: () => {
      win.restarts += 1;
    },
  };
};

const openWith = (api: UpdateApi): Promise<Page> => open("/", { handle: api.handle }, { init: hostBridge });

const restarts = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { restarts: number }).restarts);

/** A token's value in the form `getComputedStyle` reports colours, resolved in the page: the
 * assertion is that the control wears the theme's token, not which shade the default theme uses. */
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
  "a new version toasts once, and the dialog takes it all the way to Restart now",
  async () => {
    const api = updateApi(available());
    const page = await openWith(api);

    // The notice says it once; the icon keeps saying it in yellow after the notice is gone.
    const toast = page.locator(".toast", { hasText: "New version available" });
    await toast.waitFor();
    expect(await toast.locator(".toast-body").textContent()).toContain("2 new commits");
    const icon = page.locator(".sidebar .icon-entry.update.available");
    await icon.waitFor();
    expect(await icon.evaluate((el) => getComputedStyle(el).color)).toBe(await resolved(page, "--warn"));
    await page.locator(".toast-close").click();
    await toast.waitFor({ state: "detached" });
    await icon.waitFor();

    // The dialog: what is new, each commit linked to GitHub, and the one button that takes it.
    await icon.click();
    const dialog = page.locator("dialog");
    await dialog.waitFor();
    expect(await dialog.locator("h3").textContent()).toContain("Update available — 2 commits behind");
    const links = dialog.locator(".commits li a");
    expect(await links.count()).toBe(2);
    expect(await links.first().getAttribute("href")).toContain("/commit/1111111aaaa");
    expect(await dialog.locator("a", { hasText: "compare on GitHub" }).getAttribute("href")).toContain(
      "/compare/",
    );

    // Update now: the run stops at the install step, and the journal is what says so.
    await dialog.getByRole("button", { name: "Update now" }).click();
    await dialog.getByRole("button", { name: "Try again" }).waitFor();
    expect(await dialog.locator(".progress-steps li.failed").count()).toBe(1);
    expect(await dialog.textContent()).toContain("stopped: bun install failed: boom");

    // Try again picks up what is left; the last thing offered is the restart itself.
    await dialog.getByRole("button", { name: "Try again" }).click();
    await dialog.getByRole("button", { name: "Restart now" }).waitFor();
    expect(await dialog.textContent()).toContain("The new version is ready.");
    await dialog.getByRole("button", { name: "Restart now" }).click();
    expect(await restarts(page)).toBe(1);
    expect(api.starts).toBe(2);
  },
  60_000,
);

test.skipIf(!usable)(
  "a refused update stands in place of the button, in the same words",
  async () => {
    const page = await openWith(
      updateApi({
        ...available(),
        behind: 1,
        commits: [commits[0]!],
        refusal: "uncommitted changes in the checkout",
      }),
    );
    await page.locator(".sidebar .icon-entry.update.available").click();
    const dialog = page.locator("dialog");
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain("uncommitted changes in the checkout");
    expect(await dialog.getByRole("button", { name: "Update now" }).count()).toBe(0);
  },
  60_000,
);

test.skipIf(!usable)(
  "an up-to-date app says so, and offers to check",
  async () => {
    const api = updateApi({ eligible: true, behind: 0, commits: [], progress: null, restartPending: false });
    const page = await openWith(api);
    // Gray, not yellow: no update is waiting.
    const icon = page.locator(".sidebar .icon-entry.update");
    await icon.waitFor();
    expect(await icon.evaluate((el) => getComputedStyle(el).color)).toBe(await resolved(page, "--nav-muted"));
    await icon.click();
    const dialog = page.locator("dialog");
    await dialog.waitFor();
    expect(await dialog.locator("h3").textContent()).toBe("Corvi is up to date");
    await dialog.getByRole("button", { name: "Check again" }).click();
    await until(async () => api.checks, 1);
  },
  60_000,
);

for (const [from, status] of [
  ["an update", updated()],
  [
    "an install from another worktree",
    {
      ...updated(),
      eligible: false,
      reason: "not on the main branch",
      worktrees: [{ path: "/repo/changes/feat/corvi", branch: "feat", main: false, current: true }],
    },
  ],
] as const satisfies readonly (readonly [string, Status])[])
  test.skipIf(!usable)(
    `the icon stays yellow until the restart after ${from}, also once the dialog is closed`,
    async () => {
      const page = await openWith(updateApi(status));
      const icon = page.locator(".sidebar .icon-entry.update.available");
      await icon.waitFor();
      expect(await icon.getAttribute("title")).toBe("Restart Corvi to use the new version");
      await icon.click();
      const dialog = page.locator("dialog");
      await dialog.getByRole("button", { name: "Restart now" }).waitFor();
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "detached" });

      expect(await icon.evaluate((el) => getComputedStyle(el).color)).toBe(await resolved(page, "--warn"));
      expect(await icon.getAttribute("title")).toBe("Restart Corvi to use the new version");
    },
    60_000,
  );

for (const [run, status] of [
  ["a stopped update with newer commits waiting", stoppedRun()],
  ["an update that stopped after its pull", { ...stoppedRun(), behind: 0, commits: [] }],
  [
    "a stopped install from another worktree",
    {
      ...stoppedRun(),
      eligible: false,
      reason: "not on the main branch",
      behind: 0,
      commits: [],
      worktrees: [{ path: "/repo/changes/feat/corvi", branch: "feat", main: false, current: true }],
      installingWorktree: "/repo/changes/feat/corvi",
    },
  ],
] as const satisfies readonly (readonly [string, Status])[])
  test.skipIf(!usable)(
    `${run} keeps the icon yellow, and the dialog says it stopped and offers to try again`,
    async () => {
      const page = await openWith(updateApi(status));
      const icon = page.locator(".sidebar .icon-entry.update.available");
      await icon.waitFor();
      expect(await icon.getAttribute("title")).toBe("The update stopped: try again");
      await icon.click();
      const dialog = page.locator("dialog");
      await dialog.getByRole("button", { name: "Try again" }).waitFor();
      expect(await dialog.locator("h3").textContent()).toBe("The update stopped");
    },
    60_000,
  );

test.skipIf(!usable)(
  "a running worktree shows the update icon and lets the user switch back to main with extensions",
  async () => {
    const api = updateApi({
      eligible: false,
      reason: "not on the main branch",
      behind: 0,
      commits: [],
      progress: null,
      restartPending: false,
      worktrees: [
        { path: "/repo/corvi", branch: "main", main: true, current: false },
        { path: "/repo/changes/feat/corvi", branch: "feat", main: false, current: true },
      ],
      installedExtensions: ["opencode", "antigravity"],
    });
    const page = await openWith(api);

    const icon = page.locator(".sidebar .icon-entry.update");
    await icon.waitFor();
    // Through its leader key, the last of the bottom row: an icon that is shown has one, whether or
    // not this run can update itself.
    await page.keyboard.press("Control+Space");
    await page.locator(".leader-key", { hasText: /^V$/ }).waitFor();
    await page.keyboard.press("v");

    const dialog = page.locator("dialog");
    await dialog.waitFor();
    expect(await dialog.locator("h3").textContent()).toBe("Running from feat");
    // The current worktree is selected first: Reinstall.
    await dialog.getByRole("button", { name: "Reinstall" }).waitFor();

    // The main checkout chosen instead: Install, with the extensions offered too.
    await dialog.getByLabel("Install from worktree").selectOption("/repo/corvi");
    const installButton = dialog.getByRole("button", { name: "Install" });
    await installButton.waitFor();
    expect(await dialog.textContent()).toContain("Also update installed extensions (opencode, antigravity)");

    await installButton.click();
    await dialog.getByRole("button", { name: "Restart now" }).waitFor();
    expect(api.installs).toEqual([{ path: "/repo/corvi", extensions: true }]);

    await dialog.getByRole("button", { name: "Restart now" }).click();
    expect(await restarts(page)).toBe(1);
  },
  60_000,
);

test.skipIf(!usable)(
  "an update without the Android app is an update, and says what the phone keeps",
  async () => {
    const status = updated();
    const failed = {
      id: "android",
      label: "build the Android app",
      state: "failed" as const,
      detail: "the Android SDK has no ndk/27.0.12077973",
    };
    const page = await openWith(
      updateApi({ ...status, progress: { ...status.progress!, steps: [...status.progress!.steps, failed] } }),
    );
    await page.locator(".sidebar .icon-entry.update.available").click();
    const dialog = page.locator("dialog");
    await dialog.getByRole("button", { name: "Restart now" }).waitFor();
    expect(await dialog.locator("h3").textContent()).toBe("Updated");
    expect(await dialog.locator(".progress-steps li.failed").textContent()).toContain("has no ndk");
    expect(await dialog.textContent()).toContain("your phone keeps the version it has");
    expect(await dialog.getByRole("button", { name: "Try again" }).count()).toBe(0);
  },
  60_000,
);

const upToDate = (): Status => ({ ...updated(), progress: null, restartPending: false });

/** The update dialog of a computer that can build the Android app, with these phones. */
const withPhones = async (
  initial: PhonesDto,
): Promise<{
  readonly page: Page;
  readonly dialog: Locator;
  readonly serials: string[];
  phones: PhonesDto;
}> => {
  const api = updateApi(upToDate());
  const state = { serials: [] as string[], phones: initial };
  const page = await open(
    "/",
    {
      handle: (request) => {
        if (request.path === "/api/android-app/phones") return state.phones;
        if (request.path !== "/api/android-app/install") return api.handle(request);
        const { serial } = request.body as InstallOnPhoneDto;
        state.serials.push(serial);
        const install: PhoneInstallDto = { serial, state: "building" };
        state.phones = { ...state.phones, install };
        return Response.json(install, { status: 202 });
      },
    },
    { init: hostBridge },
  );
  await page.locator(".sidebar .icon-entry.update").click();
  return Object.assign(state, { page, dialog: page.locator("dialog") });
};

test.skipIf(!usable)(
  "the Android app goes on the phone that was chosen, and the dialog follows it to the end",
  async () => {
    const shown = await withPhones({
      available: true,
      phones: [
        { serial: "A1", name: "Pixel 9", allowed: true },
        { serial: "B2", name: "Fairphone 6", allowed: true },
      ],
      install: null,
    });
    await shown.dialog.getByLabel("Android app").selectOption({ label: "Fairphone 6" });
    await shown.dialog.getByRole("button", { name: "Install on connected phone" }).click();
    await shown.dialog.getByText("Building the app…").waitFor();
    expect(shown.serials).toEqual(["B2"]);
    shown.phones = { ...shown.phones, install: { serial: "B2", state: "failed", reason: "no room left" } };
    await shown.dialog.getByText("Not installed: no room left").waitFor();
    await shown.dialog.getByRole("button", { name: "Install on connected phone" }).click();
    shown.phones = { ...shown.phones, install: { serial: "B2", state: "done" } };
    await shown.dialog.getByText("Installed on Fairphone 6.").waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "without a phone to install on, the dialog says what to do and looks again",
  async () => {
    const shown = await withPhones({ available: true, phones: [], install: null });
    await shown.dialog.getByText("connect a phone by USB").waitFor();
    shown.phones = { ...shown.phones, phones: [{ serial: "C3", name: "C3", allowed: false }] };
    await shown.dialog.getByRole("button", { name: "Look again" }).click();
    await shown.dialog.getByText("allow USB debugging on its screen").waitFor();
    shown.phones = { ...shown.phones, phones: [{ serial: "C3", name: "Pixel 9", allowed: true }] };
    await shown.dialog.getByRole("button", { name: "Look again" }).click();
    await shown.dialog.getByRole("button", { name: "Install on connected phone" }).waitFor();
  },
  60_000,
);

test.skipIf(!usable)(
  "a second phone is found, and told what to do, while the first is ready",
  async () => {
    const pixel = { serial: "A1", name: "Pixel 9", allowed: true };
    const shown = await withPhones({ available: true, phones: [pixel], install: null });
    await shown.dialog.getByRole("button", { name: "Install on connected phone" }).waitFor();
    shown.phones = { ...shown.phones, phones: [pixel, { serial: "C3", name: "C3", allowed: false }] };
    await shown.dialog.getByRole("button", { name: "Look again" }).click();
    await shown.dialog.getByText("C3 does not trust this computer yet").waitFor();
    expect(await shown.dialog.getByLabel("Android app").locator("option").allTextContents()).toEqual([
      "Pixel 9",
    ]);
  },
  60_000,
);
