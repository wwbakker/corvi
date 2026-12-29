/**
 * Sets a checkout up to run Corvi and its tests: the one command a fresh checkout or worktree needs.
 *
 *   bun run setup
 *
 * It runs, in order, stopping at the first that fails:
 *
 * - `bun install --frozen-lockfile`: the dependencies, exactly as the lockfile pins them;
 * - `bun run build:corvi`: the terminal host, then the server and the command line. It fetches the compiler when that is
 *   not installed.
 *
 * Each is quick once done, so running it again does no harm. It imports only Bun and `node:` modules, because it runs
 * before `node_modules` exists.
 */

const STEPS: readonly (readonly string[])[] = [
  ["bun", "install", "--frozen-lockfile"],
  ["bun", "run", "build:corvi"],
];

const main = async (): Promise<number> => {
  for (const step of STEPS) {
    console.log(`$ ${step.join(" ")}`);
    const code = await Bun.spawn([...step], { stdio: ["inherit", "inherit", "inherit"] }).exited;
    if (code !== 0) {
      console.error(`scripts/setup.ts: \`${step.join(" ")}\` exited ${code}`);
      return code;
    }
  }
  return 0;
};

if (import.meta.main) process.exit(await main());
