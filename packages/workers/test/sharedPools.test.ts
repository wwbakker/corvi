import { afterEach, expect, test } from "bun:test";
import { readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";

import {
  forgetHolder,
  heldIn,
  poolsAskedFrom,
  sharePools,
  type HeldByPool,
} from "../src/node/remote/sharedPools.ts";

/** One machine's pools with several Corvis at them, over the real file. */
const dirs: string[] = [];
const aMachine = async (): Promise<string> => {
  const dir = await testTempDir("shared-pools");
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const AT = { now: 1_000_000_000, startedAt: 0 };
const held = (active: number, total = active): HeldByPool => ({ mbp: { active, total } });

test("each hears what the others hold, and what the pools are once one has said", async () => {
  const dir = await aMachine();
  expect(await sharePools("own", { held: held(1, 2) }, { dir, ...AT })).toEqual({ others: {}, taken: false });
  expect(
    await sharePools("desk", { held: held(1), pools: [{ name: "mbp", active: 3 }] }, { dir, ...AT }),
  ).toMatchObject({ others: held(1, 2) });
  expect(await sharePools("own", { held: {} }, { dir, ...AT })).toEqual({
    pools: [{ name: "mbp", active: 3 }],
    others: held(1),
    taken: false,
  });
  // What one says is all it holds: nothing has to be given back.
  expect((await sharePools("desk", { held: {} }, { dir, ...AT })).others).toEqual({});
});

test("the last place is taken by one of all that ask at once", async () => {
  const dir = await aMachine();
  await sharePools("own", { held: {}, pools: [{ name: "mbp", active: 3 }] }, { dir, ...AT });
  const answers = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      sharePools(`corvi-${index}`, { held: {}, take: "mbp" }, { dir, ...AT }),
    ),
  );
  expect(answers.filter(({ taken }) => taken).length).toBe(3);
});

test("so it is when all of them find a lock that was left behind", async () => {
  for (let round = 0; round < 10; round += 1) {
    const dir = await aMachine();
    await sharePools("own", { held: {}, pools: [{ name: "mbp", active: 3 }] }, { dir, ...AT });
    await writeFile(join(dir, "pools.lock"), "");
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(join(dir, "pools.lock"), longAgo, longAgo);
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        sharePools(`corvi-${index}`, { held: {}, take: "mbp" }, { dir, ...AT }),
      ),
    );
    expect(answers.filter(({ taken }) => taken).length).toBe(3);
  }
});

test("both limits count, and a Corvi's own places with them", async () => {
  const dir = await aMachine();
  const pools = [{ name: "mbp", active: 5, total: 2 }];
  await sharePools("own", { held: held(0, 1), pools }, { dir, ...AT });
  expect((await sharePools("desk", { held: held(0, 1), take: "mbp" }, { dir, ...AT })).taken).toBe(false);
  expect((await sharePools("desk", { held: {}, take: "mbp" }, { dir, ...AT })).taken).toBe(true);
});

test("what is held in a pool that is gone counts in the first", () => {
  const pools = [{ name: "agents" }, { name: "heavy" }];
  const all = {
    agents: { active: 1, total: 1 },
    heavy: { active: 0, total: 2 },
    old: { active: 1, total: 3 },
  };
  expect(heldIn(pools, "agents", all)).toEqual({ active: 2, total: 4 });
  expect(heldIn(pools, "heavy", all)).toEqual({ active: 0, total: 2 });
});

test("a Corvi that is gone holds nothing: it left, the machine started again, or a day went by", async () => {
  const dir = await aMachine();
  await sharePools("desk", { held: held(1) }, { dir, ...AT });
  const others = async (options: { now: number; startedAt: number }): Promise<HeldByPool> =>
    (await sharePools("own", { held: {} }, { dir, ...options })).others;
  expect(await others({ now: AT.now + 60_000, startedAt: 0 })).toEqual(held(1));
  await sharePools("desk", { held: held(1) }, { dir, ...AT });
  expect(await others({ now: AT.now + 60_000, startedAt: AT.now + 1 })).toEqual({});
  await sharePools("desk", { held: held(1) }, { dir, ...AT });
  expect(await others({ now: AT.now + 25 * 60 * 60 * 1000, startedAt: 0 })).toEqual({});
  await sharePools("desk", { held: held(1) }, { dir, ...AT });
  await forgetHolder("desk", dir);
  expect(await others(AT)).toEqual({});
});

test("a lock left behind is taken over, and a file that does not read starts again", async () => {
  const dir = await aMachine();
  await sharePools("own", { held: held(1) }, { dir, ...AT });
  await writeFile(join(dir, "pools.lock"), "");
  const longAgo = new Date(Date.now() - 60_000);
  await utimes(join(dir, "pools.lock"), longAgo, longAgo);
  expect((await sharePools("desk", { held: {} }, { dir, ...AT })).others).toEqual(held(1));
  await writeFile(join(dir, "pools.json"), "{ not json");
  expect((await sharePools("desk", { held: {} }, { dir, ...AT })).others).toEqual({});
  expect(JSON.parse(await readFile(join(dir, "pools.json"), "utf8"))).toMatchObject({
    holders: { desk: {} },
  });
});

test("what comes over the wire is read, and nothing else of it", () => {
  expect(
    poolsAskedFrom({
      held: { mbp: { active: 1, total: 2, more: 3 }, bad: { active: -1, total: "x" } },
      take: "mbp",
      pools: [{ name: "mbp", active: 2, total: 0 }, { active: 3 }],
    }),
  ).toEqual({ held: held(1, 2), take: "mbp", pools: [{ name: "mbp", active: 2 }] });
  expect(poolsAskedFrom("nonsense")).toEqual({ held: {} });
});
