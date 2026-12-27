/** Lint keeps Node, Bun and the Effect runtime out of the pure modules, at any depth of the import. */
import { expect, test } from "bun:test";
import { lintReports } from "./lint-probe.ts";

const DOMAIN = "packages/ui-corvi/src/domain/a/probe.ts";
const PAGE_MODEL = "packages/ui-corvi/src/a/model.ts";
const SERVER_MODEL = "apps/server/src/a/model.ts";

const importReports = (path: string, from: string): Promise<number> =>
  lintReports("eslint(no-restricted-imports)", path, `import * as a from "${from}";\nexport const b = a;\n`);

const IMPURE = [
  "node:fs",
  "node:fs/promises",
  "bun",
  "bun:test",
  "effect",
  "effect/Schema",
  "effect/unstable/ai",
];

test.each([DOMAIN, PAGE_MODEL, SERVER_MODEL].flatMap((path) => IMPURE.map((from) => [path, from] as const)))(
  "%s may not import %s",
  async (path, from) => {
    expect(await importReports(path, from)).toBe(1);
  },
  30_000,
);

test("the domain may not import an effect/errors.ts of ours", async () => {
  expect(await importReports(DOMAIN, "../../effect/errors.ts")).toBe(1);
}, 30_000);

test.each([
  [DOMAIN, "./model.ts"],
  [DOMAIN, "@corvi/contracts"],
  [SERVER_MODEL, "./file.ts"],
  ["apps/server/src/a/file.ts", "node:fs/promises"],
])(
  "%s may import %s",
  async (path, from) => {
    expect(await importReports(path, from)).toBe(0);
  },
  30_000,
);
