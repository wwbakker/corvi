import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { poll, until, waitFor, writeOnceQuiet } from "@corvi/test-support/wait";

let written: string[];
let stderr: ReturnType<typeof spyOn>;

beforeEach(() => {
  written = [];
  stderr = spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  stderr.mockRestore();
});

test("a wait that runs out fails, naming its caller, what it wanted and what it last read", async () => {
  const failure = await until(async () => "1", "2", 50, 10).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  const message = (failure as Error).message;
  expect(message).toContain("until: gave up after 50ms at ");
  expect(message).toContain("wait.test.ts:");
  expect(message).toContain('wanted "2", last read "1"');
  expect(written).toEqual([]);
});

test("a wait that is met resolves with the value and logs nothing", async () => {
  let reads = 0;
  expect(await until(async () => ++reads, 3, 1_000, 5)).toBe(3);
  expect(written).toEqual([]);
});

test("a wait compares by value: an array is met by an equal one, and a wrong one shows both", async () => {
  let reads = 0;
  expect(await until(async () => ["a", String(++reads)], ["a", "2"], 1_000, 5)).toEqual(["a", "2"]);
  const failure = await until(async () => ["a", "1"], ["a", "2"], 30, 5).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect((failure as Error).message).toContain('wanted ["a","2"], last read ["a","1"]');
});

test("a wait through waitFor names what never happened and the test line, not waitFor", async () => {
  const failure = await waitFor("a fact", async () => false, 30).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("timed out waiting for a fact (after 30ms at ");
  expect((failure as Error).message).toContain("wait.test.ts:");
  expect(written).toEqual([]);
});

test("a gate through waitFor that opens resolves and logs nothing", async () => {
  let reads = 0;
  expect(await waitFor("a fact", async () => ++reads >= 3, 1_000)).toBeUndefined();
  expect(reads).toBe(3);
  expect(written).toEqual([]);
});

test("a wait looks often at first, and at most every 200ms once it is long", async () => {
  const looks: number[] = [];
  const start = performance.now();
  await waitFor("a second", async () => looks.push(performance.now() - start) > 0 && looks.at(-1)! > 1_000);
  // 0, 10, 30, 70, 150, 310, 510: a timer may be late, never early.
  expect(looks.length).toBeGreaterThanOrEqual(3);
  expect(looks.length).toBeLessThanOrEqual(10);
  expect(looks[1]!).toBeLessThan(150);
});

test("a given step is kept from the first look on", async () => {
  const looks: number[] = [];
  await waitFor("three looks", async () => looks.push(performance.now()) === 3, 5_000, 100);
  // A timer may fire up to a millisecond early.
  expect(looks[1]! - looks[0]!).toBeGreaterThan(98);
  expect(looks[2]! - looks[1]!).toBeGreaterThan(98);
});

test("a poll returns the last value it read, and says so on stderr when it runs out", async () => {
  expect(
    await poll(
      async () => "1",
      (value) => value === "2",
      50,
      10,
    ),
  ).toBe("1");
  expect(written).toHaveLength(1);
  expect(written[0]).toContain("poll: gave up after 50ms at ");
  expect(written[0]).toContain("wait.test.ts:");
  expect(written[0]).toContain('last read "1"');
});

test("a poll takes the first value it accepts", async () => {
  let reads = 0;
  expect(
    await poll(
      async () => ++reads,
      (value) => value >= 3,
      1_000,
      5,
    ),
  ).toBe(3);
  expect(written).toEqual([]);
});

test("a long value is cut short", async () => {
  const failure = await until(async () => "x".repeat(1_000), "y", 10, 5).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("…");
  expect((failure as Error).message.length).toBeLessThan(500);
});

test("writeOnceQuiet writes only after the stream stops moving, then waits for it to grow", async () => {
  // A stream that moves for its first three reads, rests, and grows once wroteAt to.
  const before = [0, 5, 9, 9];
  let reads = 0;
  let wroteAt: number | undefined;
  let size = 0;
  const offset = (): Promise<number> => {
    if (wroteAt === undefined) size = before[Math.min(reads, before.length - 1)] ?? 0;
    else size += 10;
    reads++;
    return Promise.resolve(size);
  };
  await writeOnceQuiet(
    offset,
    () => {
      wroteAt = reads;
    },
    25,
    5_000,
  );
  // Written after two reads agreed on 9, not on the first read of it; done once 9 + 25 was passed.
  expect(wroteAt).toBe(4);
  expect(size).toBeGreaterThanOrEqual(34);

  // A stream that never grows enough fails, naming what it waited for.
  const stuck = await writeOnceQuiet(
    () => Promise.resolve(7),
    () => undefined,
    1,
    300,
  ).then(
    () => "grew",
    (error: unknown) => String(error),
  );
  expect(stuck).toContain("the stream to grow by 1");
});
