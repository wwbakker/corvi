/**
 * The server's test fixtures: the isolated roots every server test runs under (set as this module
 * loads), the runtime and configuration seams, the Effect-to-Promise seam, the scripted Shell, and
 * the helpers that start a real server process. Fixtures any workspace's tests share live in
 * `@corvi/test-support`.
 */

import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { testRun, testTempBase, testTempDir } from "@corvi/test-support/temp";
import { isolatedEnv } from "@corvi/test-support/isolation";
import { followServerUrl, serverEnv, withHarnessStandIns } from "@corvi/test-support/server";
import { Effect, Exit, Layer, Result, Schema, Scope } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import type { Workspace } from "../src/workspace/server/index.ts";
import {
  currentRuntimeWith,
  installRuntime,
  runtimeCache,
  type Runtime,
} from "../src/capabilities/runtime.ts";
import { configPath, reloadConfigSync, runtimeConfig, type Config } from "../src/workspace/server/index.ts";
import { capabilitiesLayer } from "../src/integrations/services.ts";
import type { Capabilities } from "../src/integrations/api/capabilities.ts";
import { eventsWritten } from "../src/event-log/server/record.ts";
import { eventsDirectory, readEvents } from "../src/event-log/server/store.ts";
import { setRepos } from "../src/change/provisioning.ts";
import { sh, type ShellResult } from "../src/capabilities/shell.ts";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";
import { Shell } from "@corvi/shell";
import { Workspace as WorkspaceTag } from "@corvi/contracts/workspace";
import { CacheLive, ChangesLive, GitFactsLive, SettingsLive } from "../src/integrations/services.ts";
import type { CliError } from "@corvi/contracts/errors";
import { toResponse } from "../src/capabilities/effect/http.ts";
import { serverRequest } from "../src/capabilities/request.ts";
import { attachParams, compileAll, match } from "../src/capabilities/routing.ts";
import { workspaceById } from "../src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { cancelChange, changePairs } from "../src/change/server/index.ts";
import { ChangeStore } from "@corvi/changes/store";
import { storeLayer } from "@corvi/changes/node";
import { ChangeId } from "@corvi/contracts/changes";
import { fileDiff, localChanges } from "../src/integrations/review/server.ts";
import type { LocalStatus } from "@corvi/contracts/integrations/review";
import { deploy } from "@corvi/azure-devops/server";

/** The run token and token-named temp dirs: shared with every workspace's tests, so one run's
 * leftovers are attributable to it wherever they are written. */
export { testRun, testTempDir };

export { reservePort } from "./reservePort.ts";

/** Condition waits and deadlines: shared with every workspace's tests, so a wait means the same
 * thing wherever a test lives. Waiting is condition-driven throughout — a test never sleeps for a
 * duration it guessed. */
export { budget, poll, until, waitFor } from "@corvi/test-support/wait";

export { captureErrors } from "@corvi/test-support/console";

const tempDirName = (label: string): string => join(testTempBase(), `corvi-${testRun()}-${label}-`);

/** A file's own changes roots: a token-named temp dir with `changes` and `changes-archive` under
 * it, exported through the environment before any test in the file reads the configuration.
 * Product code that deletes a change or an archive mutates exactly these roots, so a file cannot
 * disturb another's state. `realpath` matters: the store compares resolved paths. */
export const useOwnChangeRoot = async (label: string): Promise<string> => {
  const tmp = await realpath(await testTempDir(label));
  process.env.CORVI_ROOT = join(tmp, "changes");
  process.env.CORVI_ARCHIVE_ROOT = join(tmp, "changes-archive");
  return tmp;
};

/** A file's own configuration: a temp folder whose `config.json` holds `config`, named by
 * `CORVI_CONFIG` and loaded. Answers the folder. The load is the point: bun runs the test files in one
 * process, and the config an earlier file loaded stays in effect until it is read again. */
export const useOwnConfig = async (label: string, config: object = {}): Promise<string> => {
  const own = await testTempDir(label);
  process.env.CORVI_CONFIG = join(own, "config.json");
  writeFileSync(configPath(), JSON.stringify(config));
  reloadConfigSync();
  return own;
};

/** The kinds of event logged for a change in this process, oldest first. */
export const loggedKinds = async (change: string): Promise<readonly string[]> => {
  await eventsWritten();
  const { events } = await readEvents(eventsDirectory(), {
    matches: (event) => event.change === change,
    limit: 500,
  });
  return events.toReversed().map((event) => event.kind);
};

