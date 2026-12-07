import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testRun, testTempBase, testTempDir } from "@corvi/test-support/temp";

/**
 * A bare `bun test` (no `bun run test` wrapper) replaces what the shell exported.
 *
 * Outside the wrapper an exported `XDG_STATE_HOME`, `PI_CODING_AGENT_DIR` or `CLAUDE_CONFIG_DIR` is
 * the user's own: an Omarchy or Corvi pane exports the state directory, an agent account the
 * others. `scripts/test-isolation.ts` once kept such values and only filled the unset ones, so a
 * lone file ran against the real agent stores. These run a probe file the way an IDE would, from
 * the repository root with some of the names exported to a stand-in home, and read back what the
 * probe saw.
 */

/** Every name the preload isolates; the wrapper (`scripts/test-run.ts`) sets each one. */
const NAMES = [
  "CORVI_CONFIG",
  "CORVI_ROOT",
  "CORVI_ARCHIVE_ROOT",
  "XDG_STATE_HOME",
  "CORVI_WORKSPACES_DATA",
  "PI_CODING_AGENT_DIR",
  "OPENCODE_DB",
  "CLAUDE_CONFIG_DIR",
  "OPENCODE_PLUGIN_DIR",
  "ANTIGRAVITY_PLUGIN_DIR",
] as const;

const REPO = join(import.meta.dir, "..", "..", "..");

type Seen = { env: Record<string, string | undefined>; sessionDir: string | null };

/** Runs a bare `bun test` probe with `exported` names set to paths under a stand-in home (and
 * pi's session directory override too) and every other isolated name unset, and hands `check`
 * what the probe saw. Nothing may have created the home; the preload root the probe made is
 * removed afterwards, since its exit handler does not run under `bun test`. */
const probe = async (
  exported: readonly string[],
  check: (seen: Seen, home: string) => void,
): Promise<void> => {
  const dir = await testTempDir("isolation-probe");
  const prefix = join(testTempBase(), `corvi-${testRun()}-iso-`);
  const roots = new Set<string>();
  try {
    const home = join(dir, "home");
    const file = join(dir, "probe.test.ts");
    await writeFile(
      file,
      [
        `import { test } from "bun:test";`,
        `test("probe", () => {`,
        `  const names = ${JSON.stringify(NAMES)};`,
        `  console.log("PROBE " + JSON.stringify({`,
        `    env: Object.fromEntries(names.map((name) => [name, process.env[name]])),`,
        `    sessionDir: process.env.PI_CODING_AGENT_SESSION_DIR ?? null,`,
        `  }));`,
        `});`,
        "",
      ].join("\n"),
    );
    const env: Record<string, string | undefined> = { ...process.env, CORVI_TEST_RUN: testRun() };
    for (const name of NAMES) delete env[name];
    for (const name of exported) env[name] = join(home, name);
    env.PI_CODING_AGENT_SESSION_DIR = join(home, "pi-sessions");

    // From the repository root, so its `bunfig.toml` preloads apply.
    const result = Bun.spawnSync(["bun", "test", file], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
    const output = result.stdout.toString() + result.stderr.toString();
    const line = output.split("\n").find((text) => text.startsWith("PROBE "));
    const seen = line === undefined ? undefined : (JSON.parse(line.slice("PROBE ".length)) as Seen);
    for (const value of Object.values(seen?.env ?? {})) {
      if (value === undefined || !value.startsWith(prefix)) continue;
      const slash = value.indexOf("/", prefix.length);
      roots.add(slash === -1 ? value : value.slice(0, slash));
    }
    expect(result.exitCode, output).toBe(0);
    expect(seen, output).toBeDefined();
    check(seen!, home);
    // pi's session override names a real store either way, and nothing was written at home.
    expect(seen!.sessionDir).toBeNull();
    expect(existsSync(home)).toBe(false);
  } finally {
    for (const root of roots) await rm(root, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
};

/** Every name points into one per-run root, attributable to this run, under the test temp base. */
const isolatedInOneRoot = (seen: Seen): void => {
  const prefix = join(testTempBase(), `corvi-${testRun()}-iso-`);
  const roots = new Set<string>();
  for (const name of NAMES) {
    const value = seen.env[name] ?? "";
    expect(value.startsWith(prefix), `${name}=${value}`).toBe(true);
    const slash = value.indexOf("/", prefix.length);
    roots.add(slash === -1 ? value : value.slice(0, slash));
  }
  expect(roots.size).toBe(1);
};

test("a bare bun test replaces every exported location, the config file's included", async () => {
  // Two shells, so every name is exported in one of them (one name left unset is what makes the
  // preload see a bare run).
  await probe(
    NAMES.filter((name) => name !== "CORVI_CONFIG"),
    isolatedInOneRoot,
  );
  await probe(
    NAMES.filter((name) => name !== "ANTIGRAVITY_PLUGIN_DIR"),
    isolatedInOneRoot,
  );
}, 60_000);

test("the wrapper's locations win: with every name set, the preload keeps them", async () => {
  await probe(NAMES, (seen, home) => {
    for (const name of NAMES) expect(seen.env[name]).toBe(join(home, name));
  });
}, 60_000);
