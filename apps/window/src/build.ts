/**
 * Builds Corvi's window in Blood (`app/`).
 *
 *   bun run app:run                                  # build all of Corvi, and open it without installing it
 *   bun run app:run --server http://127.0.0.1:43117  # only the window, on the Corvi that runs there
 *   bun run app:run --drawn --screen settings --look raven
 *                                                    # over made-up data, on a screen and in a theme; no server
 *   bun run app:try                          # the window on a sandbox server: beside the Corvi you use, sharing nothing
 *   bun run app:try --drawn                  # the same over made-up data: every page has something in it, and no server
 *   bun run app:try --far [<commit>]         # with a second server, as another computer has: also an older Corvi
 *   bun run app:try --build                  # only build what it needs
 *   bun apps/window/src/build.ts              # only build it, in apps/window/out
 *   bun apps/window/src/build.ts --check      # its types and lints instead, which need no Clang
 *   bun apps/window/src/build.ts --test       # its types and its tests, some of them against a real server
 *   bun run test:window                       # its types, lints and tests
 *   bun run test:window "a real server" clipboard --show-output
 *                                                    # its types, and the tests with one of these in their name;
 *                                                    # what follows from the first flag on goes to `blood test`
 *   bun apps/window/src/build.ts --shots <dir> [names…] [--look <theme>] [--size <width>x<height>]
 *                                                    # a picture of every screen, or of those with one of these in
 *                                                    # their name, without a window
 *
 * `@corvi/blood` finds or downloads the compiler. Clang has to be there, and on Linux a Vulkan driver and
 * the development files of Wayland, XCB, xkbcommon, FreeType, HarfBuzz, Fontconfig and libcurl.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Refusal, runBlood } from "@corvi/blood/node/blood";
import { buildCorvi } from "@corvi/server/node/beside";
import { hostUnbuilt } from "@corvi/terminal-host/node/host-client";
import { buildParts, placeParts, WINDOW } from "./parts.ts";
import { branchTried, farIn, SANDBOX, TO_TRY, triedOn, withSandbox } from "./server.ts";
import { APP, buildWindow, fetchPackages, requireClang } from "./window-program.ts";

/** The window's packages, seen from the app's. Left out, a command takes the server's packages
 * too, and those need libraries that the window does not. */
const OURS = "..";
/** All of Corvi, as an installed one has it. */
const TOGETHER = fileURLToPath(new URL("../out/app", import.meta.url));

const checkTypes = async (): Promise<void> => {
  await fetchPackages();
  await runBlood(["check", OURS], { cwd: APP });
};

const check = async (): Promise<void> => {
  await checkTypes();
  await runBlood(["lint", OURS], { cwd: APP });
};

/** Runs a command on a bus of its own, whose address the tray's test gets under a name that no desktop sets: on the bus of
 * whoever runs the tests it would take the place of their bar. */
const ON_A_BUS = [
  ...["dbus-run-session", "--", "sh", "-c"],
  ...['BLOOD_CORVI_BUS="$DBUS_SESSION_BUS_ADDRESS" exec "$@"', "sh"],
];

/** Which tests: the ones with one of these names in theirs, or all, and what else is said to `blood test`. */
const chosen = (
  args: readonly string[],
): { readonly names: readonly string[]; readonly flags: readonly string[] } => {
  const at = args.findIndex((arg) => arg.startsWith("-"));
  return at === -1 ? { names: args, flags: [] } : { names: args.slice(0, at), flags: args.slice(at) };
};

const test = async (args: readonly string[]): Promise<void> => {
  const { names, flags } = chosen(args);
  requireClang();
  // First, since `blood test` does not end in minutes on code that is refused, and says nothing. With a name it even passes, when
  // that test does not reach what is refused.
  await checkTypes();
  const unbuilt = hostUnbuilt();
  const hasBus = Bun.which("dbus-run-session") !== null;
  // macOS has no such tray.
  if (!hasBus && process.platform === "linux")
    console.error("the test of the tray is skipped: dbus-run-session is missing");
  const inside = hasBus ? ON_A_BUS : [];
  const withoutBus = hasBus ? [] : ["bus"];
  const leaving = (tags: readonly string[]): readonly string[] =>
    tags.length === 0 ? [] : ["--skip-tag", tags.join(",")];
  if (unbuilt !== undefined) console.error(`the tests against a real server are skipped: ${unbuilt}`);
  const left = leaving(unbuilt === undefined ? withoutBus : ["server", ...withoutBus]);
  // One by one: beside a name that some test has, Blood passes over one that none has.
  for (const name of names)
    await runBlood(["test", OURS, "-k", name, ...left, "--list"], { cwd: APP, quiet: true });
  const command = ["test", OURS, ...names.flatMap((name) => ["-k", name]), ...left, ...flags];
  if (unbuilt === undefined)
    return withSandbox(
      ({ url, root, change, pane }) =>
        runBlood(command, {
          cwd: APP,
          inside,
          env: {
            ...process.env,
            BLOOD_CORVI_URL: url,
            BLOOD_CORVI_CHANGE: change,
            BLOOD_CORVI_PANE: pane,
            BLOOD_CORVI_ROOT: root,
            BLOOD_CORVI_SANDBOX: SANDBOX,
          },
        }),
      { far: ["--far"] },
    );
  return runBlood(command, { cwd: APP, inside });
};

