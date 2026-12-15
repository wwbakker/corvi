/**
 * Listing the change records: one that does not read is left out, and said once, not on every
 * listing.
 */
import { testTempDir } from "@corvi/test-support/temp";
import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import { listChangeRecords } from "../src/node/index.ts";

const root = await testTempDir("list-records");
const roots = [{ root: join(root, "changes"), archiveRoot: join(root, "archive") }];

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const record = async (id: string, state: string): Promise<void> => {
  await mkdir(join(root, "changes", id), { recursive: true });
  await writeFile(
    join(root, "changes", id, "change.json"),
    JSON.stringify({
      id,
      branch: id,
      checkouts: [],
      state,
      createdAt: "2026-01-01T00:00:00.000Z",
      formatVersion: 2,
    }),
  );
};

test("a record that does not read is left out of the list, and said once", async () => {
  await record("GOOD-1", "Implementation");
  await record("BAD-1", "Done");
  const errors = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const first = await Effect.runPromise(listChangeRecords(roots));
    expect(first.map((change) => change.id)).toEqual(["GOOD-1"]);
    const said = errors.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("change BAD-1: left out of the list");
    await Effect.runPromise(listChangeRecords(roots));
    expect(errors.mock.calls).toHaveLength(1);
  } finally {
    errors.mockRestore();
  }
});
