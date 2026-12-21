import { expect, test } from "bun:test";
import { parseShotArgs, selectSurfaces } from "../../../scripts/screens/shot-args.ts";

/**
 * The command line of `bun run shot`: which catalog surfaces it captures, what it clicks, and what
 * it refuses. No browser and no instance: the walk itself is the script's, checked by running it.
 */

const NAMES = [
  "overview",
  "feedback",
  "feedback-new",
  "feedback-orchestrator",
  "settings",
  "settings-appearance",
];

const select = (argv: readonly string[]): ReturnType<typeof selectSurfaces> => {
  const parsed = parseShotArgs(argv);
  if ("error" in parsed) throw new Error(parsed.error);
  return selectSurfaces(NAMES, parsed);
};

test("no arguments is the whole catalog", () => {
  expect(parseShotArgs([])).toEqual({ words: [], clicks: [] });
  expect(select([])).toEqual({ selected: NAMES });
});

test("words select every surface whose name contains one of them, in catalog order", () => {
  expect(select(["orchestrator", "overview"])).toEqual({ selected: ["overview", "feedback-orchestrator"] });
  expect(select(["settings"])).toEqual({ selected: ["settings", "settings-appearance"] });
});

test("a word no name contains is refused, naming every surface", () => {
  const result = select(["setings"]);
  expect(result).toEqual({ error: expect.stringContaining('no surface name contains "setings"') });
  expect("error" in result && result.error).toContain("feedback-orchestrator");
});

test("clicks are kept in order, spaced or with =", () => {
  expect(parseShotArgs(["settings", "--click", ".a", "--click=.b c"])).toEqual({
    words: ["settings"],
    clicks: [".a", ".b c"],
  });
});

test("clicks need one surface; a word that is a whole name picks it among longer ones", () => {
  expect(select(["settings", "--click", ".node"])).toEqual({ selected: ["settings"] });
  expect(select(["feedback-orchestrator", "--click", ".tab"])).toEqual({
    selected: ["feedback-orchestrator"],
  });
  expect(select(["feed", "--click", ".tab"])).toEqual({
    error: expect.stringContaining("--click needs exactly one surface; 3 match"),
  });
  expect(select(["--click", ".tab"])).toEqual({ error: expect.stringContaining("none was named") });
  // Several words are a union; a whole name among them must not drop the others.
  expect(select(["overview", "settings", "--click", ".node"])).toEqual({
    error: expect.stringContaining("--click needs exactly one surface; 3 match"),
  });
});

test("an unknown flag, or a flag without its value, is refused", () => {
  expect(parseShotArgs(["--only", "settings"])).toEqual({ error: "unknown flag --only" });
  expect(parseShotArgs(["settings", "--click"])).toEqual({ error: "--click needs a value" });
  expect(parseShotArgs(["settings", "--click", "--click", ".a"])).toEqual({ error: "--click needs a value" });
  expect(parseShotArgs([""])).toEqual({ error: expect.stringContaining("empty") });
});
