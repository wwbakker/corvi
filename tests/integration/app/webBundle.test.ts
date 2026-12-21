import { expect, test } from "bun:test";
import { appendFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";

import { buildWeb, bundledSourceDirs } from "@corvi/web/build";
import { requireFreshWebBundle, testTempDir } from "../helpers.ts";

/**
 * The stale-bundle tripwire, pinned both ways (../helpers.ts): the page tests serve the built
 * bundle, so one the sources do not make means every page assertion reads yesterday's UI. A check
 * that never refuses is not evidence: the builds here are a current one, one with a file that
 * differs, and one never made.
 */

test("a build of these sources is accepted, however old its files look", async () => {
  const dist = await buildWeb({ outDir: await testTempDir("web-bundle") });
  const then = new Date("2020-01-01T00:00:00Z");
  for (const name of ["app.js", "styles.css"]) await utimes(join(dist, name), then, then);
  await requireFreshWebBundle(dist);
}, 30_000);

test("the development build, which --watch makes, is these sources' too", async () => {
  await requireFreshWebBundle(
    await buildWeb({ outDir: await testTempDir("web-bundle-dev"), development: true }),
  );
}, 30_000);

test.each(["app.js", "styles.css"])(
  "a build whose %s is not what the sources make is refused, and the build that fixes it is named",
  async (name) => {
    const dist = await buildWeb({ outDir: await testTempDir("web-bundle-old") });
    await appendFile(join(dist, name), "\n/* as it was before an edit */\n");
    await expect(requireFreshWebBundle(dist)).rejects.toThrow("bun run build:web");
    await rm(join(dist, name));
    await expect(requireFreshWebBundle(dist)).rejects.toThrow("bun run build:web");
  },
  30_000,
);

test("a page never built is refused, not waved through", async () => {
  await expect(requireFreshWebBundle(await testTempDir("web-bundle-none"))).rejects.toThrow(
    "bun run build:web",
  );
}, 30_000);

test("the directories --watch follows are the web app's @corvi/ui-* dependencies", () => {
  for (const name of ["ui-terminal", "ui-corvi"])
    expect(bundledSourceDirs()).toContain(join(import.meta.dir, "..", "..", "..", "packages", name, "src"));
});