/** One commit in a test repository, with a fixed identity so git never asks. */
export const commitIn = (repo: string, message: string): Promise<ShellResult> =>
  runSh(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", message], repo);

/** A test repository: one commit on `branch` (main by default). With `remote`, the seed is cloned
 * into a bare origin and the returned clone tracks it, configured with the test identity unless
 * `configure: false`. */
export const gitRepo = async (
  tmp: string,
  name: string,
  options: { readonly branch?: string; readonly remote?: boolean; readonly configure?: boolean } = {},
): Promise<string> => {
  const branch = options.branch ?? "main";
  const seed = join(tmp, options.remote ? `${name}-seed` : name);
  await runSh(["git", "init", "-b", branch, seed]);
  await Bun.write(join(seed, "README.md"), `${name}\n`);
  await runSh(["git", "add", "."], seed);
  await commitIn(seed, "init");
  if (!options.remote) return seed;
  const origin = join(tmp, `${name}.git`);
  await runSh(["git", "clone", "--bare", "--quiet", seed, origin]);
  const clone = join(tmp, name);
  await runSh(["git", "clone", "--quiet", origin, clone]);
  if (options.configure !== false) {
    await runSh(["git", "config", "user.email", "t@t"], clone);
    await runSh(["git", "config", "user.name", "t"], clone);
  }
  return clone;
};

/** Remember the named environment values and return the function that puts them back exactly —
 * an unset key deleted again, not written as "undefined". For the files whose environment is set
 * for the whole file (`beforeAll`/module load) rather than one test body. */
export const rememberEnv = (...names: readonly string[]): (() => void) => {
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
};

/** The agents' own stores, which Corvi writes into: unset, each falls back to a directory in the
 * home of whoever runs the suite (`~/.claude.json`, `~/.pi/agent`, …). */
const AGENT_STORES = [
  "CLAUDE_CONFIG_DIR",
  "PI_CODING_AGENT_DIR",
  "OPENCODE_DB",
  "OPENCODE_PLUGIN_DIR",
  "ANTIGRAVITY_PLUGIN_DIR",
] as const;

/** Why `patch` must not be applied, or undefined when it may: unsetting an agent store sends its
 * writes to the real home unless the same patch names a home of the test's own. A test once wrote
 * a temp path into the developer's `~/.claude.json` this way. */
const unsafeEnvPatch = (patch: Readonly<Record<string, string | undefined>>): string | undefined => {
  const unset = AGENT_STORES.filter((name) => name in patch && !patch[name]);
  if (unset.length === 0 || patch.HOME) return undefined;
  return (
    `withEnv: unsetting ${unset.join(", ")} makes it fall back to the real home directory; ` +
    "set HOME to a directory of the test's own in the same patch"
  );
};

/** Run `body` with an environment patch, restoring every key exactly as it was — an absent key
 * removed again, not written as the string "undefined". The environment twin of
 * `withRuntimeConfig`. A patch that unsets an agent store without a `HOME` of its own is refused
 * before anything changes (`unsafeEnvPatch`). */
export const withEnv = async <T>(
  patch: Readonly<Record<string, string | undefined>>,
  body: () => Promise<T> | T,
): Promise<T> => {
  const unsafe = unsafeEnvPatch(patch);
  if (unsafe !== undefined) throw new Error(unsafe);
  const saved = new Map(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await body();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

/** Write a test configuration file and put it into effect without a restart. */
export const writeTestConfig = (value: unknown): void => {
  writeFileSync(configPath(), JSON.stringify(value));
  reloadConfigSync();
};

/** The common shape: a config holding just these workspaces. */
export const writeTestWorkspaces = (workspaces: unknown[]): void => writeTestConfig({ workspaces });

/** This file's own world, applied before any test in it reads the configuration: `CORVI_ROOT`
 * and its siblings point into a directory no other test file shares. Product code that deletes
 * a change, an archive or a leftover mutates exactly these roots — shared per run, they were a
 * file running beside this one's state; per file, a test can only ever disturb itself.
 * `serverEnv` gives spawned servers the same guarantee; this is it for the tests that run the
 * product in their own process. Named for the run, so scripts/clean-test.ts takes it with the
 * rest of the run's leftovers.
 *
 * Made without a top-level await on purpose: an awaiting module is still initializing when its
 * importers run, and bun's `--isolate` then hands out its exports before they exist — every
 * helper reads as "Cannot access … before initialization" in every test file. */
const ownRoot = mkdtempSync(tempDirName("root"));
Object.assign(process.env, isolatedEnv(ownRoot), { CORVI_CACHE: join(ownRoot, "cache.json") });

/** What a test may state on the config snapshot for a body: any resolved field. */
export type RuntimeConfigPatch = Partial<Config>;

/** Shut down a test server's terminal host, if one was started. The host outlives the server by
 * design, so a test that opened a terminal must end it explicitly or leave a pty owner behind.
 * The socket is the test's own (`serverEnv` put it under `tmp`), so this never touches another
 * run's host. */
export const stopRunHost = async (tmp: string | undefined): Promise<void> => {
  if (tmp === undefined) return;
  const socket = join(tmp, "state", "corvi", "host.sock");
  if (!existsSync(socket)) return;
  const { ensureHost } = await import("@corvi/terminal-host/node/host-client");
  const client = await ensureHost({
    socket,
    checkout: process.cwd(),
    buildId: hostBuildId(),
    runtime: "node",
  })
    .then((result) => result.client)
    .catch(() => undefined);
  await client?.shutdown().catch(() => undefined);
  client?.close();
};

/** Open a live host session for a seeded subagent, in the terminal host of the test server started
 * on `tmp`: a session that sleeps, carrying the change and subagent id the server discovers a
 * subagent's window by. A seeded record whose window the host does not have reads as gone (as
 * after a reboot), so a fixture that must park — its message not yet picked up — needs one.
 * Answers the session id, which is also the window to name in the record; `kill` ends it and the
 * connection. */
export const openLiveSubagentSession = async (
  tmp: string,
  changeId: string,
  subagentId: string,
): Promise<{ readonly window: string; readonly kill: () => Promise<void> }> => {
  const { ensureHost } = await import("@corvi/terminal-host/node/host-client");
  const { client } = await ensureHost({
    socket: join(tmp, "state", "corvi", "host.sock"),
    checkout: process.cwd(),
    buildId: hostBuildId(),
    runtime: "node",
  });
  const window = `live-${subagentId}`;
  try {
    await client.open(window, {
      cwd: tmp,
      command: ["sh", "-c", "sleep 600"],
      metadata: { change: changeId, subagentId },
    });
  } catch (error) {
    client.close();
    throw error;
  }
  return {
    window,
    kill: async () => {
      await client.kill(window).catch(() => undefined);
      client.close();
    },
  };
};

/** Run `body` with a variant of the installed runtime: `overrides` applied, installed in a scope
 * that closes when the body settles (even when it throws), restoring the runtime that was installed
 * before — and discarding anything the body set on the variant. */
export const withRuntime = async <T>(overrides: Partial<Runtime>, body: () => Promise<T> | T): Promise<T> => {
  const scope = Effect.runSync(Scope.make());
  Effect.runSync(installRuntime(currentRuntimeWith(overrides)).pipe(Scope.provide(scope)));
  try {
    return await body();
  } finally {
    Effect.runSync(Scope.close(scope, Exit.void));
  }
};

/** Run `body` with `patch` applied to a fresh runtime config snapshot, then restore the previous
 * snapshot even when the body throws. */
export const withRuntimeConfig = <T>(patch: RuntimeConfigPatch, body: () => Promise<T> | T): Promise<T> =>
  withRuntime({ config: { ...runtimeConfig(), ...patch } }, body);

/** The isolated environment a spawned server runs in: shared with `bun run sandbox:server`
 * (`scripts/sandbox-server.ts`), so a test server and a sandbox are isolated by the same list. */
export { serverEnv };

/** Follow a spawned server's stdout until it says where it is listening (`corvi on <url>`,
 * apps/server/src/server.ts), and hand back the URL without its trailing slash. Readiness is the server's
 * own line rather than a poll: a random port picked here once landed on a busy one, and then
 * the test said only "connection refused" (tests/integration/app/node-runtime.test.ts). Rejects if the
 * server exits first, or says nothing within a minute. The stream stays drained for the server's
 * life (`followServerUrl`). */
export const waitForUrl = (proc: ReturnType<typeof Bun.spawn>, timeoutMs = 60_000): Promise<string> =>
  followServerUrl({ stdout: proc.stdout as ReadableStream<Uint8Array>, exited: proc.exited }, { timeoutMs });

/** Start a test server on an OS-picked port, with the run's isolated environment, and wait for
 * its readiness line. The caller owns the temp dir and the teardown. */
export const startTestServer = async (
  tmp: string,
  options: {
    readonly env?: Record<string, string>;
    readonly cwd?: string;
    readonly stderr?: "pipe" | "ignore" | "inherit";
  } = {},
): Promise<{ server: ReturnType<typeof Bun.spawn>; url: string }> => {
  const server = Bun.spawn(["node", "apps/server/src/server.ts", `--corvi-test-run=${testRun()}`], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    // Every harness offered, whatever this machine has installed; a test that wants one missing
    // passes its own PATH.
    env: serverEnv(tmp, {
      ...(options.env?.PATH === undefined ? { PATH: withHarnessStandIns(tmp, process.env.PATH ?? "") } : {}),
      ...options.env,
    }),
    stdout: "pipe",
    stderr: options.stderr ?? (process.env.CORVI_TEST_LOUD ? "inherit" : "ignore"),
  });
  return { server, url: await waitForUrl(server) };
};

/** Stop the server and the terminal host it started, in the order a test's teardown needs: the
 * host outlives the server by design, so it is asked to shut down explicitly. A test that skipped,
 * or failed before its setup made them, has neither, and nothing to stop. */
export const stopTestServer = async (
  server: ReturnType<typeof Bun.spawn> | undefined,
  tmp: string | undefined,
): Promise<void> => {
  if (server !== undefined) {
    server.kill();
    await server.exited.catch(() => undefined);
  }
  await stopRunHost(tmp);
};

/**
 * The one seam between the Promise-shaped tests and the Effect API.
 *
 * The server's modules are Effects, and where a call shells out the environment comes from the
 * request's `Workspace` tag (apps/server/src/capabilities/shell.ts). Tests are Promise-shaped by contract, so they run the
 * Effect here rather than through a request: this provides the capability services, the tag
 * included, and hands back a Promise. Nothing else in the test suite needs to know about layers.
 */

/** Run an effect as the default workspace, with the capability services in place. An effect
 * that requires nothing is one that requires fewer capabilities, so the same helper serves both
 * the pure effects and the ones that go through `Changes` or `Shell`. */
export const runEffect = <A, E>(effect: Effect.Effect<A, E, Capabilities>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, capabilitiesLayer(workspaceById(undefined))));

/** The same, as the workspace named: for the tests that exercise per-workspace behaviour. */
export const runEffectWith = <A, E>(workspace: Workspace, effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, capabilitiesLayer(workspace)));

