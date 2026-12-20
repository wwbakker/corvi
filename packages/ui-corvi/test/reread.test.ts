import { expect, test } from "bun:test";

import { makeRereader, rereadMs } from "../src/app-root/sources/reread.ts";

/**
 * A read repeated after a failure: with an injected wait of a few milliseconds, every rule is
 * asserted by what was read and what was applied.
 */

const until = async (ready: () => boolean, ms = 1000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await Bun.sleep(1); // the poll's step
  }
};

/** A read whose answers the test hands out: each call waits until the test answers or fails it. */
const scriptedRead = (): {
  readonly read: () => Promise<string>;
  readonly calls: () => number;
  readonly answer: (call: number, value: string) => void;
  readonly fail: (call: number) => void;
} => {
  const pending: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  return {
    read: () => new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
    calls: () => pending.length,
    answer: (call, value) => pending[call]!.resolve(value),
    fail: (call) => pending[call]!.reject(new Error("the server did not answer")),
  };
};

test("the wait doubles from half a second and stops at thirty", () => {
  expect([0, 1, 2, 5, 6, 20].map(rereadMs)).toEqual([500, 1000, 2000, 16_000, 30_000, 30_000]);
});

test("a failed read is read again until it answers, waiting by the failure count", async () => {
  const reads = scriptedRead();
  const waits: number[] = [];
  const answers: string[] = [];
  let settled = 0;
  const rereader = makeRereader({
    read: reads.read,
    onAnswer: (answer) => answers.push(answer),
    onSettled: () => (settled += 1),
    delayMs: (failures) => {
      waits.push(failures);
      return 1;
    },
  });
  rereader.start();
  reads.fail(0);
  await until(() => reads.calls() === 2);
  // The first failure settles what is known: the page goes on with what it has.
  expect(settled).toBe(1);
  reads.fail(1);
  await until(() => reads.calls() === 3);
  reads.answer(2, "listed");
  await until(() => answers.length === 1);
  expect(answers).toEqual(["listed"]);
  expect(waits).toEqual([0, 1]);
  expect(settled).toBe(1);
  // An answer ends the rereads: none comes past the wait of 1 ms.
  await Bun.sleep(10);
  expect(reads.calls()).toBe(3);
  rereader.dispose();
});

test("the first answer settles it when no read failed", async () => {
  const reads = scriptedRead();
  let settled = 0;
  const rereader = makeRereader({ read: reads.read, onAnswer: () => {}, onSettled: () => (settled += 1) });
  rereader.start();
  expect(settled).toBe(0);
  reads.answer(0, "listed");
  await until(() => settled === 1);
  rereader.dispose();
});

test("a start while a reread waits leaves one loop, from no failures", async () => {
  const reads = scriptedRead();
  const waits: number[] = [];
  const rereader = makeRereader({
    read: reads.read,
    onAnswer: () => {},
    delayMs: (failures) => {
      waits.push(failures);
      return 20;
    },
  });
  rereader.start();
  reads.fail(0);
  await until(() => waits.length === 1);
  // A settings save asks again before the scheduled reread: it reads now, and the waiting one
  // does not also run.
  rereader.start();
  expect(reads.calls()).toBe(2);
  await Bun.sleep(40); // twice the wait it was scheduled with
  expect(reads.calls()).toBe(2);
  reads.fail(1);
  await until(() => reads.calls() === 3);
  expect(waits).toEqual([0, 0]);
  rereader.dispose();
});

test("a superseded read's answer and failure are dropped", async () => {
  const reads = scriptedRead();
  const answers: string[] = [];
  const rereader = makeRereader({
    read: reads.read,
    onAnswer: (answer) => answers.push(answer),
    delayMs: () => 1,
  });
  rereader.start();
  rereader.start();
  // The older read answers late, after the newer one: it would roll the list back.
  reads.answer(1, "new");
  await until(() => answers.length === 1);
  reads.answer(0, "old");
  await Bun.sleep(0); // a turn of the event loop: the dropped answer has been through its promise
  expect(answers).toEqual(["new"]);

  // A superseded read's failure schedules nothing.
  rereader.start();
  rereader.start();
  reads.fail(2);
  await Bun.sleep(10); // past the wait of 1 ms
  expect(reads.calls()).toBe(4);
  rereader.dispose();
});

test("a read that throws is read again", async () => {
  let calls = 0;
  const answers: string[] = [];
  const rereader = makeRereader({
    read: () => {
      calls += 1;
      if (calls === 1) throw new Error("no transport");
      return Promise.resolve("listed");
    },
    onAnswer: (answer) => answers.push(answer),
    delayMs: () => 1,
  });
  rereader.start();
  await until(() => answers.length === 1);
  expect(calls).toBe(2);
  rereader.dispose();
});

test("nothing is read or applied after dispose", async () => {
  const reads = scriptedRead();
  const answers: string[] = [];
  let settled = 0;
  const rereader = makeRereader({
    read: reads.read,
    onAnswer: (answer) => answers.push(answer),
    onSettled: () => (settled += 1),
    delayMs: () => 5,
  });
  rereader.start();
  reads.fail(0);
  await until(() => settled === 1);
  // Disposed while the reread waits: it never runs.
  rereader.dispose();
  await Bun.sleep(20); // past the wait of 5 ms
  expect(reads.calls()).toBe(1);

  // Disposed with a read in flight: its answer is not applied, and start does nothing.
  const inFlight = scriptedRead();
  const second = makeRereader({ read: inFlight.read, onAnswer: (answer) => answers.push(answer) });
  second.start();
  second.dispose();
  inFlight.answer(0, "late");
  second.start();
  await Bun.sleep(0); // a turn of the event loop: the late answer has been through its promise
  expect(answers).toEqual([]);
  expect(inFlight.calls()).toBe(1);
});
