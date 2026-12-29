import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { misfits, type Shape, shapes } from "@corvi/test-support/shapes";

/**
 * The app reads the API in types of its own. Its tests read and write the samples in
 * `core/samples_tests.blood`; here the same samples are held to `apps/api/shapes.json`, as the server's
 * real answers are by its suite, so a change of the API that the app has to follow fails a test.
 */

const source = readFileSync(new URL("../core/samples_tests.blood", import.meta.url), "utf8");
const samples = new Map(
  [...source.matchAll(/const (\w+): str = """\n([^]*?)\n"""/g)].map(([, name, text]) => [name, text]),
);

const held: Readonly<Record<string, Shape>> = {
  CHANGES: ["ChangeWire"],
  TERMINALS: "TerminalsResponse",
  PROJECT_TERMINALS: "TerminalsResponse",
  NEW_TERMINAL: "WindowActionBody",
  TERMINAL_MADE: ["TerminalWindow"],
  PROJECTS: "ProjectList",
  QUESTIONS: "QuestionsOverview",
  ANSWER_CHOICE: "QuestionsAnswerRequest",
  ANSWER_WORDS: "QuestionsAnswerRequest",
  WORKSPACES: "WorkspacesResponse",
  REPOSITORIES: "RecentRepositories",
  WORKFLOWS: "WizardResponse",
  NEW_CHANGE: "CreateChangeBody",
  CREATED: "ProvisionedChange",
  OFFER: "AndroidAppOffer",
  VOICE_PARTIAL: "VoiceMessage",
  VOICE_DONE: "VoiceMessage",
  VOICE_ERROR: "VoiceMessage",
};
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
  expect(sent.toSorted()).toEqual(keysOf("PairDeviceRequest").toSorted());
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
});

test("every sample is held to a shape", () => {
  expect([...samples.keys()].toSorted()).toEqual(Object.keys(held).toSorted());
});

for (const [name, shape] of Object.entries(held))
  test(`${name} is what the server says`, () => {
    // A Blood string literal escapes a backslash as JSON does.
    const text = samples.get(name)!.replaceAll("\\\\", "\\");
    expect(misfits(JSON.parse(text), shape, name)).toEqual([]);
  });
