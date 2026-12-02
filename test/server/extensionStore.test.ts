import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { ExtensionStore } from "../../apps/server/src/integrations/api/capabilities.ts";
import { extensionStoreLayer } from "../../apps/server/src/integrations/services.ts";
import { changeDir, createChange, readChange } from "../../apps/server/src/change/server/index.ts";
import { runtimeConfig } from "../../apps/server/src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { archiveViaStore, checkoutsOf, runEffect, useOwnChangeRoot } from "../helpers.ts";
/**
 * The single-writer `ExtensionStore`: the namespaced files and the bag entry an extension
 * keeps inside a change, resolved through the change's current location.
 */
let tmp: string;
const savedWorkspaces = runtimeConfig().workspaces;
beforeAll(async () => {
  tmp = await useOwnChangeRoot("extension-store");
  runtimeConfig().workspaces = [{ id: "test", name: "test" }];
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
  runtimeConfig().workspaces = savedWorkspaces;
});
/** Run a store effect with the extension's name bound, exactly as the host binds it. */
const runStore = <A, E>(name: string, effect: Effect.Effect<A, E, ExtensionStore>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, extensionStoreLayer(name)));
test("ExtensionStore.update replaces the extension's bag entry and leaves the rest of change.json intact", async () => {
  const change = await runEffect(
    createChange({
      id: "PROJ-5",
      checkouts: checkoutsOf(["/r"]),
      extensions: { keep: { a: 1 }, mine: { old: true } },
    }),
  );
  const updated = await runStore(
    "mine",
    Effect.gen(function* () {
      const store = yield* ExtensionStore;
      return yield* store.update(change, { fresh: true });
    }),
  );
  expect(updated.extensions).toEqual({ keep: { a: 1 }, mine: { fresh: true } });
  const onDisk = (await runEffect(readChange("PROJ-5")))!;
  expect(onDisk.extensions).toEqual({ keep: { a: 1 }, mine: { fresh: true } });
  // Everything the store does not own is exactly as it was.
  expect(onDisk.branch).toBe(change.branch);
  expect(onDisk.createdAt).toBe(change.createdAt);
  expect((onDisk.checkouts ?? []).map((spec) => spec.path)).toEqual(["/r"]);
});
test("two updates through separate ExtensionStore layers both survive", async () => {
  const change = await runEffect(
    createChange({
      id: "PROJ-5b",
      checkouts: checkoutsOf(["/r"]),
      extensions: { keep: { a: 1 } },
    }),
  );
  // Both stores are handed the same snapshot, as two concurrent contributions would each hold
  // the change they were given. The store merges onto the current file, not onto that snapshot,
  // so the second write cannot erase the first contribution's entry.
  await runStore(
    "first",
    Effect.gen(function* () {
      const store = yield* ExtensionStore;
      yield* store.update(change, { one: true });
    }),
  );
  await runStore(
    "second",
    Effect.gen(function* () {
      const store = yield* ExtensionStore;
      yield* store.update(change, { two: true });
    }),
  );
  const onDisk = (await runEffect(readChange("PROJ-5b")))!;
  expect(onDisk.extensions).toEqual({
    keep: { a: 1 },
    first: { one: true },
    second: { two: true },
  });
});
test("an update to a record that cannot be read is refused, not merged onto the caller's snapshot", async () => {
  const change = await runEffect(
    createChange({ id: "PROJ-5c", checkouts: checkoutsOf(["/r"]), extensions: { keep: { a: 1 } } }),
  );
  const path = join(changeDir(change), "change.json");
  const corrupt = "{ not json";
  await Bun.write(path, corrupt);
  await expect(
    runStore(
      "mine",
      Effect.gen(function* () {
        const store = yield* ExtensionStore;
        return yield* store.update(change, { nope: true });
      }),
    ),
  ).rejects.toThrow();
  // The file it could not read is left exactly as it was.
  expect(await Bun.file(path).text()).toBe(corrupt);
});
test("store files land under extensions/<name>/ and are still readable after the change is archived", async () => {
  const change = await runEffect(createChange({ id: "PROJ-6", checkouts: checkoutsOf(["/r"]) }));
  await runStore(
    "mine",
    Effect.gen(function* () {
      const store = yield* ExtensionStore;
      yield* store.write(change, "notes/one.md", "hello");
    }),
  );
  // On disk under the change's own directory, not the change root.
  expect(
    await Bun.file(join(changeDir({ id: "PROJ-6" }), "extensions", "mine", "notes", "one.md")).text(),
  ).toBe("hello");
  expect(
    await runStore(
      "mine",
      Effect.gen(function* () {
        const store = yield* ExtensionStore;
        return yield* store.list(change);
      }),
    ),
  ).toEqual(["notes/one.md"]);
  await runEffect(archiveViaStore("PROJ-6"));
  // The change's current location moved, and the store resolves through it, so the same read
  // still finds the file in the archive rather than failing on the old path.
  expect(
    await runStore(
      "mine",
      Effect.gen(function* () {
        const store = yield* ExtensionStore;
        return yield* store.read(change, "notes/one.md");
      }),
    ),
  ).toBe("hello");
});
test("ExtensionStore rejects a path that escapes the extension's directory", async () => {
  const change: Change = await runEffect(createChange({ id: "PROJ-7", checkouts: checkoutsOf(["/r"]) }));
  await expect(
    runStore(
      "mine",
      Effect.gen(function* () {
        const store = yield* ExtensionStore;
        yield* store.write(change, "../change.json", "hacked");
      }),
    ),
  ).rejects.toThrow(/escapes its directory/);
  await expect(
    runStore(
      "mine",
      Effect.gen(function* () {
        const store = yield* ExtensionStore;
        return yield* store.read(change, "../../change.json");
      }),
    ),
  ).rejects.toThrow(/escapes its directory/);
});
