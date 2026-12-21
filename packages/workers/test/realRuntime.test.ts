/**
 * The built-image questions asked of a real `docker` or `podman`: what the stand-in runtime only
 * imitates (the lines `images` and `ps` print). Opt-in, as it touches a machine's runtime:
 * `CORVI_REAL_RUNTIME_TEST=podman bun run test unit packages/workers/test/realRuntime.test.ts`.
 *
 * Every name it uses is its own: an image built from a Containerfile that says a fresh id (`FROM
 * scratch`, so nothing is pulled), a container made of it and never started. Both are removed
 * whatever happens; no other image or container is touched.
 */
import { describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";

import { imageTagOf, listEnvironmentImages, removeEnvironmentImages } from "../src/node/host/container.ts";

const program = process.env.CORVI_REAL_RUNTIME_TEST;
const kind = program === "docker" || program === "podman" ? program : undefined;

const runtime = (args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(program ?? "", [...args], { timeout: 120_000 }, (error, stdout, stderr) =>
      error === null
        ? resolve(stdout)
        : reject(new Error(`${args[0]}: ${String(stderr).trim() || error.message}`)),
    );
  });

/** Gone whether it was there or not. */
const removed = (args: readonly string[]): Promise<void> =>
  runtime(args).then(
    () => undefined,
    () => undefined,
  );

describe.skipIf(kind === undefined)(`built images on a real ${kind ?? "runtime"}`, () => {
  test("an image Corvi built is listed, in use while a container of it exists, and then removed", async () => {
    const dir = await testTempDir("real-runtime");
    const text = `FROM scratch\nLABEL corvi.test=${randomUUID()}\n`;
    const tag = imageTagOf(text);
    const container = `corvi-test-${randomUUID().slice(0, 12)}`;
    try {
      const file = join(dir, "Containerfile");
      await writeFile(file, text);
      await runtime(["build", "--tag", tag, "--file", file, dir]);

      const listed = (await listEnvironmentImages({ program: program ?? "", kind: kind ?? "docker" })).find(
        (image) => image.tag === tag,
      );
      expect(listed?.size).not.toBe("");
      expect(listed?.created).not.toBe("");
      expect(listed?.inUse).toBe(false);

      // Made, never started: a scratch image has no program to run.
      await runtime(["create", "--name", container, tag, "/none"]);
      const used = (await listEnvironmentImages({ program: program ?? "", kind: kind ?? "docker" })).find(
        (image) => image.tag === tag,
      );
      expect(used?.inUse).toBe(true);

      await runtime(["rm", container]);
      expect(
        await removeEnvironmentImages({ program: program ?? "", kind: kind ?? "docker" }, [tag]),
      ).toEqual({
        removed: [tag],
        failed: [],
      });
      const after = await listEnvironmentImages({ program: program ?? "", kind: kind ?? "docker" });
      expect(after.some((image) => image.tag === tag)).toBe(false);
    } finally {
      await removed(["rm", "--force", container]);
      await removed(["image", "rm", "--force", tag]);
      await rm(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
