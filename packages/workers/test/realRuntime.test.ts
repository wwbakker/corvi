/**
 * The built-image questions asked of a real `docker` or `podman`: what the stand-in runtime only
 * imitates (the lines `images` and `ps` print). Opt-in, as it touches a machine's runtime:
 * `CORVI_REAL_RUNTIME_TEST=podman bun run test unit packages/workers/test/realRuntime.test.ts`.
 *
 * Every name it uses is its own: images built from Containerfiles that say a fresh id, containers
 * made of them. They are removed whatever happens; no other image or container is touched. The
 * built-in profile's build needs the network, and leaves the base image it pulled.
 */
import { describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";

import { builtinContainerProfilesDir } from "../src/node/containers.ts";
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

  test("the built-in image is built without a program whose version cannot be installed, which says so", async () => {
    const dir = await testTempDir("real-runtime-agents");
    const profile = await readFile(join(builtinContainerProfilesDir(), "default.container.md"), "utf8");
    // As the server writes it: one version nobody published, and the others left out.
    const text = `${profile.slice(profile.indexOf("\n---\n") + 5)}\nLABEL corvi.test=${randomUUID()}\n`
      .replace(/^ARG CORVI_\w+_VERSION$/gm, "$&=")
      .replace("ARG CORVI_PI_VERSION=", "ARG CORVI_PI_VERSION=9999.0.0");
    const tag = imageTagOf(text);
    try {
      const file = join(dir, "Containerfile");
      await writeFile(file, text);
      await runtime(["build", "--tag", tag, "--file", file, dir]);
      const said = await runtime([
        "run",
        "--rm",
        tag,
        "sh",
        "-c",
        'pi 2>&1; echo "exit $?"; command -v claude opencode agy; true',
      ]);
      expect(said).toContain("pi 9999.0.0 could not be installed");
      expect(said.trim().split("\n").at(-1)).toBe("exit 127");
    } finally {
      await removed(["image", "rm", "--force", tag]);
      await rm(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
