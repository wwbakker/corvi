import { describe, expect, test } from "bun:test";
import { escapeIsTree, initialState, reduce, type Action, type ViewState } from "../src/browserState.ts";
import type { FileEntry } from "../src/provider.ts";

const after = (state: ViewState, ...actions: readonly Action[]): ViewState => actions.reduce(reduce, state);
const open = (state: ViewState): readonly string[] => [...state.expanded].sort();
const file = (path: string): FileEntry => ({ name: path.split("/").at(-1) ?? path, path, kind: "file" });

describe("the view's state", () => {
  test("starts on the host's file with its folders open", () => {
    const state = initialState("src/lib/deep.ts");
    expect(state.cursor).toBe("src/lib/deep.ts");
    expect(open(state)).toEqual(["src", "src/lib"]);
  });

  test("opening a folder opens the folders above it, below the top", () => {
    const state = after(initialState(null), { type: "wentUp", dir: "a" }, { type: "opened", dir: "a/b/c" });
    expect(open(state)).toEqual(["a/b", "a/b/c"]);
  });

  test("a path revealed outside the top takes the top back to the root", () => {
    const state = after(
      initialState(null),
      { type: "wentUp", dir: "docs" },
      { type: "revealed", path: "src/app.ts" },
    );
    expect(state.top).toBe("");
    expect(state.cursor).toBe("src/app.ts");
    expect(open(state)).toEqual(["src"]);
  });

  test("a path revealed inside the top keeps the top", () => {
    const state = after(
      initialState(null),
      { type: "wentUp", dir: "src" },
      { type: "revealed", path: "src/lib/x.ts" },
    );
    expect(state.top).toBe("src");
    expect(open(state)).toEqual(["src/lib"]);
  });

  test("a move takes the open folders below it along, and the cursor to its new place", () => {
    const state = after(
      initialState("src/lib/deep.ts"),
      { type: "opened", dir: "docs" },
      { type: "moved", from: "src", to: "code" },
    );
    expect(open(state)).toEqual(["code", "code/lib", "docs"]);
    expect(state.cursor).toBe("code");
  });

  test("a delete closes the folders inside it and moves the cursor on", () => {
    const state = after(initialState("src/lib/deep.ts"), {
      type: "deleted",
      path: "src/lib",
      next: "src/app.ts",
    });
    expect(open(state)).toEqual(["src"]);
    expect(state.cursor).toBe("src/app.ts");
  });

  test("a dialog whose operation runs stays until the operation ends", () => {
    const opened = after(initialState(null), {
      type: "dialogOpened",
      dialog: { kind: "delete", entry: file("top.md") },
    });
    const running = after(opened, { type: "operationStarted" }, { type: "dialogClosed" });
    expect(running.dialog).not.toBeNull();
    expect(running.busy).toBe(true);
    const ended = after(running, { type: "operationEnded" }, { type: "dialogClosed" });
    expect(ended.dialog).toBeNull();
  });

  test("Escape clears the filter first, then the notice", () => {
    const state = after(
      initialState(null),
      { type: "filterChanged", filter: "app" },
      { type: "noticed", message: "No." },
    );
    const once = reduce(state, { type: "escaped" });
    expect(once.filter).toBe("");
    expect(once.notice).toBe("No.");
    expect(reduce(once, { type: "escaped" }).notice).toBeNull();
  });

  test("Escape is the tree's only with something to clear", () => {
    const state = initialState(null);
    expect(escapeIsTree(state, false)).toBe(false);
    expect(escapeIsTree(state, true)).toBe(true);
    expect(escapeIsTree(reduce(state, { type: "filterChanged", filter: "a" }), false)).toBe(true);
    expect(escapeIsTree(reduce(state, { type: "noticed", message: "No." }), false)).toBe(true);
  });

  test("an address answer to an older try, or after leaving the field, is dropped", () => {
    const tried = after(
      initialState(null),
      { type: "addressOpened" },
      { type: "addressTried", attempt: 1 },
      { type: "addressTried", attempt: 2 },
    );
    const stale = reduce(tried, {
      type: "addressAnswered",
      attempt: 1,
      answer: { kind: "directory", path: "docs" },
    });
    expect(stale.top).toBe("");
    expect(stale.address.editing).toBe(true);

    const left = reduce(tried, { type: "addressLeft" });
    const late = reduce(left, { type: "addressAnswered", attempt: 2, answer: { error: "No." } });
    expect(late.address.error).toBeNull();

    const answered = reduce(tried, {
      type: "addressAnswered",
      attempt: 2,
      answer: { kind: "file", path: "src/app.ts" },
    });
    expect(answered.top).toBe("src");
    expect(answered.cursor).toBe("src/app.ts");
    expect(answered.address.editing).toBe(false);
  });

  test("a menu button closes the menu it opened", () => {
    const button = {} as HTMLElement;
    const menu = { kind: "roots", at: { x: 0, y: 0 }, trigger: button } as const;
    const opened = reduce(initialState(null), { type: "menuToggled", menu });
    expect(opened.menu).not.toBeNull();
    expect(reduce(opened, { type: "menuToggled", menu }).menu).toBeNull();
  });
});