/** All that says whether the window is right. The lints take longer than a few tests, so with names they are left out. */
const verify = async (args: readonly string[]): Promise<void> => {
  if (chosen(args).names.length === 0) await check();
  return test(args);
};

/** Start the window and wait for it to end. */
const start = async (program: string, args: readonly string[]): Promise<void> => {
  const child = spawn(program, args, { stdio: "inherit" });
  let isEnding = false;
  const end = (): void => {
    isEnding = true;
    child.kill();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, end);
  const code = await new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.off(signal, end);
  if (code !== 0 && !isEnding) throw new Refusal(`the app ended with ${code}`);
};

const shots = async (directory: string, given: readonly string[]): Promise<void> => {
  const firstFlag = given.findIndex((one) => one.startsWith("--"));
  const names = firstFlag < 0 ? given : given.slice(0, firstFlag);
  const flags = given.slice(names.length);
  const listed = spawnSync(WINDOW, ["--list"], { encoding: "utf8" });
  const all = listed.stdout.split("\n").filter((name) => name !== "");
  if (all.length === 0) throw new Refusal(`the app names no screens: ${listed.stderr}`);
  const unknown = names.filter((name) => !all.some((screen) => screen.includes(name)));
  if (unknown.length > 0) throw new Refusal(`no screen has this in its name: ${unknown.join(", ")}`);
  const screens =
    names.length === 0 ? all : all.filter((screen) => names.some((name) => screen.includes(name)));
  await mkdir(directory, { recursive: true });
  for (const screen of screens) {
    const picture = join(directory, `${screen}.png`);
    await start(WINDOW, [...flags, "--screen", screen, "--headless-render", picture, "--frames", "3"]);
  }
  console.error(`${screens.length} screens in ${directory}`);
};

/** Open the window of this checkout beside a Corvi that is used, until it is closed. Its server and all that this has
 * go with it. */
const tryOut = async (given: readonly string[]): Promise<void> => {
  const { far, rest: args } = farIn(given);
  const isDrawn = args.includes("--drawn");
  if (args.includes("--server")) throw new Refusal("--try has a server of its own: use --run for another");
  if (isDrawn && far.length > 0) throw new Refusal("--far is about servers, and --drawn has none");
  await buildWindow(WINDOW);
  if (args.includes("--build")) return buildCorvi();
  if (isDrawn) return start(WINDOW, [...args, "--trying", branchTried()]);
  return withSandbox((sandbox) => start(WINDOW, [...args, ...triedOn(sandbox)]), { agents: TO_TRY, far });
};

const main = async ([mode, ...rest]: readonly string[]): Promise<void> => {
  if (mode === "--check") return check();
  if (mode === "--test") return test(rest);
  if (mode === "--verify") return verify(rest);
  if (mode === "--try") return tryOut(rest);
  // Without a server to start, the window is all there is to build.
  if (mode === "--run" && !rest.includes("--drawn") && !rest.includes("--server")) {
    await placeParts(await buildParts(), TOGETHER);
    return start(join(TOGETHER, basename(WINDOW)), rest);
  }
  if (mode !== undefined && mode !== "--run" && mode !== "--shots") throw new Refusal(`unknown flag ${mode}`);
  await buildWindow(WINDOW);
  if (mode === "--run") return start(WINDOW, rest);
  if (mode !== "--shots") return;
  const [directory, ...others] = rest;
  if (directory === undefined) throw new Refusal("--shots wants a directory");
  return shots(resolve(directory), others);
};

await main(process.argv.slice(2)).catch((failure: unknown) => {
  console.error(
    failure instanceof Refusal ? `the Blood window cannot be built or shown: ${failure.message}` : failure,
  );
  process.exitCode = 1;
});
