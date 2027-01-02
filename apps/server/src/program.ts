/** Builds a program of the server's packages. */
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { prepareLibcurl } from "./libcurl.ts";

/** `apps/`, whose workspace has the window too. */
export const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));

/** A program's file name on this computer. */
export const programName = (name: string): string => (process.platform === "win32" ? `${name}.exe` : name);

/** What Corvi ships of configuration, which its program has in it: every file, by its name alone. */
const SHIPPED = fileURLToPath(new URL("../builtins", import.meta.url));

/** Blood cannot take in a file by itself, so they are written as text in its code. */
const ship = async (): Promise<void> => {
  const entries = await readdir(SHIPPED, { recursive: true, withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map(async ({ name, parentPath }) => ({ name, text: await readFile(join(parentPath, name), "utf8") })),
  );
  const rows = files.map(
    ({ name, text }) => `    (${JSON.stringify(name)}, ${JSON.stringify(text).replaceAll("$", "$$$$")})\n`,
  );
  const code =
    "/// What Corvi ships of configuration. Written by `build.ts` from the files themselves.\n" +
    "namespace corvi_configuration\n\n" +
    `pub const SHIPPED: [(str, str); ${files.length}] = [\n${rows.join("")}]\n`;
  const path = join(WORKSPACE, "server/configuration/src/shipped.blood");
  if ((await readFile(path, "utf8").catch(() => "")) !== code) await writeFile(path, code);
};

/** Two that run at once in one workspace and store stop each other: the window, the checks and each program have
 * a store of their own. */
export const blood = (args: readonly string[], quiet: boolean, slot = "server"): Promise<void> =>
  runBlood([...args, "--slot", slot], { cwd: WORKSPACE, quiet });

export const prepare = async (): Promise<void> => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal(
      process.platform === "win32"
        ? "Clang 19 or newer is missing: install it with lld-link, the MSVC Build Tools and the Windows SDK"
        : "Clang 19 or newer is missing",
    );
  await ship();
  await prepareLibcurl();
  await runBlood(["pkg", "fetch"], { cwd: WORKSPACE, quiet: true });
};

/** Build the program that starts at `main`, such as `corvi_server.main`. */
export const buildProgram = async (main: string, path: string): Promise<void> => {
  await prepare();
  const target = process.platform === "win32" && !path.endsWith(".exe") ? `${path}.exe` : path;
  await mkdir(dirname(resolve(target)), { recursive: true });
  await blood(["build", main, "-o", resolve(target)], true, main.replace(/\..*/, "").replaceAll("_", "-"));
};
