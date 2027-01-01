/**
 * Measures how long Corvi takes to open, and how much memory it has then (Linux): `bun run measure`.
 *
 *   bun run measure                          # builds this checkout, and measures that
 *   bun run measure --app <folder>           # the programs in a folder, such as those of another version, in the same way
 *   bun run measure --picture /tmp/last.png  # and keep the last picture, to see what was measured
 *
 * What is measured:
 *
 * - The time is from the start of the window's program, which starts its server itself, until the first picture after which the
 *   window stays as it is: the changes are in the column then. A difference in less than 0.4% of the points does not count, so the
 *   very end of the animation is left out. Pictures are taken one after the other, about 30 ms apart, and the time is when one is there.
 * - The memory is that of the window and the server together, when the window has been looked at for five seconds. It is their PSS: what
 *   programs share, such as libraries, counts in part for each.
 * - Corvi runs on a desktop that nobody sees, of 1400 by 900 points, in a home folder of its own that has no accounts and made-up
 *   work: 289 changes, of which 10 are open. Nothing of yours is used, and another number of changes would give other figures.
 * - It is started five times in each of three ways, and the middle value is the figure:
 *   - a first start: `~/.cache` is empty, where the driver of the graphics card keeps what it made of the window's programs for it;
 *   - a later start, as on any day;
 *   - a later start with the opening animation, as Corvi comes. The other two are without, which shows the changes at once.
 *
 * The figures are of one computer, and of what else that does: leave it alone meanwhile, and give them with their date. Before each
 * start it looks how much others are doing. With more than one or two threads busy the times are too long: measure again later.
 * The figures to compare with are in docs/principles/decisions/corvi-in-blood.decision.md. It needs `sway` and `grim`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { followServerUrl } from "@corvi/test-support/server";

import {
  ended,
  HEIGHT,
  requireDesktop,
  rest,
  stopOnSignals,
  stopping,
  WIDTH,
  withDesktop,
} from "./desktop.ts";
import { buildParts, placeParts } from "./parts.ts";
import { type Look, middleOf, settledAt } from "./settling.ts";

const USAGE = "usage: bun run measure [--app <folder>] [--picture <file.png>]";
const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

const CHANGES = 289;
const OPEN = 10;
/** An odd number, so that one of them is the middle. */
const STARTS = 5;
const WATCHED_MS = 5000;
/** A picture is made this many times smaller both ways before it is kept: a start has over a hundred of them. */
const SMALLER = 5;

interface Way {
  readonly name: string;
  readonly isFirst: boolean;
  readonly hasAnimation: boolean;
}

/** In this order, so that a later start finds the cache that the first ones filled. */
const WAYS: readonly Way[] = [
  { name: "first start", isFirst: true, hasAnimation: false },
  { name: "later start", isFirst: false, hasAnimation: false },
  { name: "later start, with the animation", isFirst: false, hasAnimation: true },
];

interface Opening {
  readonly ms: number;
  /** In MB, by the name of the program. */
  readonly memory: ReadonlyMap<string, number>;
}

/** What is measured: the folder with its programs, and the home folder that it has. */
interface Measured {
  readonly app: string;
  readonly home: string;
}

const argumentsOf = (
  given: readonly string[],
): { readonly app: string | undefined; readonly picture: string | undefined } => {
  const named = new Map<string, string>();
  for (let at = 0; at < given.length; at += 2) {
    const [flag, value] = [given[at]!, given[at + 1]];
    if (!["--app", "--picture"].includes(flag) || value === undefined || value.startsWith("--"))
      throw new Error(USAGE);
    named.set(flag, resolve(value));
  }
  return { app: named.get("--app"), picture: named.get("--picture") };
};

/** Only what a program cannot do without: the variables of whoever measures would lead to their own Corvi. */
const environmentIn = (home: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  LANG: process.env.LANG,
  HOME: home,
  SHELL: "/bin/bash",
});

const post = async (url: string, body: object): Promise<void> => {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${url} was refused: ${response.status} ${await response.text()}`);
};

/** Fill the home folder with changes, by asking the server that is measured for them: each version has files of its own. */
const makeChanges = async ({ app, home }: Measured): Promise<void> => {
  const server = Bun.spawn([join(app, "corvi"), "serve"], {
    cwd: home,
    env: { ...environmentIn(home), CORVI_PORT: "0" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    const changes = `${await followServerUrl(server, { timeoutMs: 30_000 })}/api/changes`;
    for (let number = 1; number <= CHANGES; number++) {
      await rest(0);
      const id = `change-${number}`;
      const plan = `# Change ${number}\n\n${"A line of a plan that somebody wrote.\n".repeat(40)}`;
      await post(changes, { id, title: `Made-up change ${number}`, state: "Ideation", plan });
      if (number > OPEN) await post(`${changes}/${id}/cancel`, {});
    }
  } finally {
    server.kill();
    await server.exited;
  }
};

