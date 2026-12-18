import { expect, test } from "bun:test";
import { parseShotFakeArgs, shotFakeSlug } from "../../../scripts/screens/shot-fake-args.ts";

/**
 * The command line of `bun run shot:fake`: what it opens, clicks and writes, and what it refuses.
 * No browser: the capture itself is the script's, checked by running it.
 */

test("a route alone opens it and captures with the defaults", () => {
  expect(parseShotFakeArgs(["/changes/demo/dashboard"])).toEqual({
    route: "/changes/demo/dashboard",
    clicks: [],
  });
});

test("clicks are kept in the order given, and every flag takes its value spaced or with =", () => {
  expect(
    parseShotFakeArgs([
      "/changes/demo/dashboard",
      "--click",
      'button[title="Edit Local changes"]',
      "--click=dialog[open] button.keys",
      "--wait",
      '[data-path="src/main.ts"]',
      "--element",
      "dialog[open]",
      "--answers=repos.ts",
      "--theme=spaces",
      "--viewport",
      "900x700",
      "--out",
      "/tmp/x.png",
    ]),
  ).toEqual({
    route: "/changes/demo/dashboard",
    clicks: ['button[title="Edit Local changes"]', "dialog[open] button.keys"],
    waits: ['[data-path="src/main.ts"]'],
    element: "dialog[open]",
    answers: "repos.ts",
    theme: "spaces",
    viewport: { width: 900, height: 700 },
    out: "/tmp/x.png",
  });
});

test("a typo, a missing value or a missing route is refused rather than guessed", () => {
  expect(parseShotFakeArgs(["/", "--clik", "x"])).toEqual({ error: "unknown flag --clik" });
  expect(parseShotFakeArgs(["/", "--click"])).toEqual({ error: "--click needs a value" });
  expect(parseShotFakeArgs(["/", "--wait"])).toEqual({ error: "--wait needs a value" });
  expect(parseShotFakeArgs(["/", "--click", "--element", "dialog"])).toEqual({
    error: "--click needs a value",
  });
  expect(parseShotFakeArgs(["--click", "x"])).toHaveProperty("error");
  expect(parseShotFakeArgs(["changes/demo"])).toHaveProperty("error");
  expect(parseShotFakeArgs(["/a", "/b"])).toHaveProperty("error");
  expect(parseShotFakeArgs(["/", "--theme", "dawn"])).toEqual({
    error: "--theme takes dusk, ultramarine, raven, spaces, classic, not dawn",
  });
  expect(parseShotFakeArgs(["/", "--viewport", "wide"])).toHaveProperty("error");
  expect(parseShotFakeArgs(["/", "--viewport", "0x900"])).toHaveProperty("error");
});

test("the default file name is the route, the last click and the theme", () => {
  expect(
    shotFakeSlug({ route: "/changes/demo/dashboard", clicks: ['button[title="Edit Local changes"]'] }),
  ).toBe("changes-demo-dashboard-button-title-edit-local-changes");
  expect(shotFakeSlug({ route: "/", clicks: [] })).toBe("home");
  expect(shotFakeSlug({ route: "/actions", clicks: [], theme: "raven" })).toBe("actions-raven");
});

test("a right-click and a tick are steps among the clicks, in the order given", () => {
  const args = parseShotFakeArgs([
    "/configuration",
    "--click",
    '[data-path="default"]',
    "--context",
    '[data-path="default/skills"]',
    "--click",
    '[role=menuitem]:has-text("Import skill")',
    "--check=dialog[open] input[type=checkbox]",
  ]);
  expect(args).toEqual({
    route: "/configuration",
    clicks: [
      '[data-path="default"]',
      { selector: '[data-path="default/skills"]', action: "context" },
      '[role=menuitem]:has-text("Import skill")',
      { selector: "dialog[open] input[type=checkbox]", action: "check" },
    ],
  });
  if (!("error" in args)) expect(shotFakeSlug(args)).toBe("configuration-dialog-open-input-type-checkbox");
  expect(parseShotFakeArgs(["/configuration", "--context"])).toEqual({ error: "--context needs a value" });
});
