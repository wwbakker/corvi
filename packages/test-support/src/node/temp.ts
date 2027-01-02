/** The temp base, the run token and its pid-file, and the directory naming shared by every test,
 * so one run's leftover is attributable to it wherever it is written. `scripts/clean-test.ts` reads
 * the same token and pid-file to tell one run from another and a live run from a crashed one (its
 * module comment is the full story).
 *
 * A run's tree puts the terminal host's unix socket at
 * `<base>/corvi-<token>-<label>-XXXXXX/state/corvi/host.sock`. macOS caps a socket path at 104
 * bytes; its per-user `$TMPDIR` walks the wrapper's root over that budget, so the base is `/tmp`
 * there and `tmpdir()` elsewhere (already short).
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const testTempBaseFor = (platform: NodeJS.Platform, temp: string): string =>
  platform === "darwin" ? "/tmp" : temp;

export const testTempBase = (): string => testTempBaseFor(process.platform, tmpdir());

/** A token-named temp directory under the base. */
export const testTempDir = (label: string): Promise<string> =>
  mkdtemp(join(testTempBase(), `corvi-${testRun()}-${label}-`));

/** A run token: two base36 words joined by a dot. The dot is what makes it recognisable in a
 * path that also carries a human label, and what keeps `corvi-term-abc` (label `term`) from being
 * read as run `term`. The cleaner's parsers match it as a prefix of a longer path or command line. */
export const RUN_TOKEN_PATTERN = "[0-9a-z]+\\.[0-9a-z]+";

/** Whether a string is a run token in full. `testRun` refuses a hand-set `CORVI_TEST_RUN` that is
 * not one, since the cleaner would otherwise leave that run's servers behind as unattributable. */
export const isRunToken = (value: string): boolean => new RegExp(`^${RUN_TOKEN_PATTERN}$`).test(value);

/** Whether a pid is still running. `process.kill(pid, 0)` throws `ESRCH` when the process is gone
 * and `EPERM` when it exists but belongs to another user — so anything but `ESRCH` is alive.
 * Reading a foreign run as gone would put its servers in the cleaner's "chosen" verdict. */
export const pidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/** Where a run writes its liveness: `<test temp base>/corvi-<token>.pid`. The token names all of
 * a run's temp dirs, so one file answers for all of them. */
export const runPidPath = (root: string, token: string): string => join(root, `corvi-${token}.pid`);

/** Make `<base>/corvi-<token>.pid` name this run, or leave the file when it already names a live
 * one. The file lives in a shared temp base and the token is not unique — a caller may export a
 * token a crashed run used — so a stale file naming a dead pid is claimed, or the default purge
 * would read this live run as gone and end its servers.
 *
 * Only ever created with "wx": a symlink planted at the path is never written through. An existing
 * entry that is not a regular file is left untouched; a regular file is read without following a
 * link (`O_NOFOLLOW`), left alone when its pid is alive, and removed before a fresh "wx" claim
 * when it is dead (the sticky bit lets us remove only a file of our own — exactly that case).
 * Anything that fails leaves the file as it was: a stale liveness guess, never a lost one. */
export const claimRunPidFile = (base: string, token: string, pid: number): void => {
  const path = runPidPath(base, token);
  const write = (): boolean => {
    try {
      writeFileSync(path, String(pid), { flag: "wx" });
      return true;
    } catch {
      return false; // someone else's file, or a directory in the way
    }
  };
  if (write()) return;

  let fd: number | undefined;
  try {
    // The lstat check refuses a link, a fifo or a directory without following it. O_NOFOLLOW
    // closes the symlink window that opens before the read; O_NONBLOCK keeps a fifo swapped in
    // between from blocking this O_RDONLY open — it returns at once and fstat rejects it.
    if (!lstatSync(path).isFile()) return;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    fd = openSync(path, flags);
    if (!fstatSync(fd).isFile()) return;
    const existing = Number(readFileSync(fd, "utf8").trim());
    if (pidAlive(existing)) return;
  } catch {
    return; // unreadable or unclaimable: leave it
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  try {
    unlinkSync(path);
  } catch {
    return; // the sticky bit says someone else owns it: leave it
  }
  write();
};

/** The run whose pid-file this process last claimed. */
let announced: string | undefined;

/** The token that names this run. The suite's own script sets `CORVI_TEST_RUN`; a lone
 * `bun test <file>` gets one from its pid and the clock. It is written into every temp dir's name
 * and into `<test temp base>/corvi-<token>.pid`, which is what lets the cleaner tell one run's
 * resources from another's, and a live run from a crashed one.
 *
 * The pid-file is claimed once per process and token: the wrapper's pid is left in place while it lives, a
 * file naming a dead pid is taken over. A lone `bun test` has no wrapper, so its own pid stands in
 * — under `--parallel`, the first *worker's* pid, and that worker is gone before the run is. */
export const testRun = (): string => {
  const fromEnv = process.env.CORVI_TEST_RUN;
  // A hand-set token the cleaner cannot read would leave this run's servers and hosts behind as
  // unattributable (`--all`-only). Refuse it here, before anything starts, rather than leak them.
  if (fromEnv !== undefined && fromEnv !== "" && !isRunToken(fromEnv)) {
    throw new Error(
      `CORVI_TEST_RUN=${fromEnv} is not a run token: scripts/clean-test.ts reads tokens as ` +
        "<base36>.<base36> (two lowercase words joined by a dot, what `date +%s.$$` produces). " +
        "Leave it unset for a lone test file, or run the suite with `bun run test`.",
    );
  }
  const token =
    fromEnv !== undefined && fromEnv !== ""
      ? fromEnv
      : `${Date.now().toString(36)}.${process.pid.toString(36)}`;
  process.env.CORVI_TEST_RUN = token;
  if (announced !== token) {
    announced = token;
    claimRunPidFile(testTempBase(), token, process.pid);
  }
  return token;
};
