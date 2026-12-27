import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Schema } from "effect";

import {
  ChangeWireSchema,
  CreateChangeBodySchema,
  ProvisionedChangeSchema,
  RecentRepositoriesSchema,
  TerminalsResponseSchema,
  WizardResponseSchema,
  WorkspacesResponseSchema,
} from "@corvi/contracts/api";
import { AndroidAppOfferSchema } from "@corvi/contracts/android-app";
import { RedeemPairingCodeRequestSchema, RedeemPairingCodeResponseSchema } from "@corvi/contracts/devices";
import { EventNameSchema } from "@corvi/contracts/events";
import { NoticeSchema } from "@corvi/contracts/event-log";
import { QuestionsAnswerRequestSchema, QuestionsOverviewSchema } from "@corvi/contracts/questions";
import { VOICE_BYTES_PER_SECOND, VOICE_STOP, VoiceMessageSchema } from "@corvi/contracts/voice";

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
  WORKSPACES: WorkspacesResponseSchema,
  REPOSITORIES: RecentRepositoriesSchema,
  WORKFLOWS: WizardResponseSchema,
  NEW_CHANGE: CreateChangeBodySchema,
  CREATED: ProvisionedChangeSchema,
  OFFER: AndroidAppOfferSchema,
  VOICE_PARTIAL: VoiceMessageSchema,
  VOICE_DONE: VoiceMessageSchema,
  VOICE_ERROR: VoiceMessageSchema,
};

const java = (name: string): string =>
  readFileSync(new URL(`../java/nl/wwbakker/corvi/${name}.java`, import.meta.url), "utf8");

test("the news the app listens for is news the server tells", () => {
  const model = readFileSync(new URL("../core/model.blood", import.meta.url), "utf8");
  const listened = [...model.matchAll(/if name == "([^"]+)"/g)].map(([, name]) => name);
  expect(listened.length).toBeGreaterThan(0);
  expect(EventNameSchema.literals).toEqual(expect.arrayContaining(listened));
});

test("pairing sends and reads what the contract says", () => {
  const shell = java("Shell");
  const pairing = shell.slice(shell.indexOf("void pair("), shell.indexOf("void paired("));
  const sent = [...pairing.matchAll(/\.put\("(\w+)"/g)].map(([, name]) => name);
  expect(sent.toSorted()).toEqual(Object.keys(RedeemPairingCodeRequestSchema.fields).toSorted());
  expect(pairing).toContain('getString("token")');
  expect(Object.keys(RedeemPairingCodeResponseSchema.fields)).toContain("token");
});

test("a notification reads what the contract says", () => {
  const read = [...java("Notice").matchAll(/\.(?:opt|get)\w+\("(\w+)"/g)].map(([, name]) => name);
  expect(read.length).toBeGreaterThan(0);
  expect(Object.keys(NoticeSchema.fields)).toEqual(expect.arrayContaining(read));
});

test("a recording is sent as the contract says", () => {
  const recorder = java("Recorder");
  expect(recorder).toContain(`"${VOICE_STOP}"`);
  expect(recorder).toContain("SAMPLES_PER_SECOND = 16_000");
  expect(VOICE_BYTES_PER_SECOND).toBe(2 * 16_000);
});

test("every sample is held to a contract", () => {
  expect([...samples.keys()].toSorted()).toEqual(Object.keys(held).toSorted());
});

for (const [name, schema] of Object.entries(held))
  test(`${name} is what the contract says`, () => hold(schema, name));
