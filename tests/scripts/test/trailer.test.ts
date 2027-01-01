import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GITHUB_BYTES, picturesOf, runsOf, smallerRuns, wishOf } from "../../../scripts/trailer.ts";

const FILM = join(import.meta.dir, "..", "..", "..", "assets", "trailer");

describe("what the trailer's command line asks for", () => {
  test("the film, unless it says otherwise", () => {
    expect(wishOf([])).toEqual({ kind: "film" });
    expect(wishOf(["--draft"])).toEqual({ kind: "draft" });
    expect(wishOf(["--check"])).toEqual({ kind: "check" });
  });

  test("stills, at one second or more", () => {
    expect(wishOf(["--still", "11.5"])).toEqual({ kind: "stills", seconds: ["11.5"] });
    expect(wishOf(["--still", "2, 40.25"])).toEqual({ kind: "stills", seconds: ["2", "40.25"] });
  });

  test("a time that is none, and two wishes at once, are refused", () => {
    expect(() => wishOf(["--still", "f30"])).toThrow('"f30" is not one');
    expect(() => wishOf(["--still", "../x"])).toThrow("--still takes seconds");
    expect(() => wishOf(["--draft", "--check"])).toThrow("do not go together");
  });
});

describe("what the film's program is run with", () => {
  test("each still is a file of its own", () => {
    expect(runsOf({ kind: "stills", seconds: ["2", "40.25"] }, "/out").map(({ file }) => file)).toEqual([
      "/out/still-2.png",
      "/out/still-40.25.png",
    ]);
  });

  test("a check writes nothing, and a draft is not taken for the film", () => {
    expect(runsOf({ kind: "check" }, "/out")).toEqual([{ args: ["--lint"] }]);
    expect(runsOf({ kind: "draft" }, "/out")[0]?.file).toBe("/out/draft.mp4");
    expect(runsOf({ kind: "film" }, "/out")[0]?.file).toBe("/out/corvi.mp4");
  });
});

test("the smaller film aims below what GitHub takes, whatever its length", () => {
  for (const seconds of [30, 76, 200]) {
    const [, last = []] = smallerRuns("/out/corvi.mp4", "/out/corvi-small.mp4", seconds);
    const rate = (flag: string): number => Number(last[last.indexOf(flag) + 1]);
    expect(((rate("-b:v") + rate("-b:a")) * seconds) / 8).toBeLessThan(0.96 * GITHUB_BYTES);
    expect(rate("-b:v")).toBeGreaterThan(0);
  }
});

describe("the pictures of the window", () => {
  test("are those that the film names", () => {
    expect(picturesOf('const PICTURES: [str; 2] = ["change", "project"]')).toEqual(["change", "project"]);
    expect(() => picturesOf("const NAMES: [str; 1] = []")).toThrow("names no pictures");
  });

  test("are screens that the window has", () => {
    const source = readFileSync(join(FILM, "window.blood"), "utf8");
    const screens = join(FILM, "..", "..", "apps", "window", "app", "src");
    const code = readdirSync(screens, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".blood"))
      .map((file) => readFileSync(join(screens, file), "utf8"))
      .join("\n");
    for (const name of picturesOf(source)) expect(code).toContain(`"${name}"`);
  });
});

test("the licence of the film's typeface is beside it", () => {
  expect(existsSync(join(FILM, "fonts", "OFL.txt"))).toBe(true);
});
