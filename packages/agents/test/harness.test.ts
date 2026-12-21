import { expect, test } from "bun:test";

import { typedTurn } from "../src/harness.ts";

test("a typed turn clears the input line, pastes the message as text, then submits it", () => {
  expect(typedTurn("Review it.\nThen /help and @file.")).toEqual({
    paste: "\u0015\u001b[200~Review it.\nThen /help and @file.\u001b[201~",
    submit: "\r",
  });
  // Nothing in a message can end the paste early or drive the terminal; newlines and tabs stay.
  expect(typedTurn("a\r\nb\u001b[201~c\td\u0007").paste).toBe("\u0015\u001b[200~a\nb[201~c\td\u001b[201~");
});
