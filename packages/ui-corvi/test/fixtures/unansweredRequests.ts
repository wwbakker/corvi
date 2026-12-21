/**
 * Not a test of the UI: the two page tests `pageHarness.page.test.ts` runs in a `bun test` of their
 * own, to see what the page harness makes of a request the fake has no answer for. The file's name
 * keeps it out of the suite; run on its own, its first test is meant to fail.
 */
import { test } from "bun:test";
import { usePageHarness } from "../page/harness.ts";

const { usable, open } = await usePageHarness("unanswered-fixture");

const PATH = "/api/nothing-answers-this";

const ask = (path: string): Promise<number> => fetch(path).then((response) => response.status);

test.skipIf(!usable)("asks for what nothing answers", async () => {
  const page = await open("/");
  await page.evaluate(ask, PATH);
});

test.skipIf(!usable)("asks for what its own handler refuses", async () => {
  const page = await open("/", {
    handle: (request) =>
      request.path === PATH ? Response.json({ error: "gone" }, { status: 404 }) : undefined,
  });
  await page.evaluate(ask, PATH);
});
