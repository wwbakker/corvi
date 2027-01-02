/** Builds `whisper-stream` (`speech/`): whisper.cpp first, as static libraries beside the Blood that uses them. */
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(HERE, "out");
/** Where `speech/package.blood` looks. */
const PLACE = join(HERE, "speech", "whisper");

const REPOSITORY = "https://github.com/ggml-org/whisper.cpp";
/** Version 1.9.6. Git checks that what it gets is this commit. */
const COMMIT = "96ec4d9823e9d0211944172da35f9f29134af990";

const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";

const run = (
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): void => {
  const done = spawnSync(command, args, { ...options, stdio: ["ignore", "inherit", "inherit"] });
  if (done.status !== 0) throw new Refusal(`${command} ${args.slice(0, 2).join(" ")} failed`);
};

/** The C++ headers of a Mac's command line tools can be older than its SDK's, which whisper.cpp needs. */
const environment = (): NodeJS.ProcessEnv => {
  if (!isMac) return process.env;
  const asked = spawnSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" });
  const sdk = asked.status === 0 ? asked.stdout.trim() : "";
  if (sdk === "") throw new Refusal("the command line tools of Xcode are needed to build it");
  return {
    ...process.env,
    CFLAGS: `-isysroot ${sdk}`,
    CXXFLAGS: `-isysroot ${sdk} -I${sdk}/usr/include/c++/v1`,
  };
};

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** whisper.cpp at the commit above, fetched once. */
export const whisperSource = async (): Promise<string> => {
  const directory = join(OUT, `whisper.cpp-${COMMIT}`);
  if (await exists(directory)) return directory;
  const fresh = `${directory}.${process.pid}`;
  await rm(fresh, { recursive: true, force: true });
  await mkdir(fresh, { recursive: true });
  run("git", ["init", "--quiet", fresh]);
  // The one step that needs the network, which can drop a connection halfway.
  const fetch = ["-C", fresh, "fetch", "--quiet", "--depth", "1", REPOSITORY, COMMIT];
  try {
    run("git", fetch);
  } catch {
    run("git", fetch);
  }
  run("git", ["-C", fresh, "-c", "advice.detachedHead=false", "checkout", "--quiet", COMMIT]);
  await rename(fresh, directory);
  return directory;
};

const libraries = async (directory: string): Promise<readonly string[]> =>
  (await readdir(directory, { recursive: true }))
    .filter((path) => path.endsWith(isWindows ? ".lib" : ".a"))
    .map((path) => join(directory, path));

const buildWhisper = async (): Promise<void> => {
  const marker = join(PLACE, COMMIT);
  if (await exists(marker)) return;
  const from = await whisperSource();
  const to = `${from}-build`;
  const env = environment();
  const off = ["BUILD_SHARED_LIBS", "GGML_OPENMP", "WHISPER_BUILD_EXAMPLES", "WHISPER_BUILD_TESTS"];
  run(
    "cmake",
    [
      ...["-S", from, "-B", to, "-DCMAKE_BUILD_TYPE=Release"],
      ...["-DCMAKE_C_COMPILER=clang", "-DCMAKE_CXX_COMPILER=clang++", "-DWHISPER_BUILD_SERVER=OFF"],
      ...off.map((name) => `-D${name}=OFF`),
      // The graphics chip of a Mac, with its program inside ours. Elsewhere the processor does it.
      ...(isMac ? ["-DGGML_METAL=ON", "-DGGML_METAL_EMBED_LIBRARY=ON"] : []),
    ],
    { env },
  );
  run("cmake", ["--build", to, "--config", "Release", "--parallel"], { env });
  await rm(PLACE, { recursive: true, force: true });
  await mkdir(join(PLACE, "lib"), { recursive: true });
  for (const library of await libraries(to)) await cp(library, join(PLACE, "lib", basename(library)));
  await cp(join(from, "ggml", "include"), join(PLACE, "include"), { recursive: true });
  await cp(join(from, "include", "whisper.h"), join(PLACE, "include", "whisper.h"));
  await writeFile(marker, "");
};

/** Build the program at `path`. Failing says what is missing. */
export const buildSpeech = async (path: string): Promise<void> => {
  const missing = ["git", "cmake", "clang", "clang++"].filter(
    (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0,
  );
  if (missing.length > 0)
    throw new Refusal(`building it needs what is not installed on this computer: ${missing.join(", ")}`);
  await mkdir(OUT, { recursive: true });
  await buildWhisper();
  await runBlood(["pkg", "fetch"], { cwd: HERE, quiet: true });
  // With a store of its own: the window is built in the same workspace, maybe at the same time.
  const main = ["build", "corvi_speech.stream.main", "-o", resolve(path), "--slot", "speech"];
  await runBlood(main, { cwd: HERE, quiet: true });
};
