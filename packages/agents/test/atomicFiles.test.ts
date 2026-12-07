import { testTempDir } from "@corvi/test-support/temp";
import { expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Deferred, Effect, Fiber } from "effect";
import { keyedLock, writeFileAtomic } from "../src/node/atomicFiles.ts";

const inTempDir = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await testTempDir("atomic-files");
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("an atomic write replaces the file and leaves no temporary file", () =>
  inTempDir(async (dir) => {
    const file = join(dir, "config.json");
    await writeFile(file, "old");
    await Effect.runPromise(writeFileAtomic(file, "new"));
    expect(await readFile(file, "utf8")).toBe("new");
    expect(await readdir(dir)).toEqual(["config.json"]);
  }));

test("an atomic write with a mode gives the file exactly that mode, whatever the umask", () =>
  inTempDir(async (dir) => {
    const file = join(dir, "config.json");
    const previous = process.umask(0o077);
    try {
      await Effect.runPromise(writeFileAtomic(file, "{}", { mode: 0o640 }));
    } finally {
      process.umask(previous);
    }
    expect((await stat(file)).mode & 0o777).toBe(0o640);
  }));

test("a failed rename fails at the replace step and removes the temporary file", () =>
  inTempDir(async (dir) => {
    // A non-empty directory cannot be replaced by a file.
    const target = join(dir, "taken");
    await mkdir(target);
    await writeFile(join(target, "inside"), "");
    const error = await Effect.runPromise(Effect.flip(writeFileAtomic(target, "x")));
    expect(error.step).toBe("replace");
    expect(error.path).toBe(target);
    expect(await readdir(dir)).toEqual(["taken"]);
  }));

test("a write into a missing directory fails at the write step", () =>
  inTempDir(async (dir) => {
    const file = join(dir, "missing", "config.json");
    const error = await Effect.runPromise(Effect.flip(writeFileAtomic(file, "x")));
    expect(error.step).toBe("write");
    expect(await readdir(dir)).toEqual([]);
  }));

test("an interrupted atomic write leaves a whole file and no temporary file", () =>
  inTempDir(async (dir) => {
    const file = join(dir, "config.json");
    await writeFile(file, "old");
    const content = "new".repeat(100_000);
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(writeFileAtomic(file, content));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
      }),
    );
    expect(["old", content]).toContain(await readFile(file, "utf8"));
    expect(await readdir(dir)).toEqual(["config.json"]);
  }));

test("one atomic-write effect can run twice at once: each run has its own temporary file", () =>
  inTempDir(async (dir) => {
    const file = join(dir, "config.json");
    const write = writeFileAtomic(file, "same");
    await Effect.runPromise(Effect.all([write, write], { concurrency: "unbounded" }));
    expect(await readFile(file, "utf8")).toBe("same");
    expect(await readdir(dir)).toEqual(["config.json"]);
  }));

test("a keyed lock holds a waiter back until the holder finishes, and leaves other keys free", async () => {
  const lock = keyedLock();
  const order = await Effect.runPromise(
    Effect.gen(function* () {
      const order: string[] = [];
      const release = yield* Deferred.make<void>();
      const holding = yield* Deferred.make<void>();
      const queued = yield* Deferred.make<void>();
      const first = yield* Effect.forkChild(
        lock("a")(
          Effect.gen(function* () {
            order.push("a1 start");
            yield* Deferred.succeed(holding, undefined);
            yield* Deferred.await(release);
            order.push("a1 end");
          }),
        ),
      );
      yield* Deferred.await(holding);
      const second = yield* Effect.forkChild(
        Deferred.succeed(queued, undefined).pipe(
          Effect.andThen(lock("a")(Effect.sync(() => order.push("a2")))),
        ),
      );
      yield* Deferred.await(queued);
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      // Another key runs while "a" is held, and the waiter on "a" has not.
      yield* lock("b")(Effect.sync(() => order.push("b")));
      order.push("released");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      return order;
    }),
  );
  expect(order).toEqual(["a1 start", "b", "released", "a1 end", "a2"]);
});

test("a key whose holder left while another waited still holds back the next one", async () => {
  // A key is forgotten when nobody uses it. A waiter is a user: were the key forgotten when its
  // first holder left, a newcomer would get a lock of its own and run beside the waiter.
  const lock = keyedLock();
  const order = await Effect.runPromise(
    Effect.gen(function* () {
      const order: string[] = [];
      const releaseFirst = yield* Deferred.make<void>();
      const releaseSecond = yield* Deferred.make<void>();
      const firstHolds = yield* Deferred.make<void>();
      const secondHolds = yield* Deferred.make<void>();
      const first = yield* Effect.forkChild(
        lock("a")(Deferred.succeed(firstHolds, undefined).pipe(Effect.andThen(Deferred.await(releaseFirst)))),
      );
      yield* Deferred.await(firstHolds);
      const second = yield* Effect.forkChild(
        lock("a")(
          Effect.gen(function* () {
            order.push("second start");
            yield* Deferred.succeed(secondHolds, undefined);
            yield* Deferred.await(releaseSecond);
            order.push("second end");
          }),
        ),
      );
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Fiber.join(first);
      yield* Deferred.await(secondHolds);
      const third = yield* Effect.forkChild(lock("a")(Effect.sync(() => order.push("third"))));
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      order.push("released");
      yield* Deferred.succeed(releaseSecond, undefined);
      yield* Fiber.join(second);
      yield* Fiber.join(third);
      // Everyone gone, the key starts afresh and works as before.
      yield* lock("a")(Effect.sync(() => order.push("afresh")));
      return order;
    }).pipe(Effect.timeout("2 seconds")),
  );
  expect(order).toEqual(["second start", "released", "second end", "third", "afresh"]);
});

test("a keyed lock is forgotten, not left held, when the effect waiting for it is interrupted", async () => {
  const lock = keyedLock();
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const holding = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        lock("a")(Deferred.succeed(holding, undefined).pipe(Effect.andThen(Deferred.await(release)))),
      );
      yield* Deferred.await(holding);
      const waiter = yield* Effect.forkChild(lock("a")(Effect.succeed("never")));
      for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      yield* Fiber.interrupt(waiter);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holder);
      return yield* lock("a")(Effect.succeed("next"));
    }).pipe(Effect.timeout("2 seconds")),
  );
  expect(result).toBe("next");
});

test("a keyed lock is released when the effect under it fails", async () => {
  const lock = keyedLock();
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.flip(lock("a")(Effect.fail("boom")));
      return yield* lock("a")(Effect.succeed("next"));
    }).pipe(Effect.timeout("1 second")),
  );
  expect(result).toBe("next");
});

test("two keyed-lock sets do not block each other on the same key", async () => {
  const first = keyedLock();
  const second = keyedLock();
  const result = await Effect.runPromise(
    first("a")(second("a")(Effect.succeed("both"))).pipe(Effect.timeout("1 second")),
  );
  expect(result).toBe("both");
});
