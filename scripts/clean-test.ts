/**
 * Ends what test runs left running, and nothing else.
 *
 *   bun run test:clean                  # list what belongs to a test run, and to which
 *   bun run test:clean --kill           # end what is left of runs that are gone
 *   bun run test:clean --kill --run=T   # end exactly what is of run T, as a run does when it ends
 *   bun run test:clean --kill --all     # end what is of any run, also of one that goes on
 *   bun run test:clean --prune          # and remove its files (only with --run=T or --all)
 *   bun run test:clean --quiet …        # counts, no lists
 *
 * Tests start servers and terminal hosts, and a run that is cut off leaves them behind. From the outside they look just
 * like those of the Corvi that is used, and ending those costs somebody their terminals. So a process is only ever taken
 * for a test's by the name of the run in its command line: in `--corvi-test-run=<name>`, or in the path of a folder
 * that the run made in the temporary directory (`/tmp/corvi-<name>-…`). The name is `<base36>.<base36>`, and the dot tells it from the other words in
 * such a path. What has no name is left alone, whatever is asked.
 *
 * Whether a run still goes on is read from the process id in `/tmp/corvi-<name>.pid`, and that can be wrong: with several
 * workers the one that wrote it can have ended. Ending a process on such a guess can be put right by running the tests
 * again, but files are only removed when a run is named, or all of them are.
 *
 * Do not call a folder of your own `corvi-…` in there: `--prune --all` takes it.
 */
import { readFileSync } from "node:fs";
import { readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidAlive, RUN_TOKEN_PATTERN, runPidPath, testTempBase } from "@corvi/test-support/temp";

/** Where the folders of tests can be, by each of their names: on macOS `/tmp` and `$TMPDIR` are links, and command lines
 * have them either way. */
export const testRoots = async (): Promise<string[]> => {
  const bases = [testTempBase(), tmpdir()];
  const real = await Promise.all(bases.map((base) => realpath(base).catch(() => base)));
  return [...new Set([...bases, ...real])];
};

const MARK = new RegExp(`--corvi-test-run=(${RUN_TOKEN_PATTERN})(?=\\s|$)`);
const FOLDER = new RegExp(`^corvi-(${RUN_TOKEN_PATTERN})-`);
const PID_FILE = new RegExp(`^corvi-(${RUN_TOKEN_PATTERN})\\.pid$`);

/** The run that a folder in the temporary directory is of, or a file with a process id. */
export const runOfEntry = (name: string): string | undefined =>
  (FOLDER.exec(name) ?? PID_FILE.exec(name))?.[1];

/** Whether it is a server or a terminal host of Corvi, the only programs that may be ended here. */
const isOurs = (command: string): boolean =>
  /(?:^|\/)corvi[a-z-]*(?:\.exe)?(?: --corvi-test-run=\S+)? serve(?: |$)|\/corvi-terminal-host(?:\.exe)? --socket /.test(
    command,
  );

/** The run that started a process, when it is one of ours and says so. A folder counts directly under one of `roots` alone,
 * and for a terminal host only its socket does: a checkout can be called `corvi-1.2`. */
export const runOf = (command: string, roots: readonly string[]): string | undefined => {
  const plain = command.replaceAll("\\", "/");
  if (!isOurs(plain)) return undefined;
  const marked = MARK.exec(plain)?.[1];
  if (marked !== undefined) return marked;
  // The terminals of a host are of who has its socket, wherever its program is.
  const said = plain
    .replace(/^.*?(?=\/corvi-terminal-host(?:\.exe)? --socket )\S* --socket /, "")
    .replace(/\/{2,}/g, "/");
  for (const root of roots) {
    const plainRoot = root.replaceAll("\\", "/");
    const start = `${plainRoot.replace(/\/{2,}/g, "/").replace(/\/$/, "")}/`;
    for (let at = said.indexOf(start); at !== -1; at = said.indexOf(start, at + 1)) {
      const name = said.slice(at + start.length).split("/", 1)[0]!;
      const run = at === 0 || said[at - 1] === " " ? FOLDER.exec(name)?.[1] : undefined;
      if (run !== undefined) return run;
    }
  }
  return undefined;
};

type Asked = { readonly all: boolean; readonly run: string | undefined };