/** Run an effect under Effect's `TestClock`, where time moves only when the effect advances it
 * with `TestClock.adjust`. The capabilities are merged in as `runEffect` does, so the same effect
 * that runs in a request also runs here.
 *
 * The test clock starts at the wall clock's `now`: the cache's `ageOf` stays synchronous and on
 * the wall clock by contract, so a freshly produced entry must still read as fresh next to it.
 * Only relative advances matter, so the tests reason in offsets and behave the same at any date. */
export const runEffectWithTestClock = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(
    Effect.andThen(TestClock.setTime(Date.now()), effect).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mergeAll(TestConsole.layer, TestClock.layer()),
          capabilitiesLayer(workspaceById(undefined)),
        ),
      ),
    ),
  );

/** A typed stand-in for a failed vendor in a test: the language service forbids a global
 * `Error` in an Effect failure channel, and the code under test only reads its message. */
export class TestError extends Schema.TaggedError<TestError>()("TestError", {
  message: Schema.String,
}) {}

/** Open the `gh` gate again. The rate limit it learned belongs to the token, so it outlives a
 * test's scripted failures: a test that scripts one starts from an open gate. */
export { forgetRateLimit } from "@corvi/github/rate-limit";

/** A command a fake Shell was asked to run, in the order it was asked. */
export type ShellCall = { cmd: readonly string[]; cwd?: string; timeoutSeconds?: number };

