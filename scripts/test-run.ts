/**
 * Runs the tests: `bun run test`.
 *
 *   bun run test                           # everything
 *   bun run test tests/server feedback     # the test files whose path has one of these in it
 *   bun run test --not=apps/window         # all but the files whose path has this in it
 *   bun run test tests/server -t pairing   # what else is said goes to `bun test`
 *   bun run test feedback --repeat=20      # again and again, until it fails
 *
 * It gives a run a name and folders of its own, builds what the tests start (the terminal host, and `corvi` when a
 * file that needs it runs), calls `bun test`, and ends whatever is left. The name (`CORVI_TEST_RUN`) is in
 * everything that a run starts and makes, so that `scripts/clean-test.ts` ends that and nothing else, also while
 * another run is going on.
 *
 * The files run beside each other. With `CORVI_TEST_SERIAL=1`, as in CI on macOS, they run one by one in one process, where a
 * worker that does not end cannot hold up the run. Each file has its own globals and modules either way.
 *
 * The last line is the result (`scripts/test-run.ts: passed`, or `FAILED (exit 1)`). It is also in `.test-run-result`,
 * with the counts, for who has only an exit code to go by: `<name> running`, then `<name> passed: 812 passed, 3 skipped`
 * or `<name> FAILED (exit 1): 1 failed, 811 passed`. Of two runs in one checkout the last one to write has the file.
 *
 * It exits 2 for what it cannot run, 4 for a Bun that is too old, and else as `bun test` does.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PANE_VARIABLES, isolatedEnv, isolateGit } from "@corvi/test-support/isolation";
import { claimRunPidFile, testTempBase } from "@corvi/test-support/temp";
import { budget } from "@corvi/test-support/wait";

/** Every test file under `root`, by its path from there. */
export const testFiles = (root: string): readonly string[] =>
  [...new Bun.Glob("**/*.test.ts").scanSync({ cwd: root })]
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.split("/").includes("node_modules"))
    .sort();

/** Flags whose value is the next argument. One that is not here takes it as `--flag=value`. */
const WITH_VALUE: ReadonlySet<string> = new Set([
  ...["-t", "--test-name-pattern", "--timeout", "--retry", "--max-concurrency", "--seed", "--reporter"],
  ...["--preload", "--tsconfig", "--config", "-c", "--coverage-reporter", "--coverage-threshold"],
]);

export type Asked = {
  /** Parts of the paths of the files to run; none for all of them. */
  readonly names: readonly string[];
  /** Parts of the paths of the files to leave out. */
  readonly not: readonly string[];
  /** What goes to `bun test`. */
  readonly flags: readonly string[];
  readonly repeat: number;
};

/** What was asked for, or why it cannot be done. */
export const askedOf = (args: readonly string[]): Asked | string => {
  const names: string[] = [];
  const not: string[] = [];
  const flags: string[] = [];
  let repeat = 1;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg.startsWith("--repeat")) {
      repeat = Number(/^--repeat=(\d+)$/.exec(arg)?.[1] ?? 0);
      if (repeat === 0) return "--repeat=<n> takes a whole number above zero";
    } else if (arg.startsWith("--not")) {
      const left = /^--not=(?:\.\/)?(.+)$/.exec(arg)?.[1];
      if (left === undefined) return "--not=<text> takes a part of a path";
      not.push(left);
    } else if (!arg.startsWith("-")) names.push(arg.replace(/^\.\//, ""));
    else {
      flags.push(arg);
      if (WITH_VALUE.has(arg) && index + 1 < args.length) flags.push(args[++index]!);
    }
  }
  return { names, not, flags, repeat };
};

/** The files to run, or the name that no file has: a name that is misspelled must not look like tests that passed. */
export const chosenOf = (
  files: readonly string[],
  { names, not }: Pick<Asked, "names" | "not">,
): readonly string[] | string => {
  const unknown = [...names, ...not].find((name) => !files.some((file) => file.includes(name)));
  if (unknown !== undefined) return `no test file has "${unknown}" in its path`;
  const isIn = (file: string, parts: readonly string[]): boolean => parts.some((part) => file.includes(part));
  const chosen = files.filter((file) => (names.length === 0 || isIn(file, names)) && !isIn(file, not));
  return chosen.length === 0 ? "no test file is left to run" : chosen;
};

/** Whether a test file starts `corvi`: the window's own tests do, on a sandbox. It is built before the tests, whose time
 * limits have no room for that. */
export const startsServer = (file: string): boolean =>
  file.startsWith("tests/") || file === "apps/window/test/window.test.ts";

/** Longer than the longest wait inside a test (30 s), which then says itself what it waited for. */
const TIMEOUT_MS = 45_000;

/** How `bun test` is called. The files are named by path: `./` keeps Bun from looking for others like them. */
export const commandOf = (files: readonly string[], flags: readonly string[], report: string): string[] => [
  ...["bun", "test", "--timeout", String(budget(TIMEOUT_MS))],
  process.env.CORVI_TEST_SERIAL === "1" ? "--isolate" : "--parallel",
  ...["--reporter=junit", `--reporter-outfile=${report}`],
  ...flags,
  ...files.map((file) => `./${file}`),
];

