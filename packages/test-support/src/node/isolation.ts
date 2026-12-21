/**
 * What isolates a test run from the machine it runs on: the locations it writes, and the variables
 * of the Corvi pane it may have been started from.
 *
 * The product resolves each writable location as "an environment variable, else a directory in the
 * user's home". A test run sets every such variable to a path under one root of its own. The names
 * and their paths are stated here once, for the wrapper (`scripts/test-run.ts`), the preload a bare
 * `bun test` gets (`scripts/test-isolation.ts`), a server test file's own world
 * (`apps/server/test/helpers.ts`) and a spawned server (`serverEnv`): a name added here isolates
 * all of them.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Every isolated location under `root`, by the variable that names it. */
export const isolatedEnv = (root: string) =>
  ({
    CORVI_CONFIG: join(root, "config.json"),
    CORVI_ROOT: join(root, "changes"),
    CORVI_ARCHIVE_ROOT: join(root, "changes-archive"),
    // Pid-files, logs and terminal snapshots, else under ~/.local/state.
    XDG_STATE_HOME: join(root, "state"),
    // What this machine keeps per workspace (feedback entries), else under ~/.local/share/corvi.
    CORVI_WORKSPACES_DATA: join(root, "workspaces-data"),
    // The agents' own session stores, which archiving a change reads: pi's agent directory and
    // opencode's database, each by the harness's own variable.
    PI_CODING_AGENT_DIR: join(root, "pi-agent"),
    OPENCODE_DB: join(root, "opencode", "opencode.db"),
    // Claude Code's configuration directory: Corvi writes workspace trust into its `.claude.json`
    // when it starts claude.
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    // Where Corvi's global agent extensions are linked (opencode's and agy's plugin folders): a
    // server inspects them, and the installed app's code path repoints them.
    OPENCODE_PLUGIN_DIR: join(root, "opencode-plugins"),
    ANTIGRAVITY_PLUGIN_DIR: join(root, "agy-plugins"),
  }) as const satisfies Readonly<Record<string, string>>;

/** A variable a test run isolates. */
export type IsolatedName = keyof ReturnType<typeof isolatedEnv>;

/** The isolated names: exactly the ones whose "else" case is a real directory in someone's home.
 * Caches are the fixtures' job (`serverEnv`), as docs/guides/testing.md prescribes. */
export const ISOLATED_NAMES = Object.keys(isolatedEnv("")) as readonly IsolatedName[];

/** Write the git configuration of a test run into `root`, and return the variables that make git
 * read it instead of the user's and the machine's. It holds no identity and forbids git to derive
 * one from the user and host name, so a commit that names none fails on every machine, as it does
 * in CI.
 *
 * Deliberately not part of `isolatedEnv`: a sandbox server gets that too, and an agent tried out
 * there needs the user's own git configuration. A server a test spawns inherits these from the run. */
export const isolateGit = (
  root: string,
): { readonly GIT_CONFIG_GLOBAL: string; readonly GIT_CONFIG_NOSYSTEM: string } => {
  const path = join(root, "gitconfig");
  writeFileSync(path, "[user]\n\tuseConfigOnly = true\n");
  return { GIT_CONFIG_GLOBAL: path, GIT_CONFIG_NOSYSTEM: "1" };
};

/** The variable that names a worker's container runtime (`@corvi/workers`), pointed at a program
 * that is not there: a test run starts no container on the machine it runs on, and a worker in it
 * reports the one backend every machine has. A test of the container backend names its own
 * runtime, a stand-in or the machine's.
 *
 * Not part of `isolatedEnv` for the reason `isolateGit` is not: a sandbox server may run containers. */
export const isolateContainers = (root: string): { readonly CORVI_CONTAINER_RUNTIME: string } => ({
  CORVI_CONTAINER_RUNTIME: join(root, "no-container-runtime"),
});

/** What a Corvi pane exports to everything started in it: its identity, its role, its question
 * channel, its log and the server it belongs to. A suite run from a pane must behave as one run
 * from a plain shell, so a run drops them all, and each test sets the ones it needs. pi's session
 * directory override is here too: it names a real store and wins over the agent directory.
 *
 * The two role names are `PANE_ROLE_VARIABLES` (`@corvi/contracts/pane-role`), written out because
 * this package imports no workspace; tests/integration/scripts/test-isolation.test.ts pins that
 * they are all here. */
export const PANE_VARIABLES = [
  "CORVI_LOG",
  "CORVI_URL",
  "CORVI_SESSION_ID",
  "CORVI_SESSION_INCARNATION",
  "CORVI_CHANGE_ID",
  "CORVI_ORCHESTRATOR_WORKSPACE",
  "CORVI_CHANGE_DIR",
  "CORVI_SUBAGENT_ID",
  "CORVI_QUESTIONS",
  "CORVI_SUBAGENTS",
  "PI_CODING_AGENT_SESSION_DIR",
] as const;

/** `env` without the pane's variables. */
export const withoutPaneVariables = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> => {
  const pane: ReadonlySet<string> = new Set(PANE_VARIABLES);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !pane.has(name)));
};
