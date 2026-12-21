import { test, expect } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { buildWeb } from "../src/node/build.ts";
import { testTempDir } from "@corvi/test-support/temp";
/**
 * The page's bundle is browser code. The build is half the test — a specifier the bundler cannot
 * resolve fails it — and the output is grepped for Node builtin schemes, so an import that would
 * only fail in the browser cannot sneak in. This is the isolation the removed out-of-tree client
 * chunks used to complicate: with one bundle and no runtime imports, there is one place to check.
 */
test("the page bundle is browser-only", async () => {
  const out = await testTempDir("bundle");
  try {
    await buildWeb({ outDir: out });
    const script = await Bun.file(join(out, "app.js")).text();
    expect(script.length).toBeGreaterThan(0);
    expect(script).not.toMatch(/(?:from|require\()\s*["']node:/);
    // React's production build: the development one runs every mount's reads twice.
    expect(script).toContain("react-dom-client.production.js");
    expect(script).not.toContain("react-dom-client.development.js");
    // The page's other assets are built beside it, not fetched at runtime.
    expect(await Bun.file(join(out, "index.html")).exists()).toBe(true);
    expect(await Bun.file(join(out, "styles.css")).exists()).toBe(true);
    // The icon font `bun install` fetched ships with its licences beside it.
    for (const file of ["SymbolsNerdFontMono-Regular.ttf", "LICENSE", "README.md"]) {
      expect(await Bun.file(join(out, "fonts", file)).exists()).toBe(true);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