/** The counts in Bun's report; nothing when a run was cut off before it was written. */
export const countsOf = (report: string): string => {
  const total = /<testsuites\b[^>]*>/.exec(report)?.[0] ?? "";
  const count = (name: string): number => Number(new RegExp(`\\b${name}="(\\d+)"`).exec(total)?.[1] ?? 0);
  const [failed, skipped] = [count("failures"), count("skipped")];
  const passed = count("tests") - failed - skipped;
  return [
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(total === "" ? [] : [`${passed} passed`]),
    ...(skipped > 0 ? [`${skipped} skipped`] : []),
  ].join(", ");
};

/** Why the tests cannot run in this checkout with this Bun, and the exit code that says so. */
const refusal = (): { readonly code: number; readonly why: string } | undefined => {
  const manifest = existsSync("package.json")
    ? (JSON.parse(readFileSync("package.json", "utf8")) as {
        readonly workspaces?: unknown;
        readonly engines?: { readonly bun?: string };
      })
    : {};
  if (manifest.workspaces === undefined)
    return { code: 2, why: `run it from the root of the repository, ${dirname(import.meta.dir)}` };
  const wanted = manifest.engines?.bun;
  if (wanted !== undefined && !Bun.semver.satisfies(Bun.version, wanted))
    return { code: 4, why: `Bun ${Bun.version} is too old, it has to be ${wanted}: run \`bun upgrade\`` };
  return undefined;
};

const RESULT = ".test-run-result";
/** Says to a runner that a test starts in this checkout that the file is not its own. */
const RESULT_TAKEN = "CORVI_TEST_RESULT_ROOT";

const EXIT_OF = { SIGINT: 130, SIGTERM: 143 } as const;

const main = async (): Promise<number> => {
  const say = (line: string): void => console.error(`scripts/test-run.ts: ${line}`);
  const refused = refusal();
  if (refused !== undefined) {
    say(refused.why);
    return refused.code;
  }
  const asked = askedOf(process.argv.slice(2));
  const files = typeof asked === "string" ? asked : chosenOf(testFiles("."), asked);
  if (typeof asked === "string" || typeof files === "string") {
    say(typeof files === "string" ? files : String(asked));
    return 2;
  }

  const name = (process.env.CORVI_TEST_RUN ||= `${Math.floor(Date.now() / 1000)}.${process.pid}`);
  const isAnothers = process.env[RESULT_TAKEN] === process.cwd();
  process.env[RESULT_TAKEN] = process.cwd();
  const note = (line: string): void => {
    if (!isAnothers) writeFileSync(RESULT, `${name} ${line}\n`);
  };

  // Nothing of the terminal of Corvi that this may run in, and one shell everywhere: that of CI.
  for (const variable of PANE_VARIABLES) delete process.env[variable];
  process.env.SHELL =
    process.env.CORVI_TEST_SHELL ||
    (process.platform === "win32" ? process.env.COMSPEC || "cmd.exe" : "/bin/bash");
  const base = testTempBase();
  claimRunPidFile(base, name, process.pid);
  const root = mkdtempSync(join(base, `corvi-${name}-root-`));
  Object.assign(process.env, isolatedEnv(root), isolateGit(root));

  let verdict = "did not finish";
  let counts = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let isStopping = false;
  process.on("exit", () => {
    // `--quiet`: the result has to stay the end of the output.
    const clean = join(import.meta.dir, "clean-test.ts");
    Bun.spawnSync(["bun", clean, "--kill", "--prune", "--quiet", `--run=${name}`], {
      stdio: ["ignore", "inherit", "inherit"],
      env: process.env,
    });
    note(counts === "" ? verdict : `${verdict}: ${counts}`);
    console.log(`scripts/test-run.ts: ${verdict}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      // The second time, it does not wait.
      if (isStopping || child === undefined) process.exit(EXIT_OF[signal]);
      isStopping = true;
      child.kill(signal);
      void Promise.race([child.exited, Bun.sleep(10_000)]).then(() => process.exit(EXIT_OF[signal]));
    });
  const run = async (command: readonly string[]): Promise<number> => {
    child = Bun.spawn([...command], { stdio: ["inherit", "inherit", "inherit"], env: process.env });
    const code = await child.exited;
    child = undefined;
    // Whoever stops it also ends it, with the code that says so.
    return isStopping ? new Promise<never>(() => undefined) : code;
  };

  note("running");
  if (!isAnothers) say(`run ${name}, ${files.length} files, its result in ${RESULT}`);
  // At once when nothing changed. The server's build includes that of the terminal host.
  const isWithServer = files.some(startsServer) && !process.env.CORVI_SUITE_PROGRAM;
  const build = isWithServer ? "build:corvi" : "build:host";
  const built = await run(["bun", "run", build]);
  if (built !== 0) {
    verdict = `did not start: bun run ${build} failed`;
    return built;
  }

  const report = join(root, "report.xml");
  for (let round = 1; round <= asked.repeat; round++) {
    if (asked.repeat > 1) console.log(`round ${round} of ${asked.repeat}`);
    rmSync(report, { force: true });
    const code = await run(commandOf(files, asked.flags, report));
    counts = countsOf(existsSync(report) ? readFileSync(report, "utf8") : "");
    verdict = code === 0 ? "passed" : `FAILED (exit ${code})`;
    if (code !== 0) return code;
  }
  return 0;
};

if (import.meta.main) process.exit(await main());
