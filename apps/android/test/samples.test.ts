import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Schema } from "effect";

import { ChangeWireSchema, TerminalsResponseSchema } from "@corvi/contracts/api";
import { RedeemPairingCodeRequestSchema, RedeemPairingCodeResponseSchema } from "@corvi/contracts/devices";
import { EventNameSchema } from "@corvi/contracts/events";
import { QuestionsAnswerRequestSchema, QuestionsOverviewSchema } from "@corvi/contracts/questions";

/**
 * The app reads the API in Blood, which cannot use the contracts. Its tests read and write the
 * samples in `core/samples_tests.blood`; here the same samples are held to the contracts, so a
 * change of the API that the app has to follow fails a test.
 */

const source = readFileSync(new URL("../core/samples_tests.blood", import.meta.url), "utf8");
const samples = new Map(
  [...source.matchAll(/const (\w+): str = """\n([^]*?)\n"""/g)].map(([, name, text]) => [name, text]),
);

/** Decodes a sample as the contract's own code would; a key the contract does not name fails too, so
 * that a field that was renamed or dropped cannot live on here. */
const hold = <S extends Schema.Decoder<unknown>>(schema: S, name: string): void => {
  // A Blood string literal escapes a backslash as JSON does.
  const text = samples.get(name)!.replaceAll("\\\\", "\\");
  Schema.decodeUnknownSync(schema)(JSON.parse(text), { onExcessProperty: "error" });
};

const held: Record<string, Schema.Decoder<unknown>> = {
  CHANGES: Schema.Array(ChangeWireSchema),
  TERMINALS: TerminalsResponseSchema,
  QUESTIONS: QuestionsOverviewSchema,
  ANSWER_CHOICE: QuestionsAnswerRequestSchema,
  ANSWER_WORDS: QuestionsAnswerRequestSchema,
};

test("the news the app listens for is news the server tells", () => {
  const model = readFileSync(new URL("../core/model.blood", import.meta.url), "utf8");
  const listened = [...model.matchAll(/if name == "([^"]+)"/g)].map(([, name]) => name);
  expect(listened.length).toBeGreaterThan(0);
  expect(EventNameSchema.literals).toEqual(expect.arrayContaining(listened));
});

test("pairing sends and reads what the contract says", () => {
  const shell = readFileSync(new URL("../java/nl/wwbakker/corvi/Shell.java", import.meta.url), "utf8");
  const pairing = shell.slice(shell.indexOf("void pair("), shell.indexOf("void paired("));
  const sent = [...pairing.matchAll(/\.put\("(\w+)"/g)].map(([, name]) => name);
  expect(sent.toSorted()).toEqual(Object.keys(RedeemPairingCodeRequestSchema.fields).toSorted());
  expect(pairing).toContain('getString("token")');
  expect(Object.keys(RedeemPairingCodeResponseSchema.fields)).toContain("token");
});

test("every sample is held to a contract", () => {
  expect([...samples.keys()].toSorted()).toEqual(Object.keys(held).toSorted());
});

for (const [name, schema] of Object.entries(held))
  test(`${name} is what the contract says`, () => hold(schema, name));
