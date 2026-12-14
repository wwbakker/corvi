import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { listingStore, type ListingStore } from "../src/listingStore.ts";
import { memoryProvider } from "../src/memoryProvider.ts";
import { FileOperationError, type FileProvider } from "../src/provider.ts";
import { gate, gated, type Gate } from "./gatedProvider.ts";

/** A workspace of two folders, its provider through a gate, and a store over it. */
type Setup = {
  readonly gate: Gate;
  readonly store: ListingStore;
  /** The names a folder is listed with, or nothing when it is not listed. */
  readonly names: (dir: string) => readonly string[] | undefined;
  /** Put a file in the workspace, as another program would. */
  readonly add: (path: string) => void;
};

const setup = (wrap: (provider: FileProvider) => FileProvider = (provider) => provider): Setup => {
  const files = memoryProvider({
    files: { "src/app.ts": "", "src/lib/deep.ts": "", "docs/guide.md": "", "top.md": "" },
  });
  const through: Gate = gate();
  const store = listingStore(wrap(gated(files, through)));
  const names = (dir: string): readonly string[] | undefined =>
    store
      .snapshot()
      .listings.get(dir)
      ?.map((entry) => entry.name);
  const add = (path: string): void => Effect.runSync(files.create(path, "file"));
  return { gate: through, store, names, add };
};

