/**
 * Sets this machine up to turn speech into text, for the phone's microphone:
 *
 *   bun run voice:setup                        the `base.en` model: English, 150 MB
 *   bun run voice:setup --model small          another of whisper.cpp's models; without `.en` it knows
 *                                              every language, and hears which one is spoken
 *   bun run voice:setup --model /path/to.bin   a model that is here already, which is copied
 *
 * It builds `whisper-stream` (`apps/server-blood/speech`), which needs CMake and Clang, and puts it with the model
 * where the server looks: with the files of the installed app, whose updates leave them alone. Running it again replaces
 * both; a running Corvi uses them from the next recording on.
 */
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Refusal } from "@corvi/blood/node/blood";
import { buildSpeech } from "@corvi/server-blood/node/speech";

const MODELS = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

const fail = (message: string): never => {
  console.error(`voice:setup: ${message}`);
  process.exit(1);
};

/** Put a file in place whole: a running server never sees half of one. */
const place = async (path: string, write: (part: string) => Promise<unknown>): Promise<void> => {
  const part = `${path}.part`;
  try {
    await write(part);
    await rename(part, path);
  } finally {
    await rm(part, { force: true });
  }
};

const download = async (name: string, part: string): Promise<void> => {
  const response = await fetch(`${MODELS}/ggml-${name}.bin`);
  if (!response.ok) fail(`there is no model "${name}" to download (${response.status})`);
  await Bun.write(part, response);
};

const { values } = parseArgs({ options: { model: { type: "string", default: "base.en" } } });
const folder = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "corvi", "voice");
const program = join(folder, "whisper-stream");
const model = join(folder, "model.bin");
await mkdir(folder, { recursive: true });
console.log("building whisper-stream…");
await place(program, buildSpeech).catch((failure: unknown) => {
  if (failure instanceof Refusal) fail(failure.message);
  throw failure;
});
console.log(`getting the model ${values.model}…`);
await place(model, (part) =>
  values.model.endsWith(".bin") ? copyFile(resolve(values.model), part) : download(values.model, part),
);
console.log("voice is ready");
