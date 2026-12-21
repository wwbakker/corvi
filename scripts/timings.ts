/**
 * Keeps the per-file test durations fresh. `--shard` balances by them (scripts/test-run.ts), and
 * a file with no time counts as the median, so a stale file only unbalances the shards.
 *
 *   bun scripts/timings.ts merge <into.json> <measured.json>...  # overlay recordings onto <into>
 *   bun scripts/timings.ts refresh [mode] [runner arguments...]  # run the suite (default `all`), record, merge
 *   bun scripts/timings.ts pull                                  # CI's newest merged timings from main
 *
 * `bun run timings` is `refresh`, and `bun run timings:pull` is `pull`. Both write
 * `scripts/timings.json`.
 *
 * CI keeps its own copy and does not commit. On a push to main every test job runs with
 * `--record-timings` and uploads what it measured. The `timings` job merges those recordings onto
 * the previous copy from the Actions cache and saves the result back to the cache. It also
 * uploads the result as the `timings` artifact, which `pull` fetches. A pull request's e2e shards
 * balance by that cached copy. The committed `scripts/timings.json` is the fallback when the cache
 * is empty, and the copy local runs read.
 *
 * A merge keeps the base's time for every file not measured. It takes a recording's time for
 * every file measured, the later recording winning when two measured the same file. It drops
 * files that are no longer test files, and writes the slowest first. The pure parts are pinned in
 * tests/integration/scripts/timings.test.ts.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverTestFiles } from "./test-run.ts";

export type Durations = Readonly<Record<string, number>>;

const COMMITTED = "scripts/timings.json";

/** The durations in a timings file's text (`{ "version": 1, "files": { <file>: <ms> } }`).
 * Anything unreadable is empty, and an entry that is not a positive, finite time is dropped. Both
 * mean the same thing to `--shard`: no time. */
export const parseTimings = (text: string): Durations => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  const files =
    typeof parsed === "object" && parsed !== null ? (parsed as { files?: unknown }).files : undefined;
  if (typeof files !== "object" || files === null || Array.isArray(files)) return {};
  return Object.fromEntries(
    Object.entries(files as Record<string, unknown>).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
    ),
  );
};

/** The base with every recording laid over it in order, keeping only the files `isTestFile`
 * accepts. */
export const mergeTimings = (
  base: Durations,
  recordings: readonly Durations[],
  isTestFile: (file: string) => boolean,
): Durations =>
  Object.fromEntries(
    Object.entries(Object.assign({}, base, ...recordings) as Record<string, number>).filter(([file]) =>
      isTestFile(file),
    ),
  );

/** The file's text: whole milliseconds, slowest first and then by name, so a refresh's diff shows
 * what moved. */
export const formatTimings = (durations: Durations): string => {
  const files = Object.entries(durations)
    .map(([file, ms]): [string, number] => [file, Math.max(1, Math.round(ms))])
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
  return `${JSON.stringify({ version: 1, files: Object.fromEntries(files) }, null, 2)}\n`;
};

const readTimings = (path: string): Durations =>
  existsSync(path) ? parseTimings(readFileSync(path, "utf8")) : {};

/** Overlay the recordings on `into` and write it back. A missing recording is skipped: a job that
 * failed uploads none, which leaves its files' old times in place. */
const merge = (into: string, recordings: readonly string[]): number => {
  const tests = new Set(discoverTestFiles());
  const present = recordings.filter((path) => existsSync(path));
  for (const path of recordings) if (!present.includes(path)) console.error(`timings: no ${path}, skipped`);
  const recorded = present.map(readTimings);
  const merged = mergeTimings(readTimings(into), recorded, (file) => tests.has(file));
  writeFileSync(into, formatTimings(merged));
  const measured = new Set(recorded.flatMap(Object.keys).filter((file) => tests.has(file)));
  const missing = [...tests].filter((file) => merged[file] === undefined).length;
  console.error(
    `timings: ${into} has ${Object.keys(merged).length} of ${tests.size} test files ` +
      `(${measured.size} measured now, ${missing} without a time)`,
  );
  return 0;
};

/** Run the suite (or a mode of it) recording its durations, and merge them into the committed
 * file. A failed run is not merged: its times include the timeouts that failed it. */
const refresh = (args: readonly string[]): number => {
  const dir = mkdtempSync(join(tmpdir(), "timings-"));
  try {
    const recording = join(dir, "timings.json");
    const runner = join(import.meta.dir, "test-run.ts");
    const mode = args[0] === undefined || args[0].startsWith("-") ? ["all"] : [];
    const run = spawnSync("bun", [runner, ...mode, ...args, `--record-timings=${recording}`], {
      stdio: "inherit",
    });
    if (run.status !== 0) {
      console.error(`timings: the run failed (exit ${run.status ?? run.signal}); ${COMMITTED} is unchanged`);
      return run.status ?? 1;
    }
    return merge(COMMITTED, [recording]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const gh = (
  args: readonly string[],
): { readonly ok: boolean; readonly out: string; readonly err: string } => {
  const result = spawnSync("gh", [...args], { encoding: "utf8" });
  if (result.error !== undefined) return { ok: false, out: "", err: result.error.message };
  return { ok: result.status === 0, out: result.stdout, err: result.stderr.trim() };
};

/** Merge the `timings` artifact of the newest main CI run that has one into the committed file. A
 * run whose tests failed may still have it: the `timings` job merges whatever its jobs recorded. */
const pull = (): number => {
  const runs = gh([
    "run",
    "list",
    "--workflow=ci.yml",
    "--branch=main",
    "--event=push",
    "--status=completed",
    "--limit=10",
    "--json=databaseId",
    "--jq=.[].databaseId",
  ]);
  if (!runs.ok) {
    console.error(`timings: gh run list failed: ${runs.err}`);
    return 1;
  }
  for (const id of runs.out.split("\n").filter((line) => line.length > 0)) {
    const dir = mkdtempSync(join(tmpdir(), "timings-"));
    try {
      if (!gh(["run", "download", id, "--name=timings", `--dir=${dir}`]).ok) continue;
      const file = readdirSync(dir).find((name) => name.endsWith(".json"));
      if (file === undefined) continue;
      console.error(`timings: from CI run ${id}`);
      return merge(COMMITTED, [join(dir, file)]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.error("timings: none of the last 10 main CI runs has a timings artifact");
  return 1;
};

const USAGE =
  "usage: scripts/timings.ts merge <into.json> <measured.json>... | refresh [mode] [runner arguments...] | pull";

const main = (args: readonly string[]): number => {
  switch (args[0]) {
    case "merge": {
      const [into, ...recordings] = args.slice(1);
      if (into === undefined) break;
      return merge(into, recordings);
    }
    case "refresh":
      return refresh(args.slice(1));
    case "pull":
      if (args.length === 1) return pull();
      break;
  }
  console.error(USAGE);
  return 2;
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