/** Let a released read's fiber run on. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe("the listing store", () => {
  test("reads the folders the tree wants, and tells its subscribers", () => {
    const { store, names } = setup();
    let told = 0;
    store.subscribe(() => (told += 1));
    store.want(["", "src"]);
    expect(names("")).toEqual(["docs", "src", "top.md"]);
    expect(names("src")).toEqual(["lib", "app.ts"]);
    expect(told).toBeGreaterThan(0);
    // The snapshot is the same object until something changes.
    expect(store.snapshot()).toBe(store.snapshot());
  });

  test("a folder folded during its first read stops reading and is dropped", async () => {
    const { store, gate, names } = setup();
    gate.hold("list", "src");
    store.want(["", "src"]);
    expect(gate.pending()).toEqual(["list src"]);
    store.want([""]);
    expect(gate.pending()).toEqual([]);
    gate.release("list", "src");
    await settle();
    expect(names("src")).toBeUndefined();
  });

  test("a folded folder keeps its listing, and its refresh runs to its end", async () => {
    const { store, gate, names, add } = setup();
    store.want(["", "src"]);
    store.want([""]);
    expect(names("src")).toEqual(["lib", "app.ts"]);
    gate.hold("list", "src");
    store.reload();
    store.want(["", "docs"]); // another folder opens while the refresh is on its way
    add("src/new.ts");
    gate.release("list", "src");
    await settle();
    expect(names("src")).toEqual(["lib", "app.ts", "new.ts"]);
  });

  test("a reload refreshes every listed folder, folded ones included", () => {
    const { store, names, add } = setup();
    store.want(["", "src"]);
    store.want([""]);
    add("src/new.ts");
    expect(names("src")).toEqual(["lib", "app.ts"]);
    store.reload();
    expect(names("src")).toEqual(["lib", "app.ts", "new.ts"]);
  });

  test("a folder opened again is read anew, showing its old listing meanwhile", async () => {
    const { store, gate, names, add } = setup();
    store.want(["", "src"]);
    store.want([""]);
    add("src/new.ts");
    gate.hold("list", "src");
    store.want(["", "src"]);
    expect(names("src")).toEqual(["lib", "app.ts"]);
    gate.release("list", "src");
    await settle();
    expect(names("src")).toEqual(["lib", "app.ts", "new.ts"]);
  });

  test("a wanted folder that cannot be read is empty and reported, until it reads or folds", () => {
    let failing = true;
    const { store, names } = setup((provider) => ({
      ...provider,
      list: (dir) =>
        dir === "src" && failing
          ? Effect.fail(new FileOperationError({ message: "src could not be read." }))
          : provider.list(dir),
    }));
    store.want(["", "src"]);
    expect(names("src")).toEqual([]);
    expect(store.snapshot().failure?.dir).toBe("src");
    failing = false;
    store.reload();
    expect(names("src")).toEqual(["lib", "app.ts"]);
    expect(store.snapshot().failure).toBeNull();
    failing = true;
    store.reload();
    expect(store.snapshot().failure?.dir).toBe("src");
    store.want([""]);
    expect(store.snapshot().failure).toBeNull();
  });

  test("a folded folder whose refresh fails is dropped, not reported", () => {
    let failing = false;
    const { store, names } = setup((provider) => ({
      ...provider,
      list: (dir) =>
        dir === "src" && failing
          ? Effect.fail(new FileOperationError({ message: "src could not be read." }))
          : provider.list(dir),
    }));
    store.want(["", "src"]);
    store.want([""]);
    failing = true;
    store.reload();
    expect(names("src")).toBeUndefined();
    expect(store.snapshot().failure).toBeNull();
  });

  test("a late answer from a stopped read changes nothing", async () => {
    // A provider that finishes what it started despite the interruption.
    const { store, gate, names } = setup((provider) => ({
      ...provider,
      list: (dir) => Effect.uninterruptible(provider.list(dir)),
    }));
    gate.hold("list", "src");
    store.want(["", "src"]);
    store.want([""]);
    gate.release("list", "src");
    await settle();
    expect(names("src")).toBeUndefined();
  });

  test("forget drops a folder and everything below it, its reads included", () => {
    const { store, gate, names } = setup();
    store.want(["", "src", "src/lib"]);
    gate.hold("list", "src/lib");
    store.reload();
    expect(gate.pending()).toEqual(["list src/lib"]);
    store.forget("src");
    expect(gate.pending()).toEqual([]);
    expect(names("src")).toBeUndefined();
    expect(names("src/lib")).toBeUndefined();
    expect(names("")).toEqual(["docs", "src", "top.md"]);
  });

  test("stop interrupts every read, and the next want reads again", () => {
    const { store, gate, names } = setup();
    gate.hold("list", "*");
    store.want(["", "src"]);
    expect(gate.pending().length).toBe(2);
    store.stop();
    expect(gate.pending()).toEqual([]);
    gate.release("list", "*");
    store.want(["", "src"]);
    expect(names("src")).toEqual(["lib", "app.ts"]);
  });

  test("a reload reads a folder in its first read again, and the older read's answer is dropped", async () => {
    // The first read of src lists it before a file is added, and answers only once let through.
    const late: Gate = gate();
    let calls = 0;
    const { store, names, add } = setup((provider) => ({
      ...provider,
      list: (dir) =>
        dir === "src" && calls++ === 0
          ? Effect.uninterruptible(
              Effect.flatMap(provider.list(dir), (entries) => Effect.as(late.pass("list", dir), entries)),
            )
          : provider.list(dir),
    }));
    late.hold("list", "src");
    store.want(["", "src"]);
    add("src/new.ts");
    store.reload();
    expect(names("src")).toContain("new.ts");
    late.release("list", "src");
    await settle();
    expect(names("src")).toContain("new.ts");
  });

  test("forget drops what is wanted below it: a reload reads none of it", () => {
    const asked: string[] = [];
    const { store } = setup((provider) => ({
      ...provider,
      list: (dir) =>
        Effect.andThen(
          Effect.sync(() => asked.push(dir)),
          provider.list(dir),
        ),
    }));
    store.want(["", "src", "src/lib"]);
    store.forget("src");
    asked.length = 0;
    store.reload();
    expect(asked).toEqual([""]);
  });

  test("a read that dies is reported as a failure, not left loading", () => {
    const { store, names } = setup((provider) => ({
      ...provider,
      list: (dir) => (dir === "src" ? Effect.die(new Error("boom")) : provider.list(dir)),
    }));
    store.want(["", "src"]);
    expect(names("src")).toEqual([]);
    expect(store.snapshot().failure?.dir).toBe("src");
  });
});
