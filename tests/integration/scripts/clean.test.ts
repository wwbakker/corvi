import { test, expect } from "bun:test";
import { join } from "node:path";
import {
  coversRun,
  coversUnnamed,
  isHostCommand,
  isTestCommand,
  mayRemovePaths,
  tokenFromPath,
  tokenFromPidFile,
  tokenOf,
} from "../../../scripts/clean-test.ts";
import { discoverTestFiles } from "../../../scripts/test-run.ts";

/**
 * `bun run test:clean` decides by command line and path alone, because that is all a process
 * shows — and because getting it wrong once killed the app's server and a user's session with
 * four windows. These are the shapes it must never confuse.
 */

test("a test server names itself; the app's and a dev server do not", () => {
  expect(isTestCommand("node apps/server/src/server.ts --corvi-test-run")).toBe(true);
  expect(isTestCommand("bun apps/server/src/server.ts --corvi-test-run=1a2b.3c4d")).toBe(true);
  expect(isTestCommand("node apps/server/src/server.ts")).toBe(false);
  expect(isTestCommand("bun apps/server/src/server.ts")).toBe(false);
  expect(isTestCommand("electron apps/server/src/server.ts")).toBe(false);
  expect(isTestCommand("/opt/corvi/dist/electron apps/server/src/server.ts")).toBe(false);
});

test("a run is named by the token its resources carry", () => {
  expect(tokenOf("node apps/server/src/server.ts --corvi-test-run=1a2b.3c4d")).toBe("1a2b.3c4d");
  expect(tokenFromPath("/private/var/folders/tp/xyz/T/corvi-1a2b.3c4d-term-abc")).toBe("1a2b.3c4d");
  // A resource with no token is one this tool cannot attribute to a run: an old run, or the
  // app's own. It is listed, and only --all ends it.
  expect(tokenOf("node apps/server/src/server.ts --corvi-test-run")).toBeUndefined();
  expect(tokenOf("node apps/server/src/server.ts")).toBeUndefined();
  expect(tokenFromPath("/var/folders/tp/xyz/T/corvi-term-abc/changes/PROJ")).toBeUndefined();
});

test("a label that looks like a token is not one: the dot is the tell", () => {
  expect(tokenFromPath("/var/folders/tp/xyz/T/corvi-term-abc/changes/PROJ")).toBeUndefined();
  expect(tokenFromPath("/var/folders/tp/xyz/T/corvi-abc.def-term-x/changes/PROJ")).toBe("abc.def");
});

test("a pid-file names its run; the path parser leaves pid-files to it", () => {
  // `tokenFromPath` reads run directories, where the token is followed by `-` or `/`; a pid-file
  // name ends the token in `.pid`, so only `tokenFromPidFile` reads it.
  expect(tokenFromPidFile("corvi-1a2b.3c4d.pid")).toBe("1a2b.3c4d");
  expect(tokenFromPidFile("corvi-abc.def.pid")).toBe("abc.def");
  expect(tokenFromPidFile("corvi-term-abc.pid")).toBeUndefined();
  expect(tokenFromPidFile("corvi-1a2b.3c4d")).toBeUndefined();
  expect(tokenFromPath("corvi-1a2b.3c4d.pid")).toBeUndefined();
  expect(tokenFromPath("/var/folders/tp/xyz/T/corvi-1a2b.3c4d.pid")).toBeUndefined();
  expect(tokenFromPath("/var/folders/tp/xyz/T/corvi-1a2b.3c4d-term-abc")).toBe("1a2b.3c4d");
});

test("a token is read out of a command line only up to its end", () => {
  // The command parser reads a token out of a longer line, but only up to its end: `abc.defG` is
  // not run `abc.def`, so its resources stay unattributed rather than being ended for the wrong
  // run. `testRun()` (@corvi/test-support/temp) refuses such a token before it can name anything.
  expect(tokenOf("node apps/server/src/server.ts --corvi-test-run=abc.defG")).toBeUndefined();
  expect(tokenOf("node apps/server/src/server.ts --corvi-test-run=abc.def")).toBe("abc.def");
  expect(tokenOf("node apps/server/src/server.ts --corvi-test-run=abc.def --loud")).toBe("abc.def");
});

