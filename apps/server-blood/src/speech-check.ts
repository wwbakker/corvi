/**
 * Builds `whisper-stream` and has it listen to a recording that comes with whisper.cpp:
 *
 *   bun apps/server-blood/src/speech-check.ts <model>
 *
 * CI runs it on both systems, because on a Mac another chip does the work.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildSpeech, whisperSource } from "./speech.ts";

const [model] = process.argv.slice(2);
if (model === undefined) throw new Error("say which model");
const program = fileURLToPath(new URL("../out/whisper-stream", import.meta.url));
await buildSpeech(program);

const wave = await readFile(join(await whisperSource(), "samples", "jfk.wav"));
const sound = wave.subarray(wave.indexOf("data") + 8);
const child = spawn(program, [model], { stdio: ["pipe", "pipe", "inherit"] });
let said = "";
child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
const ended = new Promise<number | null>((done, fail) => {
  child.once("error", fail);
  child.once("close", done);
});
// As fast as it goes, and first a piece that ends within a sample.
child.stdin.write(sound.subarray(0, 40_001));
child.stdin.end(sound.subarray(40_001));
const code = await ended;
const lines = said
  .trim()
  .split("\n")
  .map((line): unknown => JSON.parse(line));
const last = lines.at(-1) as { readonly done: boolean; readonly text: string } | undefined;
console.log(said);
if (code !== 0 || last?.done !== true || !/ask not what your country can do for you/i.test(last.text))
  throw new Error(`it did not hear what was said (exit ${code})`);
