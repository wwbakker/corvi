/**
 * Builds Corvi's window in Blood (`app/`).
 *
 *   bun run app:run                                  # build all of Corvi, and open it without installing it
 *   bun run app:run --server http://127.0.0.1:43117  # only the window, on the Corvi that runs there
 *   bun run app:run --drawn --screen settings --look raven
 *                                                    # over made-up data, on a screen and in a theme; no server
 *   bun run app:try                          # the window on a sandbox server: beside the Corvi you use, sharing nothing
 *   bun run app:try --drawn                  # the same over made-up data: every page has something in it, and no server
 *   bun run app:try --build                  # only build what it needs
 *   bun apps/window/src/build.ts              # only build it, in apps/window/out
 *   bun apps/window/src/build.ts --check      # its types and lints instead, which need no Clang
 *   bun apps/window/src/build.ts --test       # those, and its tests, some of them against a real server
 *   bun apps/window/src/build.ts --shots <dir> [--look <theme>]
 *                                                    # a picture of every screen, without a window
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
import { withSandbox } from "./server.ts";
import { APP, buildWindow, fetchPackages, requireClang } from "./window-program.ts";

/** The window's packages, seen from the app's. Left out, a command takes the server's packages
 * too, and those need libraries that the window does not. */
const OURS = "..";
/** All of Corvi, as an installed one has it. */
const TOGETHER = fileURLToPath(new URL("../out/app", import.meta.url));

const check = async (): Promise<void> => {
  await fetchPackages();
  for (const verb of ["check", "lint"]) await runBlood([verb, OURS], { cwd: APP });
};

/** Runs a command on a bus of its own, whose address the tray's test gets under a name that no desktop sets: on the bus of
 * whoever runs the tests it would take the place of their bar. */
const ON_A_BUS = [
  ...["dbus-run-session", "--", "sh", "-c"],
  ...['BLOOD_CORVI_BUS="$DBUS_SESSION_BUS_ADDRESS" exec "$@"', "sh"],
];

const test = async (): Promise<void> => {
  requireClang();
  await check();
  const unbuilt = hostUnbuilt();
  const hasBus = Bun.which("dbus-run-session") !== null;
  // macOS has no such tray.
  if (!hasBus && process.platform === "linux")
    console.error("the test of the tray is skipped: dbus-run-session is missing");
  const inside = hasBus ? ON_A_BUS : [];
  const withoutBus = hasBus ? [] : ["bus"];
  const leaving = (tags: readonly string[]): readonly string[] =>
    tags.length === 0 ? [] : ["--skip-tag", tags.join(",")];
  if (unbuilt === undefined)
    return withSandbox(({ url, change, pane }) =>
      runBlood(["test", OURS, ...leaving(withoutBus)], {
        cwd: APP,
        inside,
        env: {
          ...process.env,
          BLOOD_CORVI_URL: url,
          BLOOD_CORVI_CHANGE: change,
          BLOOD_CORVI_PANE: pane,
        },
      }),
    );
  console.error(`the tests against a real server are skipped: ${unbuilt}`);
  return runBlood(["test", OURS, ...leaving(["server", ...withoutBus])], { cwd: APP, inside });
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

const shots = async (directory: string, rest: readonly string[]): Promise<void> => {
  await mkdir(directory, { recursive: true });
  const listed = spawnSync(WINDOW, ["--list"], { encoding: "utf8" });
  const screens = listed.stdout.split("\n").filter((name) => name !== "");
  if (screens.length === 0) throw new Refusal(`the app names no screens: ${listed.stderr}`);
  for (const screen of screens) {
    const picture = join(directory, `${screen}.png`);
    await start(WINDOW, [...rest, "--screen", screen, "--headless-render", picture, "--frames", "3"]);
  }
  console.error(`${screens.length} screens in ${directory}`);
};

/** What is tried, for the window to say: the branch, or the commit when there is none. */
const branchTried = (): string => {
  const git = (...args: readonly string[]): string =>
    (spawnSync("git", [...args], { cwd: APP, encoding: "utf8" }).stdout ?? "").trim();
  return git("branch", "--show-current") || git("rev-parse", "--short", "HEAD") || "a checkout";
};

/** Open the window of this checkout beside a Corvi that is used, until it is closed. Its server and all that this has
 * go with it. */
const tryOut = async (args: readonly string[]): Promise<void> => {
  const isDrawn = args.includes("--drawn");
  if (args.includes("--server")) throw new Refusal("--try has a server of its own: use --run for another");
  await buildWindow(WINDOW);
  if (args.includes("--build")) return buildCorvi();
  const marked = [...args, "--trying", branchTried()];
  if (isDrawn) return start(WINDOW, marked);
  return withSandbox(
    ({ url, keeper }) => start(WINDOW, [...marked, "--server", url, "--keeper", String(keeper)]),
    "working,done,input",
  );
};

const main = async ([mode, ...rest]: readonly string[]): Promise<void> => {
  if (mode === "--check") return check();
  if (mode === "--test") return test();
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