test("a purge naming its own run takes that run's leftovers and nothing else", () => {
  // Two suites can run at once — several agents on one machine routinely run this suite
  // concurrently. The EXIT trap passes --run=<own>, and its whole contract is "end exactly my
  // run": a neighbour's live fixtures must not look like this run's business, whatever their
  // pid-files briefly say.
  const ownTrap = { all: false, run: "1a2b.3c4d" };
  expect(coversRun(ownTrap, "1a2b.3c4d")).toBe(true); // its own, whatever its pid-file says
  expect(coversRun(ownTrap, "9999.9999")).toBe(false); // a neighbour, gone or not
  expect(coversUnnamed(ownTrap)).toBe(false); // unnamed entries are never its business
  expect(mayRemovePaths(ownTrap)).toBe(true); // --run is explicit, so it may remove
});

test("the default purge removes no paths, even on a quiet machine", () => {
  const byHand = { all: false, run: undefined };
  // A run's liveness is read from one pid-file, and that guess once deleted a live neighbour's
  // fixtures. So the default owns nothing: it leaks rather than guess, quiet or busy.
  expect(coversRun(byHand, "1a2b.3c4d")).toBe(false);
  expect(coversUnnamed(byHand)).toBe(false);
  expect(mayRemovePaths(byHand)).toBe(false);
});

test("--all takes everything, unnamed included", () => {
  const everything = { all: true, run: undefined };
  expect(coversRun(everything, "1a2b.3c4d")).toBe(true);
  expect(coversUnnamed(everything)).toBe(true);
  expect(mayRemovePaths(everything)).toBe(true);
});

/** The server entry point, split so this file's own source never reads as a spawn. */
const SERVER_ENTRY = "apps/server/src/" + "server.ts";

/** Every line of `text` that spawns the test server, marked or not. */
const serverSpawnLines = (text: string): string[] =>
  text.split("\n").filter((line) => line.includes("Bun.spawn") && line.includes(SERVER_ENTRY));

test("the spawn tripwire reads a spawn line, marked or not", () => {
  const spawn = (args: string): string => `Bun.spawn([${args}])`;
  const unmarked = spawn(`"node", "${SERVER_ENTRY}"`);
  const marked = spawn(`"node", "${SERVER_ENTRY}", "--corvi-test-run=t"`);
  expect(serverSpawnLines(unmarked)).toHaveLength(1);
  expect(serverSpawnLines(marked)).toHaveLength(1);
  expect(serverSpawnLines(marked)[0]).toContain("--corvi-test-run");
  expect(serverSpawnLines(unmarked)[0]).not.toContain("--corvi-test-run");
});

test("every test that starts a server marks it for the cleaner", async () => {
  // `bun run test:clean` finds a test server by --corvi-test-run. A new test that spawns one
  // without the marker would leave a process the cleaner reports as the app's and refuses to
  // touch — exactly the blind spot this tool exists to remove.
  // Every test file in the repository, whichever workspace it sits in: the runner's own discovery.
  const root = join(import.meta.dir, "..", "..", "..");
  const files = discoverTestFiles(root);
  // The scan must reach the server tests that start one, wherever they live.
  expect(files).toContain("apps/server/test/subagents.routes.test.ts");
  for (const file of files) {
    const text = await Bun.file(join(root, file)).text();
    const unmarked = serverSpawnLines(text).filter((line) => !line.includes("--corvi-test-run"));
    expect(unmarked, `${file} starts a server without --corvi-test-run`).toEqual([]);
  }
});

test("recognises a terminal host by its entry, wherever the host was started from", () => {
  const socket = "--socket /tmp/corvi-mabc.1x-hub-AbC123/state/corvi/host.sock";
  expect(isHostCommand(`/repo/packages/terminal-host/out/0123456789ab/corvi-terminal-host ${socket}`)).toBe(
    true,
  );
  expect(
    isHostCommand(`/my repos/corvi/packages/terminal-host/out/0123456789ab/corvi-terminal-host ${socket}`),
  ).toBe(true);
  // A host from before it was a program of its own, and from before each move, is still a run's to clean up.
  expect(isHostCommand(`/usr/bin/node /repo/packages/terminal-host/src/node/host/main.ts ${socket}`)).toBe(
    true,
  );
  expect(isHostCommand(`node /repo/packages/workers/src/node/host/main.ts ${socket}`)).toBe(true);
  expect(isHostCommand(`node /repo/packages/terminals/src/node/host/main.ts ${socket}`)).toBe(true);
  expect(isHostCommand(`node /repo/apps/server/src/terminals/host/main.ts ${socket}`)).toBe(true);
  // The server, or something that only names the host, is not one.
  expect(isHostCommand("ls /repo/packages/terminal-host/out/0123456789ab/corvi-terminal-host")).toBe(false);
  expect(isHostCommand("node /repo/apps/server/src/server.ts")).toBe(false);
  expect(isHostCommand("vim /repo/packages/terminal-host/src/node/host/main.ts")).toBe(false);
});
