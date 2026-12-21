import { expect, test } from "bun:test";
import { imageFilesFrom } from "../src/feedback/model.ts";

/** An entry's images keep their names; an image without one (a screenshot) is named for the moment
 * it arrived and its type, the way the terminal names a pasted one. */

const named = (name: string, type: string): File => new File(["x"], name, { type });

test("a named image keeps its name and a file that is not an image is left out", () => {
  const images = imageFilesFrom([named("diagram.png", "image/png"), named("notes.txt", "text/plain")]);
  expect(images.map((image) => image.name)).toEqual(["diagram.png"]);
});

test("an image without a name is named paste-<date>-<time> with its type's extension", () => {
  const names = imageFilesFrom([
    named("", "image/jpeg"),
    named("", "image/svg+xml"),
    named("", "image/png"),
  ]).map((image) => image.name);
  expect(names).toHaveLength(3);
  expect(names[0]).toMatch(/^paste-\d{8}-\d{6}\.jpg$/);
  expect(names[1]).toMatch(/^paste-\d{8}-\d{6}\.svg$/);
  expect(names[2]).toMatch(/^paste-\d{8}-\d{6}\.png$/);
});
