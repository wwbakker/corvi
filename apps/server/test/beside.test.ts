import { expect, test } from "bun:test";
import { readlink } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { HOST_PROGRAM, hostProgram } from "@corvi/terminal-host/node/host-identity";

import { besideIn } from "../src/beside.ts";

test("a folder that is kept goes along with the build", async () => {
  const folder = join(await testTempDir("beside"), "kept");
  await besideIn(folder, "/an/older/corvi");
  expect(await besideIn(folder, "/this/corvi")).toEqual({ CORVI_PROGRAMS: folder });
  expect(await Bun.file(join(folder, "corvi")).text()).toBe("#!/bin/sh\nexec '/this/corvi' \"$@\"\n");
  expect(await readlink(join(folder, HOST_PROGRAM))).toBe(hostProgram());
});
