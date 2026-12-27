import { Effect, Exit, Schedule, Scope } from "effect";
import { randomUUID } from "node:crypto";
import { envNumber } from "./capabilities/effect/support.ts";
import { join, resolve } from "node:path";
import { createCache } from "./capabilities/cache.ts";
import {
  createRuntime,
  installRuntime,
  runtimeConfig,
  runtimeRemoteAccessStatus,
} from "./capabilities/runtime.ts";
import { installRouteRuntime } from "./capabilities/effect/run.ts";
import { closeEvents, eventsRoutes } from "./capabilities/bus.ts";
import { eventLogRoutes } from "./event-log/routes.ts";
import { keepEventLog } from "./event-log/server/ended.ts";
import { eventsWritten } from "./event-log/server/record.ts";
import { dropHeldStarts } from "./change-workflow/server/held-start.ts";
import { serve, type ServerWebSocket } from "./capabilities/serve.ts";
import { installLogStamps, logAnswered } from "./capabilities/serverLog.ts";
import { warnUnknownIntegrations } from "./integrations/index.ts";
import { integrationRoutes } from "./integrations/routes.ts";
import { appRootRoutes } from "./app-root/routes.ts";
import { identityRoutes } from "./app-root/identity.ts";
import { pruneInstanceRecords, removeInstanceRecord, writeInstanceRecord } from "./app-root/instance.ts";
import { scriptsAndPromptsRoutes } from "./scripts-and-prompts/routes.ts";
import { changeRoutes } from "./change/routes.ts";
import { changeWorkflowRoutes } from "./change-workflow/routes.ts";
import { repositoriesRoutes } from "./change/repositories-route.ts";
import { dashboardRoutes } from "./dashboard/routes.ts";
import { devicesRoutes } from "./devices/routes.ts";
import { gatewayRoutes } from "./gateway/routes.ts";
import {
  DEFAULT_GATEWAY_TIMEOUTS,
  gatewaySockets,
  isGatewaySocket,
  type GatewaySocket,
  type GatewayTimeouts,
} from "./gateway/server/index.ts";
import { makeRemoteAccess, type RemoteAccess } from "./remote-access/server.ts";
import { DEFAULT_AVAILABILITY_DEADLINES, type RemoteAvailabilityDeadlines } from "./remote-events/model.ts";
import { availabilityRoutes } from "./remote-events/routes.ts";
import { makeRemoteEvents, type RemoteEvents } from "./remote-events/server.ts";
import { tailscaleRoutes } from "./tailscale/routes.ts";
import { readPublishedPort } from "./tailscale/server/index.ts";
import { settingsRoutes } from "./settings/routes.ts";
import { powerRoutes } from "./power/routes.ts";
import { powerMonitorLoop } from "./power/server/index.ts";
import { harnessProfileRoutes } from "./harnesses/routes.ts";
import { subagentsRoutes } from "./subagents/routes.ts";
import { feedbackRoutes } from "./feedback/routes.ts";
import { filesRoutes } from "./files/routes.ts";
import { configFilesRoutes } from "./config-files/routes.ts";
import { questionsRoutes } from "./questions/routes.ts";
import { browserRoutes } from "./browser/routes.ts";
import { watchWaitingAskers } from "./questions/server/push.ts";
import { orchestratorRoutes } from "./orchestrator/routes.ts";
import { endFormerPanes } from "./orchestrator/server/former-panes.ts";
import { projectsRoutes } from "./projects/routes.ts";
import { projectHistoryLoop } from "./projects/server/history.ts";
import { schedulesRoutes } from "./schedules/routes.ts";
import { schedulesLoop } from "./schedules/server/loop.ts";
import { watchStandingTurns } from "./schedules/server/turns.ts";
import { SubagentPresenceLive } from "./subagents/server/presence.ts";
import { watchWaitingSubagents } from "./subagents/server/typed.ts";
import { terminalsRoutes } from "./terminals/routes.ts";
import { voiceRoutes } from "./voice/routes.ts";
import { closeVoice, isVoiceSocket, voiceSockets, type VoiceSocket } from "./voice/server/socket.ts";
import { workspaceRoutes } from "./workspace/routes.ts";
import { androidAppRoutes, appUpdateRoutes } from "./app-update/routes.ts";
import { defaultExtensionDirs } from "@corvi/agents/node";
import { HARNESSES } from "./harnesses/registry.ts";
import { closeInterruptedUpdate, updateChecksLoop, type AppUpdateOptions } from "./app-update/update.ts";
import { terminalSockets, type TerminalSocket } from "@corvi/terminals/node/terminal-socket";
import { closeAttachments, flushScreens } from "@corvi/terminals/node/session";
import { loadSnapshots } from "@corvi/terminals/node/snapshots";
import { putCliOnPath } from "./capabilities/env.ts";
import { deskRoutes } from "./capabilities/desk.ts";
import { commandAvailable } from "./capabilities/os.ts";
import { ID, dataDir, env } from "@corvi/configuration/node";
import { reportGlobalFolders } from "./config-files/server/globalFolders.ts";
import { MIGRATIONS } from "./migrations/list.ts";
import { installedPlaces, runMigrations } from "./migrations/run.ts";
import { watchConfigFile } from "./settings/server/configWatch.ts";
import { configFileSignature, reloadConfig } from "./workspace/server/index.ts";

