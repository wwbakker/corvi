/**
 * Which routes of the server the suite reaches: `bun tests/server/src/coverage.ts [--check]`.
 *
 * It runs the suite with a file that every request is noted in, and compares that with `routes.txt`.
 * It prints the routes nothing asked for; with `--check` that is a failure, and so is a suite that fails.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const routes = (await readFile(join(here, "routes.txt"), "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"))
  .map((line) => {
    const [method = "", path = ""] = line.split(" ");
    const parts = path.split("/").map((part) => {
      if (part === "*") return ".*";
      return part.startsWith(":") ? "[^/]+" : part.replaceAll(".", "\\.");
    });
    return {
      method,
      path,
      literals: parts.filter((part) => !part.startsWith("[") && part !== ".*").length,
      pattern: new RegExp(`^${parts.join("/")}$`),
    };
  })
  // The most literal route takes a request, as the server decides it.
  .sort((a, b) => b.literals - a.literals);

const folder = await mkdtemp(join(tmpdir(), "server-suite-"));
const calls = join(folder, "calls");
await writeFile(calls, "");
const run = Bun.spawn(["bun", "scripts/test-run.ts", "unit", "tests/server/test"], {
  cwd: resolve(here, "../.."),
  env: { ...process.env, CORVI_SUITE_CALLS: calls },
  stdout: "inherit",
  stderr: "inherit",
});
const code = await run.exited;
const reached = new Set<string>();
for (const line of new Set((await readFile(calls, "utf8")).split("\n"))) {
  const [method, path = ""] = line.split(" ");
  const route = routes.find((candidate) => candidate.method === method && candidate.pattern.test(path));
  if (route !== undefined) reached.add(`${route.method} ${route.path}`);
}
await rm(folder, { recursive: true, force: true });

const missed = routes.map((route) => `${route.method} ${route.path}`).filter((route) => !reached.has(route));
for (const route of missed.sort()) console.log(`not asked for: ${route}`);
console.log(`${routes.length - missed.length} of ${routes.length} routes asked for`);
process.exit(code !== 0 ? code : process.argv.includes("--check") && missed.length > 0 ? 1 : 0);
