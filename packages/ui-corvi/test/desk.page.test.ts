import { expect, test } from "bun:test";
import type { Page } from "playwright";

import type { DeskReportDto } from "@corvi/contracts/desk";

import { usePageHarness } from "./page/harness.ts";

/** What the page tells the server about being used, for the phone that then stays silent. */
const { usable, open } = await usePageHarness("desk");

/** The reports the page made since the last time this was asked. */
const watchReports = (page: Page): (() => DeskReportDto[]) => {
  const reports: DeskReportDto[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/desk")
      reports.push(request.postDataJSON() as DeskReportDto);
  });
  return () => reports.splice(0);
};

/** Have the page lose or get the focus as the system says it: a headless page always has it. */
const focus = (page: Page, has: boolean): Promise<void> =>
  page.evaluate((focused) => {
    document.hasFocus = () => focused;
    window.dispatchEvent(new Event(focused ? "focus" : "blur"));
  }, has);

test.if(usable)("a page says that it is used now and then, and at once that it is left", async () => {
  const page = await open("/");
  await page.getByRole("button").first().waitFor();
  const reports = watchReports(page);
  await focus(page, false);
  await focus(page, true);
  const [left, back, ...more] = reports();
  expect(left).toMatchObject({ using: false });
  expect(back).toEqual({ page: left!.page, using: true });
  expect(more).toEqual([]);

  // Used all the time, and said once.
  await page.mouse.move(10, 10);
  await page.keyboard.press("Shift");
  await focus(page, false);
  // Behind another window it is not used, whatever passes over it.
  await page.mouse.move(20, 20);
  await focus(page, true);
  expect(reports()).toEqual([
    { page: left!.page, using: false },
    { page: left!.page, using: true },
  ]);
});
