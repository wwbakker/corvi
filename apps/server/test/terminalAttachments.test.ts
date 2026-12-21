import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Exit, Fiber } from "effect";
import { waitFor } from "@corvi/test-support/wait";
import {
  ATTACHMENTS_DIR,
  attachmentName,
  numberedName,
  storeAttachment,
} from "../src/terminals/server/attachments.ts";
import { testTempDir } from "./helpers.ts";

const streamOf = (...chunks: readonly string[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });

describe("terminal attachments on the server", () => {
  test("a name is one usable path segment", () => {
    expect(attachmentName("shot.png")).toBe("shot.png");
    expect(attachmentName("../../etc/passwd")).toBe("passwd");
    expect(attachmentName("C:\\Users\\me\\notes.txt")).toBe("notes.txt");
    expect(attachmentName("a\u0000b\nc.txt")).toBe("abc.txt");
    expect(attachmentName("..")).toBe("attachment");
    expect(attachmentName("dir/")).toBe("attachment");
    expect(attachmentName("")).toBe("attachment");
    const long = attachmentName(`${"x".repeat(400)}.png`);
    expect(long.length).toBe(160);
    expect(long.endsWith(".png")).toBe(true);
  });

  test("a taken name is numbered before its extension", () => {
    expect(numberedName("shot.png", 0)).toBe("shot.png");
    expect(numberedName("shot.png", 2)).toBe("shot-2.png");
    expect(numberedName("Makefile", 1)).toBe("Makefile-1");
    expect(numberedName(".env", 1)).toBe(".env-1");
  });

  test("stores the body under the change's attachments, never overwriting", async () => {
    const change = await testTempDir("attach");
    const first = await Effect.runPromise(storeAttachment(change, "shot.png", streamOf("one", "-two")));
    const second = await Effect.runPromise(storeAttachment(change, "shot.png", streamOf("three")));
    expect(first).toBe(join(change, ATTACHMENTS_DIR, "shot.png"));
    expect(second).toBe(join(change, ATTACHMENTS_DIR, "shot-1.png"));
    expect(await readFile(first, "utf8")).toBe("one-two");
    expect(await readFile(second, "utf8")).toBe("three");
  });

  test("a body that fails midway leaves no file behind", async () => {
    const change = await testTempDir("attach-fail");
    const failing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"));
        controller.error(new Error("the client went away"));
      },
    });
    const exit = await Effect.runPromiseExit(storeAttachment(change, "half.bin", failing));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await readdir(join(change, ATTACHMENTS_DIR))).toEqual([]);
  });

  test("a change directory that is gone is not recreated", async () => {
    const gone = join(await testTempDir("attach-gone"), "moved-to-the-archive");
    const failure = await Effect.runPromise(Effect.flip(storeAttachment(gone, "late.txt", streamOf("x"))));
    expect(failure._tag).toBe("BadRequestError");
    expect(await readdir(dirname(gone))).toEqual([]);
  });

  test("an empty body is the caller's mistake too, and leaves no file behind", async () => {
    // What the server hands a route for a POST that sent nothing: an empty stream, not null.
    const change = await testTempDir("attach-zero");
    const failure = await Effect.runPromise(Effect.flip(storeAttachment(change, "empty.png", streamOf())));
    expect(failure._tag).toBe("BadRequestError");
    expect(await readdir(join(change, ATTACHMENTS_DIR))).toEqual([]);
  });

  test("an upload interrupted midway leaves no partial file", async () => {
    const change = await testTempDir("attach-interrupted");
    // One chunk, and then nothing more: a client that went away mid-upload.
    const stalled = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode("partial")),
    });
    const fiber = Effect.runFork(storeAttachment(change, "half.bin", stalled));
    const dir = join(change, ATTACHMENTS_DIR);
    await waitFor("the upload's file", async () => (await readdir(dir).catch(() => [])).length > 0);
    await Effect.runPromise(Fiber.interrupt(fiber));
    // Interrupting aborts the upload's signal without waiting for the clean-up that follows it.
    await waitFor("the partial file to go", async () => (await readdir(dir)).length === 0);
  });

  test("a request without a body is the caller's mistake", async () => {
    const change = await testTempDir("attach-empty");
    const failure = await Effect.runPromise(Effect.flip(storeAttachment(change, "x", null)));
    expect(failure._tag).toBe("BadRequestError");
  });
});
