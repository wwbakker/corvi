import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { workerRunning } from "@corvi/terminals/node/workers";

import { builtImages, removeUnusedImages } from "../src/terminals/server/images.ts";
import { runEffect } from "./helpers.ts";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * Settings › Workers › Built images asks the local worker; reading the page must not start one.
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
    problem: "The local worker has not started yet, so it has not been asked.",
    stopped: true,
  });
  // Removing the unused ones is no start either: with none listed, none is removed.
  expect(await runEffect(removeUnusedImages())).toEqual({ removed: [], failed: [] });
  expect(workerRunning(LOCAL_WORKER)).toBe(false);
});
