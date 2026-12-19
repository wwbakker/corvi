import { expect, test } from "bun:test";

import { stopRunHost, stopTestServer } from "./helpers.ts";

/** What a file's `afterAll` calls when its tests were skipped, or its setup failed half way. */
test("stopping a server whose setup never started does nothing", async () => {
  expect(await stopTestServer(undefined, undefined)).toBeUndefined();
  expect(await stopRunHost(undefined)).toBeUndefined();
});
