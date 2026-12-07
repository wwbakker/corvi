import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

/**
 * `app-root/navigation.ts` is evaluated on its own by `bun run screens`: the base revision's copy,
 * out of an extracted tree with no dependencies installed (`readBaseRoutes`,
 * scripts/screens/screens.ts). That only works while everything it imports is a type, which is
 * erased; a runtime import would fail there, far from the edit that added it.
 */
test("navigation.ts has no runtime imports", async () => {
  const source = await Bun.file(
    fileURLToPath(new URL("../src/app-root/navigation.ts", import.meta.url)),
  ).text();
  // What is left to load once the types are erased.
  const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(source);
  expect(imports.map((found) => found.path)).toEqual([]);
});