// The app runs this on Electron's Node, whose `fs` makes a folder of every `.asar` archive: a tree that
// holds one, as any `node_modules` with Electron in it does, could then be neither deleted nor copied.
// Here an archive is a file like any other. Plain Node does not read this.
process.noAsar = true;

// A time on every line this process writes, before the first one: its output is the app's log.
installLogStamps();

// The config file's version before anything below reads it: what its watcher starts from, so an
// edit made while the server starts is still applied.
const configLoadedFrom = configFileSignature();

// The CLI on PATH for every session this server starts (see the function's own comment). The checkout is
// where this server's own code lives — derived from this file, not the cwd: every documented
// launch sets the cwd too, but only this cannot be wrong. Before the first client is spawned
// anywhere below.
putCliOnPath(resolve(import.meta.dirname, "../../.."), commandAvailable("corvi"));

// One process scope owns every long-lived server resource; SIGINT/SIGTERM closes it once in
// reverse acquisition order (instance record, power and update fibers, remote events/access,
// attachments, route runtime, cache flush and save fiber, the installed runtime).
const appScope = Scope.makeUnsafe();
let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  void Effect.runPromise(Scope.close(appScope, Exit.void)).then(
    () => process.exit(0),
    (error: unknown) => {
      // A finalizer that failed is a shutdown that did not finish cleanly: say so, and say it in
      // the exit code too.
      console.error("shutdown did not complete cleanly:", error);
      process.exit(1);
    },
  );
};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, shutdown);
}
/** Run `effect` with its resources and fibers owned by the application scope. */
const inAppScope = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>): Promise<A> =>
  Effect.runPromise(effect.pipe(Scope.provide(appScope)));

/** A bounded wait from the environment, in milliseconds. Read once, here and only here: the
 * availability owner and the gateway take these as construction values and never read the
 * environment themselves. A bound must be positive — an invalid or non-positive value falls back
 * to the named default. There is deliberately no "unbounded" spelling: an unbounded health check
 * could never classify, and an unbounded read bound is what hangs the page. */
const envMs = (name: string, fallback: number): number => envNumber(env(name), fallback);

