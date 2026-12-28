import { expect, test } from "bun:test";

import { fontsWith, interfaceFont, type Ask } from "../src/fonts.ts";

const desktop =
  (font: string, families: readonly string[]): Ask =>
  (program, args) =>
    program === "gsettings"
      ? font
      : (families.find((family) => family === args.at(-1)) ?? "Liberation Sans,Liberation Sans Regular");

test("the desktop's interface font is its family, without the style and the size", () => {
  expect(interfaceFont(desktop("'Adwaita Sans 11'", ["Adwaita Sans"]))).toBe("Adwaita Sans");
  expect(interfaceFont(desktop("'Inter Medium 10.5'", ["Inter"]))).toBe("Inter");
  expect(interfaceFont(desktop("'Nowhere 11'", []))).toBeUndefined();
  expect(interfaceFont(desktop("", []))).toBeUndefined();
});

test("the font goes in front of the system's own, over the file that was in use", () => {
  const file = fontsWith("A & B", "/home/me/fonts.conf");
  expect(file).toContain("<string>A &amp; B</string>");
  expect(file).toContain(">/home/me/fonts.conf</include>");
});
