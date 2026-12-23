/**
 * The Configuration view as a page test drives it: its tree (one file browser, Built-in and each
 * workspace a folder at its top) and the editor a file opens in.
 */
import type { Locator, Page } from "playwright";
import { budget, until } from "@corvi/test-support/wait";

/** The row of a path of the tree: its place's folder (`Built-in`, a workspace id), then the path. */
export const configRow = (page: Page, path: string): Locator =>
  page.locator(`.configuration-tree .fb-tree [data-path="${path}"]`);

/** Open every folder on the way to `path` (`default/prompts/review/brief.prompt.md`), then the file. */
export const openConfigFile = async (page: Page, path: string): Promise<void> => {
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    const folder = configRow(page, parts.slice(0, depth).join("/"));
    await folder.waitFor({ timeout: budget(10_000) });
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await configRow(page, path).click();
  await until(
    async () => (await page.locator(".configuration-editor .hint", { hasText: "Open a file" }).count()) === 0,
    true,
    budget(10_000),
  );
};
