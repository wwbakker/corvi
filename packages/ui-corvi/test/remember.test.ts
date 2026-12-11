import { expect, test } from "bun:test";
import { StateEffect } from "@codemirror/state";

import {
  documentKey,
  forgetChange,
  lastOpenedViewOf,
  lastViewOf,
  maximizedOf,
  scrollOf,
  seeMaximized,
  seeScroll,
  seeView,
} from "../src/app-root/remember.ts";

/**
 * `remember.ts` keeps a change's documents keyed by that change, so `forgetChange` can drop them
 * all with one prefix. A generation in the change part of the key would defeat it — the plan's
 * scroll is keyed by `(source, id)` and the source generation belongs in the document name.
 */
// What the editor remembers is opaque here: any effect stands in for its scroll snapshot.
const place = StateEffect.define<number>();

test("a change's remembered plan is forgotten with the change", () => {
  const change = "local\nPROJ-1";
  const plan = documentKey("plan@generation-1", change);
  const other = documentKey("plan@generation-1", "local\nPROJ-2");

  const planPlace = place.of(420);
  const otherPlace = place.of(10);
  seeScroll(plan, planPlace);
  seeScroll(other, otherPlace);
  seeView(change, "review");

  expect(plan.startsWith(`${change}\u0000`)).toBe(true);
  expect(lastViewOf(change)).toBe("review");
  expect(scrollOf(plan)).toBe(planPlace);

  forgetChange(change);

  expect(scrollOf(plan)).toBeUndefined();
  expect(lastViewOf(change)).toBe("plan");
  // Another change's document with the same name and generation is untouched.
  expect(scrollOf(other)).toBe(otherPlace);
});

test("hiding a view keeps it as the last one opened, until the change is forgotten", () => {
  const change = "local\nPROJ-3";
  expect(lastOpenedViewOf(change)).toBe("plan");

  seeView(change, "dashboard");
  seeView(change, "terminals");
  seeMaximized(change, true);
  expect(lastViewOf(change)).toBe("terminals");
  expect(lastOpenedViewOf(change)).toBe("dashboard");
  expect(maximizedOf(change)).toBe(true);

  forgetChange(change);
  expect(lastOpenedViewOf(change)).toBe("plan");
  expect(maximizedOf(change)).toBe(false);
});