/** Whether the files of a run may be removed. */
export const mayRemove = ({ all, run }: Asked, of: string | undefined): boolean =>
  all || (run !== undefined && of === run);

type Running = { readonly pid: number; readonly command: string };
const running = (): readonly Running[] => {
  if (process.platform === "win32") {
    const script =
      'Get-CimInstance Win32_Process | ForEach-Object { if ($_.CommandLine) { "$($_.ProcessId)`t$($_.CommandLine)" } }';
    return Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", script])
      .stdout.toString()
      .split(/\r?\n/)
      .flatMap((line) => {
        const [, pid, command] = /^\s*(\d+)\t(.*)$/.exec(line) ?? [];
        return command === undefined ? [] : [{ pid: Number(pid), command }];
      });
  }
  return Bun.spawnSync(["ps", "-Aww", "-o", "pid=,command="])
    .stdout.toString()
    .split("\n")
    .flatMap((line) => {
      const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
      return command === undefined ? [] : [{ pid: Number(pid), command }];
    });
};

const goesOn = (run: string, roots: readonly string[]): boolean =>
  roots.some((root) => {
    try {
      return pidAlive(Number(readFileSync(runPidPath(root, run), "utf8").trim()));
    } catch {
      return false;
    }
  });

const signal = (pid: number, name: NodeJS.Signals): void => {
  try {
    process.kill(pid, name);
  } catch {
    // It ended meanwhile.
  }
};

const main = async (): Promise<number> => {
  const args = process.argv.slice(2);
  const all = args.includes("--all");
  const run = args.find((arg) => arg.startsWith("--run="))?.slice("--run=".length);
  const unknown = args.find((arg) => !/^--(?:all|run=.+|prune|kill|quiet)$/.test(arg));
  if (unknown !== undefined) {
    console.error(`test:clean: ${unknown} is nothing it knows; a run is named as --run=<name>`);
    return 2;
  }
  const isPruning = args.includes("--prune");
  const isEnding = isPruning || args.includes("--kill");
  const isQuiet = args.includes("--quiet");
  if (all && run !== undefined) {
    console.error("test:clean: --all is for every run, and --run= for one");
    return 2;
  }
  const roots = await testRoots();
  const found = running().flatMap(({ pid, command }) => {
    const of = runOf(command, roots);
    if (of === undefined) return [];
    const isAlive = goesOn(of, roots);
    return [{ pid, command, of, isAlive, isChosen: all || (run === undefined ? !isAlive : of === run) }];
  });
  const chosen = found.filter((it) => it.isChosen);
  if (!isQuiet)
    for (const { pid, command, of, isAlive } of found)
      console.log(`${pid} of run ${of}, which ${isAlive ? "goes on" : "is gone"}: ${command.slice(0, 120)}`);
  if (chosen.length > 0 || !isQuiet)
    console.log(
      `${isEnding ? "ending" : "to end with --kill:"} ${chosen.length} of ${found.length} test processes`,
    );
  if (!isEnding) return 0;

  for (const { pid } of chosen) signal(pid, "SIGTERM");
  for (let wait = 0; wait < 20 && chosen.some(({ pid }) => pidAlive(pid)); wait++) await Bun.sleep(50);
  // Another process can have the number by now: only one that is still the same is made to end.
  const left = running();
  for (const { pid, command } of chosen)
    if (left.some((it) => it.pid === pid && it.command === command)) signal(pid, "SIGKILL");

  if (!isPruning) return 0;
  if (!all && run === undefined) {
    console.error("test:clean: files are only removed with --run=<name> or --all");
    return 2;
  }
  let removed = 0;
  for (const root of new Set(await Promise.all(roots.map((it) => realpath(it).catch(() => it)))))
    for (const name of await readdir(root).catch((): string[] => [])) {
      if (!name.startsWith("corvi-") || !mayRemove({ all, run }, runOfEntry(name))) continue;
      const isRemoved = await rm(join(root, name), { recursive: true, force: true }).then(
        () => true,
        () => false,
      );
      if (isRemoved) removed += 1;
    }
  if (removed > 0) console.log(`removed ${removed} folders and files of tests`);
  return 0;
};

if (import.meta.main) process.exit(await main());
