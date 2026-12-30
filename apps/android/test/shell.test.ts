import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { shapes } from "@corvi/test-support/shapes";

/**
 * What the app says and hears without a type of the API: the news it listens for, and what its Java code sends and reads.
 * Those are held to `apps/api/shapes.json` here.
 */

const keysOf = (type: string): readonly string[] =>
  Object.keys(shapes.types[type]!).map((key) => key.replace(/\?$/, ""));

const java = (name: string): string =>
  readFileSync(new URL(`../java/nl/wwbakker/corvi/${name}.java`, import.meta.url), "utf8");

test("the news the app listens for is news the server tells", () => {
  const model = readFileSync(new URL("../core/model.blood", import.meta.url), "utf8");
  const listened = [...model.matchAll(/if name == "([^"]+)"/g)].map(([, name]) => name);
  expect(listened.length).toBeGreaterThan(0);
  const { "=": told } = shapes.types["EventName"] as { readonly "=": readonly string[] };
  expect(told).toEqual(expect.arrayContaining(listened));
});

test("pairing sends and reads what the server says", () => {
  const shell = java("Shell");
  const pairing = shell.slice(shell.indexOf("void pair("), shell.indexOf("void paired("));
  const sent = [...pairing.matchAll(/\.put\("(\w+)"/g)].map(([, name]) => name);
  expect(sent.toSorted()).toEqual(keysOf("PairDevice").toSorted());
  expect(pairing).toContain('getString("token")');
  expect(keysOf("RedeemPairingCodeResponse")).toContain("token");
});

test("a notification reads what the server says", () => {
  const read = [...java("Notice").matchAll(/\.(?:opt|get)\w+\("(\w+)"/g)].map(([, name]) => name);
  expect(read.length).toBeGreaterThan(0);
  expect(keysOf("Notice")).toEqual(expect.arrayContaining(read));
});

test("a recording is sent as the server takes it", () => {
  const recorder = java("Recorder");
  expect(recorder).toContain('"stop"');
  expect(recorder).toContain("SAMPLES_PER_SECOND = 16_000");
  // What it passes on of a refusal, as the app reads it.
  const read = [...recorder.matchAll(/refusal\.\w+\("(\w+)"/g)].map(([, name]) => name);
  expect(read.toSorted()).toEqual(keysOf("Refusal").toSorted());
});
