import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { workerRunning } from "@corvi/terminals/node/workers";

import type { BuiltImageDto } from "@corvi/contracts/runners";
import { lookAt, removeOldImages } from "../src/terminals/server/imageCleanup.ts";
import { builtImages } from "../src/terminals/server/images.ts";
import { runEffect } from "./helpers.ts";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * The images container profiles were built into: asking for them must not start a worker, and the ones
 * nothing needs go a week after the last use.
 * A state directory of this file's own, so no other file's worker is there; the one before is put
 * back for the files after it.
 */
const stateBefore = process.env.XDG_STATE_HOME;
let own: string;

beforeAll(async () => {
  own = await testTempDir("built-images");
  process.env.XDG_STATE_HOME = join(own, "state");
});

afterAll(async () => {
  if (stateBefore === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = stateBefore;
  await rm(own, { recursive: true, force: true });
});

test("a read of the built images starts no worker: it says the worker is stopped", async () => {
  expect(workerRunning(LOCAL_WORKER)).toBe(false);
  expect(await runEffect(builtImages())).toEqual({
    images: [],
    problem: "No terminal has run on this machine since it started, so its images are not known yet.",
    stopped: true,
  });
  // Nor does the look for old ones.
  await runEffect(removeOldImages);
  expect(workerRunning(LOCAL_WORKER)).toBe(false);
});

test("an image goes a week after it was last of use, and use starts the week again", () => {
  const day = 24 * 60 * 60 * 1000;
  const image = (tag: string, more: Partial<BuiltImageDto> = {}): BuiltImageDto => ({
    tag,
    size: "1GB",
    created: "2026-12-01",
    inUse: false,
    profiles: [],
    ...more,
  });
  const built = { profiles: [{ key: "workspace:node", label: "Node" }] };
  const first = lookAt([image("old"), image("used", { inUse: true }), image("built", built)], {}, 0);
  expect(first).toEqual({ since: { old: 0 }, due: [] });
  const sixth = lookAt([image("old"), image("used")], first.since, 6 * day);
  expect(sixth).toEqual({ since: { old: 0, used: 6 * day }, due: [] });
  expect(lookAt([image("old"), image("used")], sixth.since, 7 * day).due).toEqual(["old"]);
  // Used in between: it starts over. One that is gone is forgotten.
  const again = lookAt([image("used", { inUse: true })], sixth.since, 8 * day);
  expect(again.since).toEqual({});
  expect(lookAt([image("used")], again.since, 14 * day).due).toEqual([]);
});
