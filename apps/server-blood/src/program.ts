/** Builds a program of the server's packages. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";

/** `apps/`, whose workspace has the window too. */
export const WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));

/** What Corvi ships of configuration, which its program has in it. */
const SHIPPED = [
  "packages/scripts-and-prompts/builtins",
  "packages/agents/builtins",
  "packages/change-workflow/builtins/workflow-steps",
  "packages/change-workflow/builtins/workflow-templates",
];

/** Blood cannot take in a file by itself, so they are written as text in its code. */
const ship = async (): Promise<void> => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  // Each harness brings a profile of its own.
  const ofHarnesses = (await readdir(join(root, "integrations")))
    .map((name) => join("integrations", name, "harness/profiles"))
    .filter((folder) => existsSync(join(root, folder)));
  const files = (
    await Promise.all(
      [...SHIPPED, ...ofHarnesses].map(async (folder) =>
        Promise.all(
          (await readdir(join(root, folder))).map(async (name) => ({
            name,
            text: await readFile(join(root, folder, name), "utf8"),
          })),
        ),
      ),
    )
  )
    .flat()
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const rows = files.map(
    ({ name, text }) => `    (${JSON.stringify(name)}, ${JSON.stringify(text).replaceAll("$", "$$$$")})\n`,
  );
  const code =
    "/// What Corvi ships of configuration. Written by `build.ts` from the files themselves.\n" +
    "namespace corvi_configuration\n\n" +
    `pub const SHIPPED: [(str, str); ${files.length}] = [\n${rows.join("")}]\n`;
  const path = join(WORKSPACE, "server-blood/configuration/src/shipped.blood");
  if ((await readFile(path, "utf8").catch(() => "")) !== code) await writeFile(path, code);
};

/** Two that run at once in one workspace and store stop each other: the window, the checks and each program have
 * a store of their own. */
export const blood = (args: readonly string[], quiet: boolean, slot = "server"): Promise<void> =>
  runBlood([...args, "--slot", slot], { cwd: WORKSPACE, quiet });

export const prepare = async (): Promise<void> => {
  if (spawnSync("clang", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Refusal("Clang 16 or newer is missing");
  await ship();
  await runBlood(["pkg", "fetch"], { cwd: WORKSPACE, quiet: true });
};

/** Build the program that starts at `main`, such as `corvi_server.main`. */
export const buildProgram = async (main: string, path: string): Promise<void> => {
  await prepare();
  await mkdir(dirname(resolve(path)), { recursive: true });
  await blood(["build", main, "-o", resolve(path)], true, main.replace(/\..*/, "").replaceAll("_", "-"));
};