/** A scripted Shell. `responses` maps a command line (`cmd.join(" ")`) to what it answers: a
 * string is stdout with exit 0, and an object may set `code`, `stdout` and `stderr`. The function
 * form is there for a command whose answer differs per call. Commands with no scripted answer
 * exit 0 with empty output, and every call lands in `calls` — the commands asked for, which a
 * test asserts against to prove a core read went through the seam. */
export type FakeShell = {
  calls: ShellCall[];
  run: (
    cmd: readonly string[],
    opts?: { cwd?: string; timeoutSeconds?: number },
  ) => Effect.Effect<ShellResult, CliError, WorkspaceTag>;
};

/** What `az devops configure -l` prints on a machine set up for organisation
 * `https://dev.azure.com/org` and project `proj`. */
export const AZ_CONFIGURED = "organization = https://dev.azure.com/org\nproject = proj\n";

/** The answers an Azure DevOps read of a repository's pipelines takes for granted: `az` configured
 * (`AZ_CONFIGURED`), and a checkout whose `origin` is the GitHub repository `nameWithOwner`.
 * Undefined for any other command line, so a scripted Shell chains it with `??`. */
export const azureCheckoutAnswer =
  (nameWithOwner: string) =>
  (line: string): string | undefined => {
    if (line === "az devops configure -l") return AZ_CONFIGURED;
    if (line === "git remote get-url origin") return `git@github.com:${nameWithOwner}.git\n`;
    return undefined;
  };

