import { expect, test } from "bun:test";
import type { BrowserTabDto } from "@corvi/contracts/browser";

import { placementsChange, placementsOf, tabRow, type RowTab } from "../src/browser/model.ts";

/**
 * The change's tab row: terminal windows and browser tabs in one order, each browser tab after the
 * window it follows, and the places the server keeps read back from a row as it stands.
 */
const windows = [{ id: "@1" }, { id: "@2" }];
const tab = (id: string, after?: string | null): BrowserTabDto => ({
  id,
  url: `https://example.com/${id}`,
  ...(after === undefined ? {} : { after }),
});

const names = (row: readonly RowTab<{ readonly id: string }>[]): string[] =>
  row.map((item) => (item.kind === "window" ? item.window.id : item.tab.id));

test("a browser tab sits after its window; one before the first leads, the rest come last", () => {
  const tabs = [tab("b1"), tab("b2", "@1"), tab("b3", null), tab("b4", "@1"), tab("b5", "@9")];
  // b5's window has closed: it is at the row's end, with the unplaced b1, in the list's order.
  expect(names(tabRow(windows, tabs))).toEqual(["b3", "@1", "b2", "b4", "@2", "b1", "b5"]);
  expect(names(tabRow(windows, []))).toEqual(["@1", "@2"]);
  expect(names(tabRow([], [tab("b1", "@1"), tab("b2", null)]))).toEqual(["b2", "b1"]);
});

test("a row's places are read back: the window before each tab, and none after the last window", () => {
  const tabs = [tab("b3", null), tab("b2", "@1"), tab("b1")];
  const order = placementsOf(tabRow(windows, tabs));
  expect(order).toEqual([{ id: "b3", after: null }, { id: "b2", after: "@1" }, { id: "b1" }]);
  // Read back from its own row, the list changes nothing: no request to send.
  expect(placementsChange(tabs, order)).toBe(false);
  // A tab whose window closed is cleaned up to the end the next time the row is placed.
  const stale = [tab("b1", "@9")];
  expect(placementsOf(tabRow(windows, stale))).toEqual([{ id: "b1" }]);
  expect(placementsChange(stale, placementsOf(tabRow(windows, stale)))).toBe(true);
});
