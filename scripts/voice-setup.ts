/**
 * Sets this machine up to turn speech into text, for the phone's microphone:
 *
 *   bun run voice:setup                        the `base.en` model: English, 150 MB
 *   bun run voice:setup --model small          another of whisper.cpp's models; without `.en` it knows
 *                                              every language, and hears which one is spoken
 *   bun run voice:setup --model /path/to.bin   a model that is here already, which is copied
 *
 * It builds `whisper-stream` (`apps/server/speech`), which needs CMake and Clang, and puts it with the model
 * where the server looks: with the files of the installed app, whose updates leave them alone. Running it again replaces
 * both; a running Corvi uses them from the next recording on.
 *
 * The server runs it too, for Settings and for the phone: `--only program` and then `--only model`, to tell how far it is.
 * It looks at the size of `model.bin.part` for that, and shows the last line of what went wrong.
 */
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Refusal } from "@corvi/blood/node/blood";
import { buildSpeech } from "@corvi/server/node/speech";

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
  const response = await fetch(`${MODELS}/ggml-${name}.bin`).catch((failure: unknown) => {
    throw new Refusal(`the model could not be downloaded: ${String(failure)}`);
  });
  if (!response.ok) throw new Refusal(`there is no model "${name}" to download (${response.status})`);
  const promised = Number(response.headers.get("content-length") ?? 0);
  const written = await Bun.write(part, response).catch((failure: unknown) => {
    throw new Refusal(`the download of the model stopped: ${String(failure)}`);
  });
  if (promised > 0 && written !== promised)
    throw new Refusal(`the download of the model stopped after ${written} of ${promised} bytes`);
};

const { values } = parseArgs({
  options: { model: { type: "string", default: "base.en" }, only: { type: "string" } },
});
if (values.only !== undefined && !["program", "model"].includes(values.only))
  fail("--only takes program or model");
const dataBase =
  process.env.XDG_DATA_HOME ||
  (process.platform === "win32"
    ? process.env.LOCALAPPDATA ||
      join(process.env.HOME || process.env.USERPROFILE || homedir(), "AppData", "Local")
    : join(process.env.HOME || process.env.USERPROFILE || homedir(), ".local", "share"));
const folder = join(dataBase, "corvi", "voice");
const isFile = values.model.endsWith(".bin");

const setUp = async (): Promise<void> => {
  await mkdir(folder, { recursive: true });
  // Of a setup that was cut off. Its size would be taken for how far this one is.
  await rm(join(folder, "model.bin.part"), { force: true });
  if (values.only !== "model") {
    console.log("building whisper-stream…");
    await place(
      join(folder, process.platform === "win32" ? "whisper-stream.exe" : "whisper-stream"),
      buildSpeech,
    );
  }
  if (values.only !== "program") {
    console.log(`getting the model ${values.model}…`);
    await place(join(folder, "model.bin"), (part) =>
      isFile ? copyFile(resolve(values.model), part) : download(values.model, part),
    );
    // The model does not say its own name.
    const model = isFile ? basename(values.model) : values.model;
    await place(join(folder, "setup.json"), (part) => writeFile(part, `${JSON.stringify({ model })}\n`));
  }
};

await setUp().catch((failure: unknown) => {
  if (!(failure instanceof Refusal)) console.error(failure);
  fail(failure instanceof Error ? failure.message : String(failure));
});
if (values.only === undefined) console.log("voice is ready");
