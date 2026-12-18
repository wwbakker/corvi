import { expect, test } from "bun:test";
import type { PromptSummaryDto, RunResultDto, ScriptSummaryDto } from "@corvi/contracts/scripts-and-prompts";
import { budget, until } from "@corvi/test-support/wait";
import { CHANGE } from "./page/answers.ts";
import { usePageHarness } from "./page/harness.ts";
import type { FakeRequest } from "./page/server.ts";

/**
 * The change's menu in the title row, through the page: the scripts and then the prompts, each block
 * started by a line, under the change's own entries — one that does not fit the window you are on
 * disabled and saying why; a script and a
 * prompt that share a label are two entries; and each runs through its own route. Which entries fit
 * which window is pinned in scriptPromptMenu.test.ts; the delivery itself in the server's tests.
 */
const { usable, open, fake } = await usePageHarness("script-prompt-menu");

const SCRIPTS_PATH = `/api/changes/${CHANGE.id}/scripts`;
const PROMPTS_PATH = `/api/changes/${CHANGE.id}/prompts`;

const scripts: ScriptSummaryDto[] = [
  { key: "workspace:scripts/check", label: "Check", target: "new", source: "workspace" },
  // The fake's window is a plain shell: a script for the active window fits it.
  { key: "workspace:scripts/here", label: "Here", target: "active", source: "workspace" },
];

const prompts: PromptSummaryDto[] = [
  // The same label as a script: two entries all the same.
  { key: "workspace:prompts/check", label: "Check", target: "new", source: "workspace" },
  // A prompt for the agent you are on does not fit a shell: listed, disabled, saying why.
  { key: "builtin:workflow", label: "Follow the workflow", target: "active", source: "builtin" },
];

const ran: RunResultDto = { submitted: true, started: true, window: { id: "@2", label: "Check" } };

const runs = (): FakeRequest[] =>
  fake().requests.filter(
    (request) =>
      request.method === "POST" && (request.path === SCRIPTS_PATH || request.path === PROMPTS_PATH),
  );

test.skipIf(!usable)(
  "the menu lists the scripts, then the prompts, disables one that does not fit the window, and runs each through its own route",
  async () => {
    const page = await open(`/changes/${CHANGE.id}`, {
      answers: { [SCRIPTS_PATH]: scripts, [PROMPTS_PATH]: prompts },
      handle: (request) =>
        request.method === "POST" && (request.path === SCRIPTS_PATH || request.path === PROMPTS_PATH)
          ? ran
          : undefined,
    });
    const open_ = async (): Promise<void> => {
      await page.locator(".change-bar button.actions").click({ timeout: budget(10_000) });
      await page.locator(".change-bar .menu-items").waitFor();
    };
    await open_();
    const items = page.locator(".change-bar .menu-items button");
    // The change's own entries are there at once; the scripts and prompts once their lists answer.
    // Two lists, each its own request: wait for an entry of each.
    await items.filter({ hasText: "Here" }).waitFor();
    await items.filter({ hasText: "Follow the workflow" }).waitFor();
    const labels = await items.allTextContents();
    // The scripts' block, then the prompts': each starts with a line, and the cheat sheet ends the menu.
    const check = labels.indexOf("Check");
    expect(labels.slice(check, check + 4)).toEqual(["Check", "Here", "Check", "Follow the workflow"]);
    expect(labels.at(-1)).toBe("terminal cheat sheet");
    const separated = await items.evaluateAll((buttons) =>
      buttons.map((button) => button.classList.contains("separated")),
    );
    expect(separated.slice(check, check + 4)).toEqual([true, false, true, false]);
    // The one that does not fit the shell you are on is there, disabled, and says why.
    const follow = items.nth(check + 3);
    expect(await follow.isDisabled()).toBe(true);
    expect(await follow.getAttribute("title")).toBe(
      "Switch to an agent's window first: this prompt goes into the window you are on",
    );
    expect(await items.nth(check + 1).isDisabled()).toBe(false);
    // Each entry says what it is.
    expect(await items.nth(check).getAttribute("title")).toBe("Script, in a new window");
    expect(await items.nth(check + 2).getAttribute("title")).toBe("Prompt, in a new window");

    // The script runs through the scripts' route, by its key.
    await items.nth(check).click();
    await until(async () => runs().length, 1, budget(10_000));
    expect(runs()[0]).toMatchObject({ path: SCRIPTS_PATH, body: { key: "workspace:scripts/check" } });

    // The prompt of the same label, through the prompts'.
    await open_();
    await page
      .locator(".change-bar .menu-items button")
      .nth(check + 2)
      .click();
    await until(async () => runs().length, 2, budget(10_000));
    expect(runs()[1]).toMatchObject({ path: PROMPTS_PATH, body: { key: "workspace:prompts/check" } });
  },
  60_000,
);