/** Build a scripted Shell (see `FakeShell`). */
export const fakeShell = (
  responses:
    | Record<string, string | Partial<ShellResult>>
    | ((cmd: readonly string[]) => string | Partial<ShellResult> | undefined) = {},
): FakeShell => {
  const calls: ShellCall[] = [];
  const answer = (cmd: readonly string[]): ShellResult => {
    const scripted = typeof responses === "function" ? responses(cmd) : responses[cmd.join(" ")];
    if (scripted === undefined) return { code: 0, stdout: "", stderr: "" };
    if (typeof scripted === "string") return { code: 0, stdout: scripted, stderr: "" };
    return {
      code: scripted.code ?? 0,
      stdout: scripted.stdout ?? "",
      stderr: scripted.stderr ?? "",
    };
  };
  return {
    calls,
    run: (cmd, opts) => {
      calls.push({
        cmd: [...cmd],
        cwd: opts?.cwd,
        // Kept out of the record unless the caller named one, so a call's shape stays comparable.
        ...(opts?.timeoutSeconds === undefined ? {} : { timeoutSeconds: opts.timeoutSeconds }),
      });
      return Effect.succeed(answer(cmd));
    },
  };
};

/** Run an effect with a fake Shell in place of the real one, as the default workspace. The
 * workspace tag is provided alongside the Shell because the Shell service's `run` requires it,
 * exactly as the host provides both. `sh` reads the Shell from context and delegates, so a core
 * integration function can be driven with no subprocess. Extension effects additionally read
 * `Cache`, `Settings` and `Changes` from context, so those ride along with their live layers. */
export const runWithShell = <A, E, R>(shell: FakeShell, effect: Effect.Effect<A, E, R>): Promise<A> =>
  Effect.runPromise(
    Effect.provide(
      effect as Effect.Effect<A, E, never>,
      Layer.mergeAll(
        Layer.succeed(Shell, shell),
        Layer.succeed(WorkspaceTag, workspaceById(undefined)),
        CacheLive,
        SettingsLive,
        ChangesLive,
        GitFactsLive,
      ),
    ),
  );

/** `runWithShell` with a failure captured as a `Result` instead of rejecting: the shape a test
 * asserts a typed failure's fields from. */
export const runWithShellEither = <A, E, R>(
  shell: FakeShell,
  effect: Effect.Effect<A, E, R>,
): Promise<Result.Result<A, E>> => runWithShell(shell, Effect.result(effect));

/** The same, as the workspace named: for the tests that exercise per-workspace behaviour, such
 * as a budget that belongs to one workspace's token and not another's. */
export const runWithShellAs = <A, E, R>(
  workspace: Workspace,
  shell: FakeShell,
  effect: Effect.Effect<A, E, R>,
): Promise<A> =>
  Effect.runPromise(
    Effect.provide(
      effect as Effect.Effect<A, E, never>,
      Layer.mergeAll(
        Layer.succeed(Shell, shell),
        Layer.succeed(WorkspaceTag, workspace),
        CacheLive,
        SettingsLive,
        ChangesLive,
        GitFactsLive,
      ),
    ),
  );

/** `runWithShell` under Effect's `TestClock`, which starts at the wall clock: a test that waits
 * for a deadline — a gate that reopens at a reset — advances it with `TestClock.adjust` instead
 * of sleeping. */
