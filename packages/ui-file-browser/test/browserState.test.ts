import { describe, expect, test } from "bun:test";
import {
  escapeClearsClip,
  escapeIsTree,
  initialState,
  rangeOf,
  reduce,
  targets,
  type Action,
  type ViewState,
} from "../src/browserState.ts";
import type { FileEntry } from "../src/provider.ts";

const after = (state: ViewState, ...actions: readonly Action[]): ViewState => actions.reduce(reduce, state);
const open = (state: ViewState): readonly string[] => [...state.expanded].sort();
const file = (path: string): FileEntry => ({ name: path.split("/").at(-1) ?? path, path, kind: "file" });
const folder = (path: string): FileEntry => ({ ...file(path), kind: "directory" });
const chosen = (state: ViewState): readonly string[] => [...state.selection].sort();

describe("the view's state", () => {
  test("starts on the host's file with its folders open", () => {
    const state = initialState("src/lib/deep.ts");
    expect(state.cursor).toBe("src/lib/deep.ts");
    expect(open(state)).toEqual(["src", "src/lib"]);
  });

  test("starts from the folder the host names, and can go up past it", () => {
    const state = initialState(null, "home/me/repos");
    expect(state.top).toBe("home/me/repos");
    expect(state.cursor).toBeNull();
    expect(after(state, { type: "wentUp", dir: "home/me" }).top).toBe("home/me");
    expect(initialState(null).top).toBe("");
  });

  test("starts with the folders the host remembered open, and the shown file's", () => {
    const state = initialState("src/lib/deep.ts", "", new Set(["docs"]));
    expect(open(state)).toEqual(["docs", "src", "src/lib"]);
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
      { type: "moved", moves: [{ from: "src", to: "code" }] },
    );
    expect(open(state)).toEqual(["code", "code/lib", "docs"]);
    expect(state.cursor).toBe("code");
  });

  test("a delete closes the folders inside it and moves the cursor on", () => {
    const state = after(initialState("src/lib/deep.ts"), {
      type: "deleted",
      paths: ["src/lib"],
      next: "src/app.ts",
    });
    expect(open(state)).toEqual(["src"]);
    expect(state.cursor).toBe("src/app.ts");
  });

  test("a dialog whose operation runs stays until the operation ends", () => {
    const opened = after(initialState(null), {
      type: "dialogOpened",
      dialog: { kind: "delete", entries: [file("top.md")] },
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

  describe("the selection", () => {
    const drawn = [folder("docs"), file("docs/a.md"), folder("src"), file("src/b.ts"), file("top.md")];
    const paths = drawn.map((entry) => entry.path);

    test("a plain move or click selects the cursor's row alone, and is the anchor", () => {
      const state = after(initialState("top.md"), { type: "clicked", path: "docs", how: "plain" });
      expect(chosen(state)).toEqual(["docs"]);
      expect(state.anchor).toBe("docs");
    });

    test("a toggle adds a row and takes it away, but never the last one", () => {
      const added = after(initialState("top.md"), { type: "clicked", path: "docs", how: "toggle" });
      expect(chosen(added)).toEqual(["docs", "top.md"]);
      const removed = reduce(added, { type: "clicked", path: "top.md", how: "toggle" });
      expect(chosen(removed)).toEqual(["docs"]);
      expect(chosen(reduce(removed, { type: "clicked", path: "docs", how: "toggle" }))).toEqual(["docs"]);
    });

    test("a toggle that takes the cursor's row away leaves the cursor on a selected row", () => {
      const state = after(
        initialState("docs"),
        { type: "clicked", path: "top.md", how: "toggle" },
        { type: "clicked", path: "src", how: "toggle" },
        { type: "clicked", path: "src", how: "toggle" },
      );
      expect(chosen(state)).toEqual(["docs", "top.md"]);
      expect(state.selection.has(state.cursor ?? "")).toBe(true);
      expect(targets(state, drawn).map((entry) => entry.path)).toEqual(["docs", "top.md"]);
    });

    test("Ctrl+A makes the cursor the anchor, and a range from a hidden anchor starts anew", () => {
      const all = after(initialState("top.md"), { type: "selectedAll", paths });
      expect(all.anchor).toBe("top.md");
      const hidden = after(initialState("gone.md"), {
        type: "clicked",
        path: "src",
        how: "range",
        range: rangeOf(paths, "gone.md", "src"),
      });
      expect(hidden.anchor).toBe("src");
    });

    test("Shift extends from the anchor, which stays where it was", () => {
      const start = initialState("docs/a.md");
      const extended = reduce(start, {
        type: "cursorMoved",
        move: { cursor: "src/b.ts" },
        range: rangeOf(paths, start.anchor, "src/b.ts"),
      });
      expect(chosen(extended)).toEqual(["docs/a.md", "src", "src/b.ts"]);
      expect(extended.anchor).toBe("docs/a.md");
      expect(extended.cursor).toBe("src/b.ts");
    });

    test("a range runs either way, and is the row alone without its anchor drawn", () => {
      expect(rangeOf(paths, "top.md", "src")).toEqual(["src", "src/b.ts", "top.md"]);
      expect(rangeOf(paths, "gone.md", "src")).toEqual(["src"]);
    });

    test("Escape clears the filter, then the selection, then the notice", () => {
      const state = after(
        initialState("top.md"),
        { type: "selectedAll", paths },
        { type: "filterChanged", filter: "a" },
        { type: "noticed", message: "No." },
      );
      const once = reduce(state, { type: "escaped" });
      expect(once.filter).toBe("");
      expect(once.selection.size).toBe(paths.length);
      // The selection clears before the clip: Escape is the tree's while several rows are selected.
      expect(escapeClearsClip(once)).toBe(false);
      const twice = reduce(once, { type: "escaped" });
      expect(chosen(twice)).toEqual(["top.md"]);
      expect(escapeClearsClip(twice)).toBe(true);
      expect(twice.notice).toBe("No.");
      expect(escapeIsTree(twice, false)).toBe(true);
      expect(reduce(twice, { type: "escaped" }).notice).toBeNull();
    });

    test("targets: the selected drawn rows, without what a selected folder takes along", () => {
      const state = after(initialState("docs"), { type: "selectedAll", paths });
      expect(targets(state, drawn).map((entry) => entry.path)).toEqual(["docs", "src", "top.md"]);
    });

    test("targets: a hidden row is no target, and a cursor outside the selection is the target alone", () => {
      const state = after(initialState("docs/a.md"), { type: "clicked", path: "top.md", how: "toggle" });
      expect(targets(state, drawn).map((entry) => entry.path)).toEqual(["docs/a.md", "top.md"]);
      const hidden = drawn.filter((entry) => entry.path !== "docs/a.md");
      expect(targets(state, hidden).map((entry) => entry.path)).toEqual(["top.md"]);
      const elsewhere = { ...state, cursor: "src" };
      expect(targets(elsewhere, drawn).map((entry) => entry.path)).toEqual(["src"]);
    });

    test("a right-click on a selected row keeps the selection; on another, it selects the row", () => {
      const state = after(initialState("docs"), { type: "clicked", path: "top.md", how: "toggle" });
      expect(chosen(reduce(state, { type: "cursorFocused", path: "docs" }))).toEqual(["docs", "top.md"]);
      expect(chosen(reduce(state, { type: "cursorFocused", path: "src" }))).toEqual(["src"]);
    });

    test("moved entries stay selected where they went; deleted ones leave the cursor on the next", () => {
      const moved = reduce(initialState("top.md"), {
        type: "moved",
        moves: [
          { from: "top.md", to: "docs/top.md" },
          { from: "src/b.ts", to: "docs/b.ts" },
        ],
      });
      expect(chosen(moved)).toEqual(["docs/b.ts", "docs/top.md"]);
      expect(moved.cursor).toBe("docs/top.md");
      const deleted = reduce(moved, { type: "deleted", paths: ["docs/b.ts", "docs/top.md"], next: "src" });
      expect(chosen(deleted)).toEqual(["src"]);
    });
  });
});

describe("a drag over the tree", () => {
  test("draws where it would drop, and nothing once it is gone; the same target is no change", () => {
    const over = reduce(initialState(null), { type: "dropTargetChanged", dir: "docs" });
    expect(over.dropTarget).toBe("docs");
    expect(reduce(over, { type: "dropTargetChanged", dir: "docs" })).toBe(over);
    expect(reduce(over, { type: "dropTargetChanged", dir: null }).dropTarget).toBeNull();
  });
});
