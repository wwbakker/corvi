import { describe, expect, test } from "bun:test";
import type { FileEntry } from "../src/provider.ts";
import {
  moveCursor,
  sortEntries,
  typeahead,
  visibleRows,
  type Listings,
  type Row,
} from "../src/treeModel.ts";

const dir = (path: string): FileEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "directory",
});
const file = (path: string): FileEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "file",
});

/** src/ (app.ts, lib/ (deep.ts)), docs/ (empty), README.md, file10.md, file2.md */
const listings: Listings = new Map([
  ["", sortEntries([file("README.md"), dir("src"), file("file10.md"), dir("docs"), file("file2.md")])],
  ["src", sortEntries([file("src/app.ts"), dir("src/lib")])],
  ["src/lib", [file("src/lib/deep.ts")]],
  ["docs", []],
]);

const paths = (rows: readonly Row[]): readonly string[] =>
  rows.map((row) =>
    row.type === "entry"
      ? `${"  ".repeat(row.depth)}${row.entry.path}`
      : `${"  ".repeat(row.depth)}(${row.state})`,
  );

const options = { top: "", expanded: new Set<string>(), filter: "", directoriesOnly: false };

describe("visibleRows", () => {
  test("directories first, then names as numbers read", () => {
    expect(paths(visibleRows(listings, options))).toEqual([
      "docs",
      "src",
      "file2.md",
      "file10.md",
      "README.md",
    ]);
  });

  test("an open directory's children follow it, one level deeper; an empty one says so", () => {
    const rows = visibleRows(listings, { ...options, expanded: new Set(["src", "docs"]) });
    expect(paths(rows)).toEqual([
      "docs",
      "  (empty)",
      "src",
      "  src/lib",
      "  src/app.ts",
      "file2.md",
      "file10.md",
      "README.md",
    ]);
  });

  test("a directory not listed yet shows as loading", () => {
    const rows = visibleRows(new Map([["", [dir("a")]]]), { ...options, expanded: new Set(["a"]) });
    expect(paths(rows)).toEqual(["a", "  (loading)"]);
  });

  test("the filter keeps matches and the directories that lead to them, opened", () => {
    const rows = visibleRows(listings, { ...options, filter: "DEEP" });
    expect(paths(rows)).toEqual(["src", "  src/lib", "    src/lib/deep.ts"]);
    expect(rows.map((row) => row.type === "entry" && row.match)).toEqual([false, false, true]);
  });

  test("left on a folder the filter opened goes to the parent: there is nothing to fold", () => {
    const rows = visibleRows(listings, { ...options, filter: "deep" });
    expect(moveCursor(rows, "src/lib", "left")).toEqual({ cursor: "src" });
  });

  test("the filter searches only what has been loaded", () => {
    const partial: Listings = new Map([["", listings.get("")!]]);
    expect(paths(visibleRows(partial, { ...options, filter: "deep" }))).toEqual([]);
  });

  test("directories-only mode leaves the files out", () => {
    const rows = visibleRows(listings, { ...options, expanded: new Set(["src"]), directoriesOnly: true });
    expect(paths(rows)).toEqual(["docs", "src", "  src/lib"]);
  });

  test("the tree starts from the top folder", () => {
    expect(paths(visibleRows(listings, { ...options, top: "src" }))).toEqual(["src/lib", "src/app.ts"]);
  });
});

describe("moveCursor", () => {
  const open = visibleRows(listings, { ...options, expanded: new Set(["src"]) });
  // docs, src, src/lib, src/app.ts, file2.md, file10.md, README.md

  test("up and down step through the rows and stop at the ends", () => {
    expect(moveCursor(open, "src", "down").cursor).toBe("src/lib");
    expect(moveCursor(open, "src", "up").cursor).toBe("docs");
    expect(moveCursor(open, "docs", "up").cursor).toBe("docs");
    expect(moveCursor(open, "README.md", "down").cursor).toBe("README.md");
  });

  test("home and end go to the first and the last row", () => {
    expect(moveCursor(open, "src/lib", "home").cursor).toBe("docs");
    expect(moveCursor(open, "src/lib", "end").cursor).toBe("README.md");
  });

  test("with no cursor, a key lands on the first row (the last for End)", () => {
    expect(moveCursor(open, null, "down").cursor).toBe("docs");
    expect(moveCursor(open, null, "end").cursor).toBe("README.md");
  });

  test("right opens a shut directory, then goes to its first child", () => {
    expect(moveCursor(open, "src/lib", "right")).toEqual({ cursor: "src/lib", expand: "src/lib" });
    expect(moveCursor(open, "src", "right").cursor).toBe("src/lib");
    expect(moveCursor(open, "src/app.ts", "right").cursor).toBe("src/app.ts");
  });

  test("right on an open empty directory stays", () => {
    const rows = visibleRows(listings, { ...options, expanded: new Set(["docs"]) });
    expect(moveCursor(rows, "docs", "right").cursor).toBe("docs");
  });

  test("left folds an open directory, then goes to the parent", () => {
    expect(moveCursor(open, "src", "left")).toEqual({ cursor: "src", collapse: "src" });
    expect(moveCursor(open, "src/app.ts", "left").cursor).toBe("src");
    expect(moveCursor(open, "README.md", "left").cursor).toBe("README.md");
  });
});

describe("typeahead", () => {
  const rows = visibleRows(listings, options);

  test("a letter goes to the next name starting with it, and again cycles", () => {
    expect(typeahead(rows, "docs", "f")).toBe("file2.md");
    expect(typeahead(rows, "file2.md", "f")).toBe("file10.md");
    expect(typeahead(rows, "file10.md", "f")).toBe("file2.md");
  });

  test("a longer prefix stays where it still matches", () => {
    expect(typeahead(rows, "file10.md", "file1")).toBe("file10.md");
    expect(typeahead(rows, "docs", "re")).toBe("README.md");
  });

  test("with no cursor, a letter finds the first row that starts with it", () => {
    expect(typeahead(rows, null, "d")).toBe("docs");
  });

  test("no match leaves the cursor", () => {
    expect(typeahead(rows, "src", "z")).toBe("src");
  });
});
