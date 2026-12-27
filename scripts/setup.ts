/**
 * Sets a checkout up to run Corvi and its tests: the one command a fresh checkout or worktree needs.
 *
 *   bun run setup
 *
 * It runs, in order, stopping at the first that fails:
 *
 * - `bun install --frozen-lockfile`: the dependencies, exactly as the lockfile pins them;
 * - `bunx playwright install chromium`: the browser the page tests drive (kept in Playwright's
 *   per-user cache, so usually already there);
 * - `bun run electron:install`: this checkout's Electron binary, which `bun install` leaves for
 *   first use and the Electron runtime test needs;
 * - `bun run build:host`: the terminal host, whose compiler this fetches when it is not installed.
 *
 * Each is idempotent and quick once done, so running it again is always safe. It imports only Bun
 * and `node:` modules, because it runs before `node_modules` exists. `scripts/test-run.ts` names
 * this command when it finds a checkout that is not set up.
 */

const STEPS: readonly (readonly string[])[] = [
  ["bun", "install", "--frozen-lockfile"],
  ["bunx", "playwright", "install", "chromium"],
  ["bun", "run", "electron:install"],
  ["bun", "run", "build:host"],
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