// The app update: only the installed app updates itself (its window marks this run), and only
// from its own checkout. The interrupted-run sweep closes a journal the last server left open,
// before any page can read it as a run that is still going (below).
const appBundle = process.env[env("APP_BUNDLE")]?.trim();
// Corvi's global agent extensions (the plugin links of the harnesses that have one), read once here.
const extensionDirs = defaultExtensionDirs(HARNESSES.globalExtensions);
const appUpdate = {
  root: resolve("."),
  app: process.env[env("APP_KIND")] === "app",
  extensionDirs,
  // Beside the key it is signed with, which every checkout shares (apps/android/src/build.ts).
  androidDir: join(dataDir(), "android"),
  // The window says where the app it serves is installed, so the update can replace that bundle
  // in place rather than quit the app it is running in (apps/server/src/app-update/update.ts).
  ...(appBundle ? { bundle: appBundle } : {}),
} satisfies AppUpdateOptions;
// One table per domain, each guarded as it is defined; composed here, where the server is. The
// external listener serves the same table, so a route is never implemented twice.
const routes: Record<string, unknown> = {
  ...appRootRoutes,
  ...identityRoutes,
  ...appUpdateRoutes(appUpdate),
  ...androidAppRoutes(appUpdate),
  ...scriptsAndPromptsRoutes,
  ...changeRoutes,
  ...changeWorkflowRoutes,
  ...repositoriesRoutes,
  ...dashboardRoutes,
  ...devicesRoutes,
  ...gatewayRoutes,
  ...eventsRoutes,
  ...eventLogRoutes,
  ...availabilityRoutes,
  ...integrationRoutes,
  ...powerRoutes,
  ...settingsRoutes,
  ...harnessProfileRoutes,
  ...subagentsRoutes,
  ...feedbackRoutes,
  ...filesRoutes,
  ...configFilesRoutes,
  ...questionsRoutes,
  ...browserRoutes,
  ...orchestratorRoutes,
  ...projectsRoutes,
  ...schedulesRoutes,
  ...tailscaleRoutes,
  ...deskRoutes,
  ...terminalsRoutes,
  ...voiceRoutes,
  ...workspaceRoutes,
};
// A socket is a terminal session, a gateway bridge or a recording; the handlers dispatch on the
// connection's own data, so all kinds share the one server and the one `ws` dependency.
type ServerSocketData = TerminalSocket | GatewaySocket | VoiceSocket;

const websocket = {
  open: (ws: ServerWebSocket<ServerSocketData>) => {
    if (isGatewaySocket(ws.data)) gatewaySockets.open(ws as ServerWebSocket<GatewaySocket>);
    else if (isVoiceSocket(ws.data)) voiceSockets.open(ws as ServerWebSocket<VoiceSocket>);
    else terminalSockets.open(ws as ServerWebSocket<TerminalSocket>);
  },
  message: (ws: ServerWebSocket<ServerSocketData>, message: string | Uint8Array) => {
    if (isGatewaySocket(ws.data)) {
      gatewaySockets.message(ws as ServerWebSocket<GatewaySocket>, message);
    } else if (isVoiceSocket(ws.data)) {
      voiceSockets.message(ws as ServerWebSocket<VoiceSocket>, message);
    } else {
      terminalSockets.message(ws as ServerWebSocket<TerminalSocket>, message);
    }
  },
  close: (ws: ServerWebSocket<ServerSocketData>) => {
    if (isGatewaySocket(ws.data)) gatewaySockets.close(ws as ServerWebSocket<GatewaySocket>);
    else if (isVoiceSocket(ws.data)) voiceSockets.close(ws as ServerWebSocket<VoiceSocket>);
    else terminalSockets.close(ws as ServerWebSocket<TerminalSocket>);
  },
};

