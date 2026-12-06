/**
 * Every `bun test` run scales its test timeouts by `budget` — wrapper, lone file or IDE — so a
 * test states its timeout as a plain literal and CI's `CORVI_TEST_WAIT_SCALE` still applies to it
 * (`@corvi/test-support/timeouts` says why literals). `bun:test` is replaced for every file the
 * run loads: the files keep importing `test` from it as they always have.
 *
 * Wired in `bunfig.toml` (`[test] preload`). `packages/test-support/test/timeouts.test.ts` fails
 * if a Bun upgrade stops this from taking effect.
 */
import * as bunTest from "bun:test";
import { scaleTestTimeouts } from "@corvi/test-support/timeouts";

const scaled = scaleTestTimeouts(bunTest);
// The default export (`import bunTest from "bun:test"`) carries the same functions: it is scaled
// too. Bun's types do not declare it. `require("bun:test")` is not mocked, and nothing here uses it.
const unscaledDefault: unknown = Reflect.get(bunTest, "default");
bunTest.mock.module("bun:test", () => ({
  ...bunTest,
  ...scaled,
  default: { ...(typeof unscaledDefault === "object" ? unscaledDefault : {}), ...scaled },
}));
