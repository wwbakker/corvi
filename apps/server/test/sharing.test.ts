import { expect, test } from "bun:test";

import { newerPools } from "../src/pools/server/sharing.ts";

/** Whose word on a machine's pools stands, when this server's copy and the machine's differ. */
const one = [{ name: "mbp", active: 1 }];
const two = [{ name: "mbp", active: 2 }];
const three = [{ name: "mbp", active: 3 }];

test("a change on one side stands, and the machine's own Corvi has the last word", () => {
  expect(newerPools(one, one, undefined, false)).toBe("same");
  expect(newerPools(undefined, undefined, undefined, false)).toBe("same");
  // Nobody has said yet, or this server has not.
  expect(newerPools(one, undefined, undefined, false)).toBe("mine");
  expect(newerPools(undefined, one, undefined, false)).toBe("theirs");
  // They never agreed: it is the machine's.
  expect(newerPools(one, two, undefined, false)).toBe("theirs");
  // Changed here, there, and in both places since.
  expect(newerPools(two, one, one, false)).toBe("mine");
  expect(newerPools(one, two, one, false)).toBe("theirs");
  expect(newerPools(two, three, one, false)).toBe("theirs");
  // On the machine itself it is the other way round, so both come to the same.
  expect(newerPools(two, three, one, true)).toBe("mine");
  expect(newerPools(one, two, undefined, true)).toBe("mine");
  expect(newerPools(one, two, one, true)).toBe("theirs");
  expect(newerPools(undefined, one, undefined, true)).toBe("theirs");
});