// The runtime this process owns, built once and installed for the application scope's lifetime.
// The cache is restored before the server listens: what the CLIs said last time is worth
// keeping — restarting is normal, and without this every page waits for the CLIs again.
//
// The external listener, off by default, is a second loopback port `tailscale serve` publishes. It
// serves the same page and routes, but every `/api/*` request must present a device token (the
// redeem bootstrap excepted). Its controller owns start/stop/reconcile so a settings save can
// toggle remote access without a restart; a bind that fails is not fatal, and its reason is
// visible through the settings status.
//
// The remote-event fan-in and availability owner: one SSE subscription per configured remote
// workspace, re-emitted on the local bus and published as availability. The settings write
// reconciles it too, so adding or retargeting a workspace needs no restart.
const cache = createCache();
const restored = await Effect.runPromise(cache.load());
const remoteAccess: RemoteAccess = makeRemoteAccess({ routes, websocket });
const remoteEvents: RemoteEvents = makeRemoteEvents({
  instance: randomUUID(),
  deadlines: {
    connectMs: envMs("REMOTE_CONNECT_MS", DEFAULT_AVAILABILITY_DEADLINES.connectMs),
    firstSignalMs: envMs("REMOTE_FIRST_SIGNAL_MS", DEFAULT_AVAILABILITY_DEADLINES.firstSignalMs),
    stallMs: envMs("REMOTE_STALL_MS", DEFAULT_AVAILABILITY_DEADLINES.stallMs),
  } satisfies RemoteAvailabilityDeadlines,
});
const migrationReports = await inAppScope(
  Effect.gen(function* () {
    yield* installRuntime(
      createRuntime({
        cache,
        // The port a previous run published through `tailscale serve`, read before the external
        // listener reconciles: a restart that follows a configured-port change while published
        // still recognizes the 443 mapping as its own and offers the one-click stop.
        tailscalePublishedPort: readPublishedPort(),
        agentExtensions: {
          dirs: extensionDirs,
          appRoot: appUpdate.root,
          repoint: appUpdate.app,
        },
        reconcileRemoteAccess: remoteAccess.reconcile,
        reconcileRemoteEvents: remoteEvents.reconcile,
        remoteAvailabilitySnapshot: remoteEvents.snapshot,
        remoteAvailabilityRetry: remoteEvents.retry,
        remoteAvailabilityObserve: remoteEvents.observe,
        gatewayTimeouts: {
          readHeadersMs: envMs("GATEWAY_READ_HEADERS_MS", DEFAULT_GATEWAY_TIMEOUTS.readHeadersMs),
          upgradeHandshakeMs: envMs(
            "GATEWAY_UPGRADE_HANDSHAKE_MS",
            DEFAULT_GATEWAY_TIMEOUTS.upgradeHandshakeMs,
          ),
        } satisfies GatewayTimeouts,
      }),
    );
    yield* reportGlobalFolders;
    // What an earlier version left is converted before anything reads it, and the config reloads
    // with what that made of it.
    const reports = yield* runMigrations(MIGRATIONS, installedPlaces);
    yield* reloadConfig;
    // Closed before the runtime is uninstalled: the last save still reads it.
    yield* Effect.addFinalizer(() => cache.save().pipe(Effect.ignore));
    // Written now and then rather than on every entry: this is a cache, and losing the last
    // minute of it costs one refresh.
    yield* cache
      .save()
      .pipe(
        Effect.ignore,
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.delay("30 seconds"),
        Effect.forkScoped,
      );
    yield* installRouteRuntime;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closeEvents();
        dropHeldStarts();
        flushScreens();
        closeAttachments();
        closeVoice();
      }),
    );
    return reports;
  }),
);
warnUnknownIntegrations(runtimeConfig());

// The server-owned screens persisted by the last run, loaded before the watcher or any page can
// prune them: this is what keeps deep scrollback across a Corvi restart.
loadSnapshots();

await Effect.runPromise(closeInterruptedUpdate()).catch((error) =>
  console.error("could not close the update journal:", error),
);

const server = await serve<ServerSocketData>({
  // 4000 while developing; the app picks a fresh port at each launch, so the two never meet —
  // and nothing stale on a fixed port is ever mistaken for the app's server.
  port: Number(process.env[env("PORT")] ?? 4000),
  // Localhost only: the server acts as you, using your CLI credentials, so it has no auth of its own.
  hostname: "127.0.0.1",
  routes,
  websocket,
  onAnswered: logAnswered,
});

