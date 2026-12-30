import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { shapes } from "@corvi/test-support/shapes";

/**
 * What the window and the server say to each other is in the same Blood types (`apps/api`), so that needs no test here. The
 * names of the news are plain words on both sides.
 */

test("the news that makes a page of the window old is news that the server sends", () => {
  const source = readFileSync(new URL("../core/news.blood", import.meta.url), "utf8");
  const list = /const SERVER_TOPICS[^=]*=([\s\S]*?)\n\]/.exec(source)![1]!;
  const named = [...list.matchAll(/\("([a-z-]+)", /g)].map(([, name]) => name!);
  const { "=": news } = shapes.types["EventName"] as { readonly "=": readonly string[] };
  // `notify` is shown at once.
  expect(named.toSorted()).toEqual(news.filter((name) => name !== "notify").toSorted());
});