/** The processes that have this home folder, which nothing else has. One that ends meanwhile, or is somebody else's, cannot be read. */
const processesIn = async (home: string): Promise<readonly number[]> => {
  const all = (await readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(Number);
  const isOurs = async (pid: number): Promise<boolean> =>
    (await readFile(`/proc/${pid}/environ`, "latin1").catch(() => "")).split("\0").includes(`HOME=${home}`);
  const ours = await Promise.all(all.map(isOurs));
  return all.filter((_, at) => ours[at]);
};

/** One that ended since it was listed, such as a helper of the server, has none any more. */
const memoryOf = async (pids: readonly number[]): Promise<ReadonlyMap<string, number>> => {
  const memory = new Map<string, number>();
  for (const pid of pids) {
    const name = (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
    const shares = /^Pss:\s+(\d+) kB/m.exec(
      await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => ""),
    )?.[1];
    if (name === "" || shares === undefined) continue;
    memory.set(name, (memory.get(name) ?? 0) + Number(shares) / 1024);
  }
  return memory;
};

const pictureOf = (env: NodeJS.ProcessEnv): Uint8Array => {
  // `grim` can make it smaller too, but takes five times as long for that.
  const { stdout, stderr, error } = spawnSync("grim", ["-t", "ppm", "-"], { env, maxBuffer: 1 << 25 });
  const points = WIDTH * HEIGHT * 3;
  if (error !== undefined || stdout.length < points)
    throw new Error(`no picture: ${error?.message ?? stderr.toString()}`);
  const whole = stdout.subarray(stdout.length - points);
  const small = new Uint8Array(points / SMALLER ** 2);
  let to = 0;
  for (let y = 0; y < HEIGHT; y += SMALLER)
    for (let x = 0; x < WIDTH; x += SMALLER) {
      const from = (y * WIDTH + x) * 3;
      small.set(whole.subarray(from, from + 3), to);
      to += 3;
    }
  return small;
};

const askToEnd = (pid: number): void => {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    // It ended by itself meanwhile.
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

/** How long a server may take to end after its window, and then after it was asked to. */
const ENDS_WITHIN_MS = 10_000;

/** Wait until these have ended. The next start would use a server that is still there. One whose window failed is asked to end, since
 * nobody else does that. Not with `rest`: this has to be waited for also when this program was asked to stop. */
const allGone = async (left: () => Promise<readonly number[]>): Promise<void> => {
  for (const isLastTime of [false, true]) {
    const end = Date.now() + ENDS_WITHIN_MS;
    while (Date.now() < end) {
      if ((await left()).length === 0) return;
      await Bun.sleep(20);
    }
    const pids = await left();
    if (isLastTime && pids.length > 0) throw new Error(`these do not end: ${pids.join(", ")}`);
    for (const pid of pids) askToEnd(pid);
  }
};

/** Open Corvi once, look at it, and end it. */
const open = async (
  { app, home }: Measured,
  way: Way,
  env: NodeJS.ProcessEnv,
  picture: string | undefined,
): Promise<Opening> => {
  const remembered = join(home, ".local/state/corvi/corvi-window");
  await mkdir(remembered, { recursive: true });
  await writeFile(join(remembered, "window.json"), way.hasAnimation ? "{}" : '{"opening_ms":0}');
  if (way.isFirst) await rm(join(home, ".cache"), { recursive: true, force: true });
  const others = new Set(await processesIn(home));
  const ours = async (): Promise<readonly number[]> =>
    (await processesIn(home)).filter((pid) => !others.has(pid));
  const empty = pictureOf(env);
  const began = performance.now();
  const since = (): number => performance.now() - began;
  const window = spawn(join(app, "corvi-window"), [], { env, stdio: ["ignore", "ignore", "inherit"] });
  const failed = new Promise<never>((_, fail) => window.once("error", fail));
  // It is waited for only between two pictures, and can fail before the first.
  failed.catch(() => undefined);
  try {
    const looks: Look[] = [];
    while (since() < WATCHED_MS) {
      const seen = pictureOf(env);
      looks.push({ ms: since(), picture: seen });
      await Promise.race([rest(5), failed]);
    }
    const memory = await memoryOf(await ours());
    for (const name of ["corvi-window", "corvi"])
      if (!memory.has(name)) throw new Error(`${name} did not run any more`);
    const settled = settledAt(empty, looks);
    if ("why" in settled) throw new Error(settled.why);
    if (picture !== undefined) spawnSync("grim", [picture], { env, stdio: "inherit" });
    return { ms: settled.ms, memory };
  } finally {
    await ended(window);
    await allGone(ours);
  }
};

/** How many threads of the processor are busy, while nothing that is measured runs. */
const busyNow = async (): Promise<number> => {
  const timesNow = (): { readonly idle: number; readonly all: number } => {
    const times = cpus().map((thread) => thread.times);
    const idle = times.reduce((sum, one) => sum + one.idle, 0);
    return { idle, all: idle + times.reduce((sum, one) => sum + one.user + one.nice + one.sys + one.irq, 0) };
  };
  const before = timesNow();
  await rest(500);
  const after = timesNow();
  return (1 - (after.idle - before.idle) / (after.all - before.all)) * cpus().length;
};

const seconds = (ms: number): string => (ms / 1000).toFixed(2);

const totalOf = ({ memory }: Opening): number => [...memory.values()].reduce((sum, one) => sum + one, 0);

const report = (way: Way, openings: readonly Opening[]): string => {
  const times = openings.map(({ ms }) => ms);
  const totals = openings.map(totalOf);
  const parts = [...openings[0]!.memory.keys()].map(
    (name) => `${name} ${Math.round(middleOf(openings.map(({ memory }) => memory.get(name) ?? 0)))}`,
  );
  return [
    `${way.name}:`.padEnd(34),
    `${seconds(middleOf(times))} s (${seconds(Math.min(...times))} to ${seconds(Math.max(...times))})`.padEnd(
      26,
    ),
    `${Math.round(middleOf(totals))} MB (${parts.join(", ")})`,
  ].join("");
};

/** Put the programs in `folder`, without the file that says which checkout they are of: the window starts its server in that
 * checkout, and the server fetches there, to look for updates. */
const placeAlone = async (app: string | undefined, folder: string): Promise<void> => {
  if (app === undefined) await placeParts(await buildParts(), folder);
  // What a link leads to is copied too: the file that is removed here would otherwise be the original's.
  else await cp(app, folder, { recursive: true, dereference: true });
  await rm(join(folder, "checkout"), { force: true });
};

/** Which Corvi it is: the commit, and whether the checkout has more than that. */
const versionHere = (): string => {
  const git = (...args: readonly string[]): string =>
    spawnSync("git", [...args], { cwd: CHECKOUT, encoding: "utf8" }).stdout.trim();
  return `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") === "" ? "" : ", and what is not committed"}`;
};

const main = async (given: readonly string[]): Promise<void> => {
  const { app, picture } = argumentsOf(given);
  requireDesktop();
  for (const program of app === undefined ? [] : ["corvi-window", "corvi"])
    if (!existsSync(join(app!, program))) throw new Error(`${app} has no ${program}`);
  const version = app ?? versionHere();
  stopOnSignals();
  const folder = await mkdtemp(join(tmpdir(), "measured-"));
  try {
    const measured = { app: join(folder, "app"), home: join(folder, "home") };
    const { home } = measured;
    await mkdir(home);
    await placeAlone(app, measured.app);
    await makeChanges(measured);
    let busy = 0;
    const lines = await withDesktop(environmentIn(home), async ({ env }) => {
      const all: string[] = [];
      for (const way of WAYS) {
        const openings: Opening[] = [];
        for (let start = 1; start <= STARTS; start++) {
          console.error(`${way.name}, ${start} of ${STARTS}`);
          busy = Math.max(busy, await busyNow());
          openings.push(await open(measured, way, env, picture));
        }
        all.push(report(way, openings));
      }
      return all;
    });
    console.log(`Corvi ${version}, on ${new Date().toISOString().slice(0, 10)}`);
    console.log(
      `${cpus()[0]?.model ?? "an unknown processor"}, of whose ${cpus().length} threads others kept up to ${busy.toFixed(1)} busy`,
    );
    console.log(
      `${CHANGES} changes, ${OPEN} of them open; the middle of ${STARTS} starts (lowest to highest)\n`,
    );
    for (const line of lines) console.log(line);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

await main(process.argv.slice(2)).catch((thrown: unknown) => {
  // A signal to all of them can end `grim` or the server first, and then it fails on that.
  const failure: unknown = stopping.signal.aborted ? stopping.signal.reason : thrown;
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