await inAppScope(
  Effect.gen(function* () {
    // Registered after the runtime, the route runtime and the attachments, so it closes before
    // them: no request is accepted while the services behind it are being torn down.
    yield* Effect.addFinalizer(() => Effect.sync(() => server.stop()));
    yield* Effect.addFinalizer(() => Effect.sync(() => remoteAccess.stop()));
    // What is recorded on the way down is still written.
    yield* Effect.addFinalizer(() => Effect.promise(eventsWritten));
    yield* Effect.forkScoped(
      keepEventLog(migrationReports.map((report) => ({ kind: "migration.failed" as const, ...report }))),
    );
    yield* remoteAccess.reconcile();
    yield* Effect.addFinalizer(() => Effect.sync(() => remoteEvents.stop()));
    yield* remoteEvents.reconcile();
    // The power monitor: arm state and countdown live with this server, independent of any page.
    // The ticker is always on — while disarmed a tick reads nothing — so arming is the only thing
    // that makes it do work.
    yield* Effect.forkScoped(powerMonitorLoop);
    yield* Effect.forkScoped(endFormerPanes);
    // What people and agents write in a project is committed there once it is quiet.
    yield* Effect.forkScoped(projectHistoryLoop);
    yield* Effect.forkScoped(schedulesLoop);
    yield* Effect.forkScoped(updateChecksLoop(appUpdate));
    // A typed subagent's (agy's) message held back while it worked goes in when it says it waits.
    yield* watchWaitingSubagents.pipe(Effect.provide(SubagentPresenceLive));
    // An agent told of an answer while it worked hears of it when it says it waits.
    yield* watchWaitingAskers;
    yield* watchStandingTurns;
    // A hand edit of the config file is applied like a save from the settings page.
    yield* watchConfigFile({ loaded: configLoadedFrom });
  }),
);
const remoteStatus = runtimeRemoteAccessStatus();

// Sweep records a hard kill or a reboot left behind, then write this one: a client that reads the
// readiness line and immediately looks for the record sees only live servers to probe.
await pruneInstanceRecords();
// Before the readiness line, so a client that reads the line and immediately looks for the
// record cannot lose the race.
await writeInstanceRecord(server.url.toString(), server.port, remoteStatus.url);
await Effect.runPromise(
  Scope.addFinalizer(
    appScope,
    Effect.sync(() => removeInstanceRecord(server.port)),
  ),
);
console.log(
  `${ID} on ${server.url}${remoteStatus.url ? ` (remote on ${remoteStatus.url})` : ""}${
    restored ? ` (${restored} cached answers restored)` : ""
  }`,
);

// The page is built on demand, and a failed build in production comes back as an empty 200 with
// no error anywhere — in the app's window that is a black screen, with nothing to say why. Ask
// for the page once at startup, where the answer is visible: a server whose page cannot build
// stops here (the window then reports it and points at this log) instead of blinding one.
{
  // Through the application scope, like any other stop: the cache is still saved and every
  // listener and fiber closed. The instance record goes with it.
  const stop = async (): Promise<never> => {
    removeInstanceRecord(server.port);
    await Effect.runPromise(Scope.close(appScope, Exit.void)).catch(() => {});
    process.exit(1);
  };
  const asked = await fetch(`${server.url}`)
    .then((r) => r.text())
    .then(
      (page) => ({ page }),
      (error: unknown) => ({ error }),
    );
  if ("error" in asked) {
    // The request itself failed, which says nothing about the build: say why. Node's fetch refuses
    // the ports the Fetch standard blocks ("bad port", 4190 and 6000 among them), and a browser
    // refuses the same ones, so a server on one of them can serve nobody.
    const { error } = asked;
    const reason =
      error instanceof Error
        ? error.cause instanceof Error
          ? `${error.message}: ${error.cause.message}`
          : error.message
        : String(error);
    console.error(`the server could not ask itself for the page at ${server.url} — ${reason}`);
    if (reason.includes("bad port")) {
      console.error(
        `port ${server.port} is one fetch and browsers refuse to open; start the server on another (CORVI_PORT).`,
      );
    }
    await stop();
  } else if (!asked.page.includes("<!doctype html>") || asked.page.includes("Build Failed")) {
    console.error(
      `the page was not built — ${server.url} served ${asked.page.length} bytes that are not the app`,
    );
    console.error(
      "build it with `bun run build:web` (or `bun run app:install`, which does), then start the server again.",
    );
    await stop();
  }
}
