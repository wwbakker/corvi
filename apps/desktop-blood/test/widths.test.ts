import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { makeScreen } from "@corvi/terminals/node/screen";

/**
 * The server keeps the screen of a terminal and sends it to this window again. A character that takes two
 * columns in one and one in the other moves everything after it, so both count by the same list.
 */
const file = new URL("../terminal/src/widths_tests.blood", import.meta.url);
const listed = [...readFileSync(file, "utf8").matchAll(/^ {4}\("(.+)", (\d)\),$/gm)].map(
  ([, text, columns]) => [
    text!.replaceAll(/\\u\{([0-9A-F]+)\}/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16))),
    Number(columns),
  ],
);

test("the server's screen counts the columns of a character as the window's terminal does", async () => {
  expect(listed.length).toBeGreaterThan(15);
  const counted: (string | number | undefined)[][] = [];
  for (const [text] of listed) {
    const screen = makeScreen({ cols: 80, rows: 5 });
    const bytes = new TextEncoder().encode(String(text));
    screen.write(bytes, 0);
    await screen.whenApplied(bytes.length);
    // The snapshot ends by putting the cursor where it is.
    const column = /\[\d+;(\d+)H/.exec(screen.serialize().data)?.[1];
    counted.push([text, Number(column) - 1]);
    screen.dispose();
  }
  expect(counted).toEqual(listed);
});
