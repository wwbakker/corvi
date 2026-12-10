/**
 * Every `bun test` run works against its own tree — wrapper or lone file.
 *
 * The product resolves its writable locations as "an environment variable, else the user's real
 * one" (`CORVI_CONFIG` else `~/.config/corvi/config.json`, `CORVI_ROOT` else the configured
 * changes root, ...). That is right for the product and wrong for a test: a lone
 * `bun test apps/server/test/foo.test.ts` — or an IDE's run button — would otherwise write the real config
 * and change directories. It once did.
 *
 * `bun run test`'s wrapper already sets all of these to a per-run root and cleans it up. This
 * preload is the same isolation — the same names — for every other way of running tests, into a
 * temp root whose name carries the run token, so `scripts/clean-test.ts` can attribute it — and
 * `--prune` sweeps it if a run dies before its exit handler. The wrapper's values always win: it
 * sets every name, so this block does not run under it. Outside the wrapper a value the shell
 * exported is the user's own (an Omarchy or Corvi pane exports `XDG_STATE_HOME`, an agent account
 * `CLAUDE_CONFIG_DIR` or `PI_CODING_AGENT_DIR`), never a test's, so every name is replaced, not
 * filled in. `testRun()` (`@corvi/test-support/temp`) picks up the token minted here and keeps
 * writing the run's pid-file.
 *
 * Wired in `bunfig.toml` (`[test] preload`), so it cannot be forgotten. `bun test` only: nothing
 * in a production or dev start-up loads this file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ISOLATED_NAMES, PANE_VARIABLES, isolateGit, isolatedEnv } from "@corvi/test-support/isolation";
import { testTempBase } from "@corvi/test-support/temp";

// A bare run started in a Corvi pane is still nobody's pane (the wrapper drops the same names): pi's
// session directory override among them, which names a real store and wins over the agent directory.
for (const name of PANE_VARIABLES) delete process.env[name];

// The wrapper sets every name; a missing one means it did not run, and this is a bare run.
const missing = ISOLATED_NAMES.some((name) => process.env[name] === undefined);
if (missing) {
  // The run token in the name is what `scripts/clean-test.ts` reads as ownership; the format is
  // its own (`<base36>.<base36>`, what `date +%s.$$` produces) and `testRun()` validates
  // the same one. A token from the wrapper means this block did not run at all.
  process.env.CORVI_TEST_RUN ??= `${Date.now().toString(36)}.${process.pid.toString(36)}`;
  const token: string = process.env.CORVI_TEST_RUN;
  const root = mkdtempSync(join(testTempBase(), `corvi-${token}-iso-`));
  mkdirSync(join(root, "actions"), { recursive: true });

  Object.assign(process.env, isolatedEnv(root), isolateGit(root));
  // The empty config file a machine would not have: reads as "nothing configured", which is
  // where every test starts.
  writeFileSync(join(root, "config.json"), "{}");

  // Under `bun test` this handler does not run, so the root usually stays after a clean file too.
  // That is fine: its name carries the run token, so `test:clean --prune --run=<token>` (or
  // `--all`) takes it — the root is attributable, not anonymous.
  process.on("exit", () => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // a prune already took it
    }
  });
}
