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
 * preload is the same isolation — the same names — for every other way of running tests: it
 * fills in only what the wrapper (or a deliberate test) left unset, into a temp root whose name
 * carries the run token, so `scripts/clean-test.ts` can attribute it — and `--prune` sweeps it if
 * a run dies before its exit handler. The wrapper's values always win;
 * `testRun()` (`@corvi/test-support/temp`) picks up the token minted here and keeps writing the run's
 * pid-file.
 *
 * Wired in `bunfig.toml` (`[test] preload`), so it cannot be forgotten. `bun test` only: nothing
 * in a production or dev start-up loads this file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testTempBase } from "@corvi/test-support/temp";

/** The names whose "else" case is a real directory in someone's home — exactly what the
 * `bun run test` wrapper exports, and nothing more: tests pin behaviour that depends on the
 * rest being unset. Caches are the fixtures' job (`serverEnv`), as docs/guides/testing.md
 * prescribes. */
const ISOLATED = [
  "CORVI_CONFIG",
  "CORVI_ROOT",
  "CORVI_ARCHIVE_ROOT",
  "XDG_STATE_HOME",
  // What this machine keeps per workspace (feedback entries), else under ~/.local/share/corvi.
  "CORVI_WORKSPACES_DATA",
  // The agents' own session stores, which archiving a change reads: pi's agent directory and
  // opencode's database, each by the harness's own variable.
  "PI_CODING_AGENT_DIR",
  "OPENCODE_DB",
  // Claude Code's configuration directory: Corvi writes workspace trust into its `.claude.json`
  // when it starts claude.
  "CLAUDE_CONFIG_DIR",
  // Where Corvi's global agent extensions are linked (agy's and opencode's plugin folders): a
  // server inspects them, and the installed app's code path repoints them.
  "OPENCODE_PLUGIN_DIR",
  "ANTIGRAVITY_PLUGIN_DIR",
] as const;

// pi's session directory override names a real store, and it wins over the agent directory.
delete process.env.PI_CODING_AGENT_SESSION_DIR;

const missing = ISOLATED.some((name) => process.env[name] === undefined);
if (missing) {
  // The run token in the name is what `scripts/clean-test.ts` reads as ownership; the format is
  // its own (`<base36>.<base36>`, what `date +%s.$$` produces) and `testRun()` validates
  // the same one. A token from the wrapper means this block did not run at all.
  process.env.CORVI_TEST_RUN ??= `${Date.now().toString(36)}.${process.pid.toString(36)}`;
  const token: string = process.env.CORVI_TEST_RUN;
  const root = mkdtempSync(join(testTempBase(), `corvi-${token}-iso-`));
  mkdirSync(join(root, "actions"), { recursive: true });

  const isolated = (name: string, value: string): void => {
    if (process.env[name] === undefined) process.env[name] = value;
  };
  isolated("CORVI_CONFIG", join(root, "config.json"));
  isolated("CORVI_ROOT", join(root, "changes"));
  isolated("CORVI_ARCHIVE_ROOT", join(root, "changes-archive"));
  isolated("XDG_STATE_HOME", join(root, "state"));
  isolated("CORVI_WORKSPACES_DATA", join(root, "workspaces-data"));
  isolated("PI_CODING_AGENT_DIR", join(root, "pi-agent"));
  isolated("OPENCODE_DB", join(root, "opencode", "opencode.db"));
  // Set even when exported: outside the wrapper a shell's `CLAUDE_CONFIG_DIR` is the user's own
  // (an account the shell chose), never a test's.
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  // Likewise: an exported plugin folder is the user's real one, never a test's.
  process.env.OPENCODE_PLUGIN_DIR = join(root, "opencode-plugins");
  process.env.ANTIGRAVITY_PLUGIN_DIR = join(root, "agy-plugins");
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