export const runWithShellWithTestClock = <A, E, R>(
  shell: FakeShell,
  effect: Effect.Effect<A, E, R>,
): Promise<A> =>
  Effect.runPromise(
    Effect.andThen(TestClock.setTime(Date.now()), effect as Effect.Effect<A, E, never>).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestConsole.layer,
          TestClock.layer(),
          Layer.succeed(Shell, shell),
          Layer.succeed(WorkspaceTag, workspaceById(undefined)),
          CacheLive,
          SettingsLive,
          ChangesLive,
          GitFactsLive,
        ),
      ),
    ),
  );

/** A route effect run with a scripted Shell, mapped to a Response exactly as the server maps it
 * (`runRoute`'s error handling), so a route's readiness path can be exercised without the real
 * CLI. Pair with `withChangeEffect` for the request plumbing. */
export const runRouteWithShell = (
  shell: FakeShell,
  effect: Effect.Effect<Response, unknown>,
): Promise<Response> =>
  Effect.runPromise(
    Effect.provide(
      effect.pipe(
        Effect.catch((error) => Effect.succeed(toResponse(error))),
        Effect.catchDefect((defect) => Effect.succeed(toResponse(defect))),
      ),
      Layer.mergeAll(
        Layer.succeed(Shell, shell),
        Layer.succeed(WorkspaceTag, workspaceById(undefined)),
        CacheLive,
        SettingsLive,
        ChangesLive,
        GitFactsLive,
      ),
    ),
  );

type GuardedHandler = (req: Request, server?: unknown) => Promise<Response>;
type GuardedTable = Record<string, Partial<Record<string, GuardedHandler>>>;

/** Call a `guard`ed route table by its method and pattern, with the path parameters Bun's router
 * would have filled in and a same-origin request. The route tables are structural values, so this
 * keeps the one cast here rather than in every test. */
