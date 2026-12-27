/**
 * Sets this machine up to turn speech into text, for the phone's microphone:
 *
 *   bun run voice:setup                        the `base.en` model: English, 150 MB
 *   bun run voice:setup --model small          another of whisper.cpp's models; without `.en` it knows
 *                                              every language, and hears which one is spoken
 *   bun run voice:setup --model /path/to.bin   a model that is here already, which is copied
 *
 * It builds `apps/server/whisper-stream`, which needs Rust, CMake and Clang, and puts it with the model
 * where the server looks (`voicePlaces`). Running it again replaces both; a running Corvi uses them from
 * the next recording on.
 */
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isMac } from "@corvi/configuration/node";
import { voicePlaces } from "../apps/server/src/voice/server/places.ts";

const MODELS = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const SOURCE = resolve(import.meta.dirname, "../apps/server/whisper-stream");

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

/** The C++ headers of a Mac's command line tools can be older than its SDK's, which whisper.cpp needs. */
const macEnvironment = (): Record<string, string> => {
  const sdk = Bun.spawnSync(["xcrun", "--show-sdk-path"]).stdout.toString().trim();
  return { CFLAGS: `-isysroot ${sdk}`, CXXFLAGS: `-isysroot ${sdk} -I${sdk}/usr/include/c++/v1` };
};

const build = async (program: string): Promise<void> => {
  for (const tool of ["cargo", "cmake", "clang"])
    if (Bun.which(tool) === null) fail(`${tool} is needed to build it, and is not installed`);
  const command = ["cargo", "build", "--release", "--locked", ...(isMac ? ["--features", "metal"] : [])];
  const { exited } = Bun.spawn(command, {
    cwd: SOURCE,
    // Beside the source, whatever the user's own Cargo settings say: it is copied from there.
    env: { ...process.env, ...(isMac ? macEnvironment() : {}), CARGO_TARGET_DIR: join(SOURCE, "target") },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if ((await exited) !== 0) fail("the build failed");
  await place(program, (part) => copyFile(join(SOURCE, "target", "release", "whisper-stream"), part));
};

const download = async (name: string, part: string): Promise<void> => {
  const response = await fetch(`${MODELS}/ggml-${name}.bin`);
  if (!response.ok) fail(`there is no model "${name}" to download (${response.status})`);
  await Bun.write(part, response);
};

const { values } = parseArgs({ options: { model: { type: "string", default: "base.en" } } });
const { program, model } = voicePlaces();
await mkdir(dirname(program), { recursive: true });
console.log("building whisper-stream…");
await build(program);
console.log(`getting the model ${values.model}…`);
await place(model, (part) =>
  values.model.endsWith(".bin") ? copyFile(resolve(values.model), part) : download(values.model, part),
);
console.log("voice is ready");