export const callGuarded = (
  routes: unknown,
  method: string,
  path: string,
  options: {
    readonly params?: Record<string, string>;
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
  } = {},
): Promise<Response> => {
  const handler = (routes as GuardedTable)[path]?.[method];
  if (handler === undefined) return Promise.reject(new Error(`no ${method} ${path}`));
  const req = serverRequest(`http://127.0.0.1:4000${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  Object.assign(req, { params: options.params ?? {} });
  return handler(req);
};

type RouteFetchHandler = (
  req: Request,
  server: { upgrade: () => boolean },
) => Response | undefined | Promise<Response | undefined>;

/** A `fetch` that answers from a route table in process, the way the listener would: the request
 * built as the listener builds it (a bodyless POST has an empty body), matched by the listener's own
 * matcher (most specific route first, path parameters raw, not decoded), a 405 with `allow` for a
 * method the path lacks and a 404 for no route, and a same-origin request so `guard` lets it by.
 * What a `@corvi/client` takes as its `fetch`, for tests that drive the routes through the client. */
export const routeFetchOf = (table: unknown): ((input: string, init?: RequestInit) => Promise<Response>) => {
  const routes = compileAll(table as Record<string, unknown>);
  return async (input, init = {}) => {
    const url = new URL(input, "http://127.0.0.1:4000");
    const headers = new Headers(init.headers);
    headers.set("sec-fetch-site", "same-origin");
    const request = serverRequest(url.toString(), {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
    const found = match<RouteFetchHandler>(routes, request.method, url.pathname);
    if (!found.handler) {
      return found.allowed.length
        ? new Response(null, { status: 405, headers: { allow: found.allowed.join(", ") } })
        : new Response(null, { status: 404 });
    }
    const response = await found.handler(attachParams(request, found.params), { upgrade: () => false });
    return response ?? new Response(null, { status: 404 });
  };
};

/** A failed `Result`, or a thrown error when the test expected a failure and got a success. The
 * one narrowing for the many `Result.isFailure` blocks. */
export const failureOf = <A, E>(
  result:
    { readonly _tag: "Success"; readonly success: A } | { readonly _tag: "Failure"; readonly failure: E },
): E => {
  if (result._tag === "Success") throw new Error("expected a failed result");
  return result.failure;
};

/** One CLI call that has to succeed, Promise-shaped for the tests: a non-zero exit throws with what
 * the command printed, so failed set-up stops the test at the line that ran it. A condition a wait
 * polls uses `runShResult`: a throw ends the wait. */
export const runSh = async (cmd: readonly string[], cwd?: string): Promise<ShellResult> => {
  const result = await runShResult(cmd, cwd);
  if (result.code === 0) return result;
  const where = cwd === undefined ? "" : ` in ${cwd}`;
  const printed = [result.stderr, result.stdout].filter(Boolean).join("\n");
  throw new Error(`${cmd.join(" ")} exited with code ${result.code}${where}:\n${printed}`);
};

/** One CLI call whose failure is an answer the test reads: `code` is whatever the command exited
 * with, and a timed-out CLI is 124, so tests branch on it exactly as the server does. */
export const runShResult = (cmd: readonly string[], cwd?: string): Promise<ShellResult> =>
  runEffect(
    sh(cmd, cwd).pipe(
      Effect.catch((e) => Effect.succeed({ code: e.exitCode, stdout: "", stderr: e.stderr })),
    ),
  );

/** The stale-while-revalidate cache, around a test's Promise-shaped work. */
export const runSwr = <T>(key: string, ttl: number, work: () => Promise<T>): Promise<T> =>
  runEffect(
    runtimeCache().swr(
      key,
      ttl,
      Effect.tryPromise<T, TestError>({
        try: work,
        catch: (e) => new TestError({ message: e instanceof Error ? e.message : String(e) }),
      }),
    ),
  );

/** Editing a change's repositories, in the duck the tests read: the Effect API answers in a
 * tagged union (`apps/server/src/change/provisioning.ts`), and the tests read `{ change }` / `{ needsForce }`. */
export const runSetRepos = async (
  ...args: Parameters<typeof setRepos>
): Promise<{ change: import("@corvi/changes/record").Change } | { needsForce: string[] }> => {
  const result = await runEffect(setRepos(...args));
  return result._tag === "Done" ? { change: result.change } : { needsForce: result.needsForce };
};

/** The checkout specs a list of source paths becomes: worktrees on the change's branch, unless
 * a path is named in place or given a base — the shape `ChangeDraft` and the request bodies
 * carry. `base` becomes both where the branch starts and what a pull request merges into, which
 * is what one field meant before they were split. */
export const checkoutsOf = (
  paths: string[],
  direct: string[] = [],
  base: Record<string, string> = {},
): import("@corvi/contracts/api").CheckoutSpecDto[] =>
  paths.map((path) => ({
    path,
    location: direct.includes(path) ? ("original" as const) : ("new" as const),
    branch: { kind: "change" as const },
    ...(base[path] !== undefined ? { base: base[path], target: base[path] } : {}),
  }));

/** Cancelling a change, in the duck the tests read: the Effect API answers in a tagged union
 * (`{ _tag: "Done" }` / `{ _tag: "NeedsForce" }`), and the tests read `{ change, notes, loose }` /
 * `{ needsForce }`. */
export const runCancel = async (
  ...args: Parameters<typeof cancelChange>
): Promise<
  | { change: Change; notes: readonly string[]; loose: string[] }
  | { needsForce: string[]; reasons: { repository: string; text: string }[] }
> => {
  const result = await runEffect(cancelChange(...args));
  return result._tag === "Done"
    ? { change: result.change, notes: result.notes, loose: result.loose }
    : { needsForce: result.needsForce, reasons: result.reasons };
};

/** What is uncommitted in one repository, Promise-shaped for the tests. */
export const runLocalChanges = (...args: Parameters<typeof localChanges>): Promise<LocalStatus> =>
  runEffect(localChanges(...args));

/** One file's diff, Promise-shaped for the tests. */
export const runFileDiff = (...args: Parameters<typeof fileDiff>): Promise<string> =>
  runEffect(fileDiff(...args));

/** Triggering a deploy, Promise-shaped for the tests. */
export const runDeploy = (...args: Parameters<typeof deploy>): Promise<{ runId: number; url?: string }> =>
  runEffect(deploy(...args));

/** Move a change to the archive the way the lifecycle does: a terminal transition through the
 * capability store, which sets `completedAt` and renames the directory. The store accepts any
 * phase, so a fixture does not need a change that could pass the completion's readiness checks. */
export const archiveViaStore = (id: string): Effect.Effect<void, unknown> =>
  Effect.gen(function* () {
    const store = yield* ChangeStore;
    const current = yield* store.read(ChangeId.make(id));
    if (!current) return;
    yield* store.patch(ChangeId.make(id), {
      phase: "Completed",
      completedAt: new Date().toISOString(),
      expectedRevision: current.revision ?? 0,
    });
  }).pipe(Effect.provide(storeLayer({ roots: changePairs() })), Effect.asVoid);
