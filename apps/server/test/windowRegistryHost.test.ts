import { afterAll, expect, test } from "bun:test";
import { LOCAL_WORKER, WorkerId } from "@corvi/contracts/runners";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Fiber } from "effect";

import { closeLocalWorker, workerClient } from "@corvi/terminals/node/workers";
import type { SessionInfo } from "@corvi/workers/protocol";
import * as registry from "../src/terminals/server/registry.ts";
import { isClosedSession, markClosed, pruneClosedSessions } from "../src/terminals/server/window-env.ts";
import {
  closePaneAsync,
  closeWindowAsync,
  focusPaneAsync,
  currentPaneDirectory,
  moveWindowAsync,
  newWindowAsync,
  newWindowHereAsync,
  placeOf,
  newSubagentWindowAsync,
  newWindowRunningAsync,
  renameWindowAsync,
  writeToPane,
  selectWindowByIdAsync,
  splitPaneAsync,
  stopHostTerminals,
  whereOf,
} from "../src/terminals/server/windows.ts";
import { isKeptOpen, listWindowsAsync } from "../src/terminals/server/window-reads.ts";
import { endedEvent } from "../src/event-log/server/ended.ts";
import { markState } from "../src/terminals/server/status.ts";
import { agentStates, isQuiet } from "../src/power/rule.ts";
import { stateDir } from "@corvi/configuration/node";
import { watch } from "../src/capabilities/watch.ts";
import { WINDOW_TITLE_MAX } from "@corvi/contracts/terminal";
import { TerminalSessions, terminalSessionsLayer } from "../src/change/lifecycle-layer.ts";
import { budget, testTempDir, waitFor } from "./helpers.ts";
import { changeOwner, orchestratorOwner, ownerKey, type OwnerKey } from "../src/terminals/server/owner.ts";

/**
 * The registry's I/O half, against real host windows: new windows persist in order with one
 * active, select and move mutate the persisted records, and a fresh read (a simulated restart)
 * sees the same. Since subagents moved to host sessions there is no second backing to merge.
 *
 * The state dir is this file's own (helpers.ts); no process outside it is touched.
 */
const dir = await testTempDir("registry");
// The env this file mutates, saved so a co-located test file does not inherit it (bun runs the
// files of a run in one process).
const savedEnv = {
  CORVI_HOST_RUNTIME: process.env.CORVI_HOST_RUNTIME,
};
const restoreEnv = (): void => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};
process.env.CORVI_HOST_RUNTIME = "node";
const changeId = "REG-IO";
/** A change's key in the registry. */
const keyOf = (id: string): OwnerKey => ownerKey(changeOwner(id));
const ids = (): string[] => registry.records(keyOf(changeId)).map((record) => record.id);

afterAll(async () => {
  await stopHostTerminals(changeOwner(changeId));
  await closeLocalWorker();
  await rm(dir, { recursive: true, force: true });
  restoreEnv();
});

test("a new window opens where the active shell is, not where it was opened", async () => {
  const here = "REG-HERE";
  const first = await newWindowAsync(changeOwner(here), dir);
  const client = await workerClient(LOCAL_WORKER);
  // As a prompt does after a cd. The sleep keeps the terminal busy, so no prompt comes back to
  // announce the opening directory over the new one.
  await client.write(first.activePane, "printf '\\033]7;file://host/tmp\\007'; sleep 30\n");
  await waitFor(
    "the announced directory",
    async () =>
      (await client.list()).find((entry) => entry.id === first.activePane)?.workingDirectory === "/tmp",
  );
  const second = await newWindowHereAsync(changeOwner(here), dir);
  expect((await client.list()).find((entry) => entry.id === second.activePane)?.cwd).toBe("/tmp");
  // The change env is seeded from the change's own directory whatever directory the shell is in:
  // the CLI finds its change by it.
  const seen: string[] = [];
  client.onData(second.activePane, (data) => seen.push(data.toString()));
  await client.attach(second.activePane, 0);
  await client.write(second.activePane, `echo "ENV-DIR=$CORVI_CHANGE_DIR"\n`);
  await waitFor("the change env", async () => seen.join("").includes(`ENV-DIR=${dir}`));
  await stopHostTerminals(changeOwner(here));
}, 60_000);

test("where a session is, named relative to its change", () => {
  // The change's own root is its directory name; below it, the path relative to the change, which
  // is what a window needs (the change is already the row it sits under).
  expect(placeOf("/c/ID", "/c/ID")).toBe("ID");
  expect(placeOf("/c/ID", "/c/ID/corvi")).toBe("corvi");
  expect(placeOf("/c/ID", "/c/ID/corvi/src/lib")).toBe("corvi/src/lib");
  // Outside the change, or the same place reached by another path: the last segment, never a path
  // that says nothing.
  expect(placeOf("/c/ID", "/Users/me/corvi")).toBe("corvi");
  expect(placeOf("/private/tmp/c/ID", "/tmp/c/ID/corvi")).toBe("corvi");
  expect(placeOf("/c/ID", undefined)).toBeUndefined();
  expect(placeOf("/c/ID", "")).toBeUndefined();

  // The page shows the path a window's place is rather than the segment a name can spare: the same
  // change-relative form inside the change, and the absolute path for a pane outside it.
  expect(whereOf("/c/ID", "/c/ID")).toBe("ID");
  expect(whereOf("/c/ID", "/c/ID/corvi/src/lib")).toBe("corvi/src/lib");
  expect(whereOf("/c/ID", "/Users/me/corvi")).toBe("/Users/me/corvi");
  expect(whereOf("/c/ID", undefined)).toBeUndefined();
});

test("a registry file from before workers is read as the local worker's, and written as version 2", async () => {
  const path = join(stateDir(), "terminal-windows.json");
  const file = Bun.file(path);
  const before = (await file.exists()) ? await file.text() : undefined;
  const key = ownerKey(changeOwner("REG-V1"));
  try {
    await mkdir(stateDir(), { recursive: true });
    await Bun.write(
      path,
      JSON.stringify({
        version: 1,
        changes: {
          "REG-V1": [
            { id: "w-v1", kind: "host", panes: ["w-v1"], activePane: "w-v1", active: true, activity: false },
          ],
        },
        closed: ["w-v1-closed"],
      }),
    );
    const [record] = registry.records(key);
    expect(record).toMatchObject({ id: "w-v1", worker: LOCAL_WORKER, backend: "host" });
    expect(registry.closedSessions()).toEqual([{ id: "w-v1-closed", worker: LOCAL_WORKER }]);
    // The next write is the new shape, whole: the closed ids with it.
    registry.save(key, [{ ...record!, activity: true }]);
    const written = JSON.parse(await Bun.file(path).text()) as {
      version: number;
      changes: Record<string, Record<string, unknown>[]>;
      closed: unknown[];
    };
    expect(written.version).toBe(2);
    expect(written.changes["REG-V1"]?.[0]).toMatchObject({ worker: "local", backend: "host" });
    expect(written.changes["REG-V1"]?.[0]).not.toHaveProperty("kind");
    expect(written.closed).toEqual([{ id: "w-v1-closed", worker: "local" }]);
  } finally {
    if (before === undefined) await rm(path, { force: true });
    else await Bun.write(path, before);
  }
});

test("a closed session is forgotten only when its own worker no longer lists it", () => {
  const remote = WorkerId.make("mac-studio");
  const onlyLocal = (worker: WorkerId): boolean => worker === LOCAL_WORKER;
  markClosed("closed-here", LOCAL_WORKER);
  markClosed("closed-away", remote);
  markClosed("closed-lingering", LOCAL_WORKER);
  try {
    // The local worker answered, and still lists one of its two; the other worker was not asked.
    pruneClosedSessions(new Set(["closed-lingering"]), onlyLocal);
    expect(isClosedSession("closed-here")).toBe(false);
    expect(isClosedSession("closed-lingering")).toBe(true);
    expect(isClosedSession("closed-away")).toBe(true);
    expect(registry.closedSessions()).toContainEqual({ id: "closed-away", worker: remote });
  } finally {
    // Every worker answers without these three: they go, and no other test's tombstone with them.
    const others = registry.closedSessions().flatMap(({ id }) => (id.startsWith("closed-") ? [] : [id]));
    pruneClosedSessions(new Set(others), () => true);
  }
  expect(isClosedSession("closed-away")).toBe(false);
  expect(isClosedSession("closed-lingering")).toBe(false);
});

test("the file keeps owner keys under `changes`, its name from before owners existed", async () => {
  const key = ownerKey(orchestratorOwner("REG-WS"));
  const record: registry.WindowRecord = {
    id: "w-reg-orchestrator",
    worker: LOCAL_WORKER,
    backend: "host",
    panes: ["w-reg-orchestrator"],
    activePane: "w-reg-orchestrator",
    active: true,
    activity: false,
    createdAt: new Date().toISOString(),
  };
  try {
    registry.save(key, [record]);
    const file = JSON.parse(await Bun.file(join(stateDir(), "terminal-windows.json")).text()) as {
      changes?: Record<string, { id: string }[]>;
    };
    // A server from before this name change still reads what this one writes, and the other way.
    expect(file.changes?.["orchestrator/REG-WS"]?.map((one) => one.id)).toEqual([record.id]);
    expect(registry.records(key)).toEqual([record]);
    expect(registry.owners()).toContain(key);
  } finally {
    registry.remove(key);
  }
  expect(registry.records(key)).toEqual([]);
});

test("a window you open leads the row; select and move mutate it", async () => {
  const first = await newWindowAsync(changeOwner(changeId), dir);
  const second = await newWindowAsync(changeOwner(changeId), dir);
  let records = registry.records(keyOf(changeId));
  // The newest one is the one you are looking at, so it is the row's first.
  expect(records.map((record) => record.id)).toEqual([second.id, first.id]);
  expect(records.filter((record) => record.active)).toHaveLength(1);
  expect(records.find((record) => record.active)?.id).toBe(second.id);

  // Selecting is not opening: the row keeps its order and only the active flag moves.
  await selectWindowByIdAsync(changeOwner(changeId), first.id);
  records = registry.records(keyOf(changeId));
  expect(records.map((record) => record.id)).toEqual([second.id, first.id]);
  expect(records[0]?.active).toBe(false);
  expect(records[1]?.active).toBe(true);

  await moveWindowAsync(changeOwner(changeId), 0, 1);
  expect(ids()).toEqual([first.id, second.id]);

  // A fresh read sees the same list: what a restart's rebuild starts from.
  expect(
    registry
      .read()
      .owners.get(keyOf(changeId))
      ?.map((record) => record.id),
  ).toEqual([first.id, second.id]);
}, 30_000);

test("a window can be named from its record: trimmed, persisted, cleared, and only while it exists", async () => {
  const namedChange = "REG-RENAME";
  const window = await newWindowAsync(changeOwner(namedChange), dir);
  const stored = (): registry.WindowRecord | undefined =>
    registry.records(keyOf(namedChange)).find((record) => record.id === window.id);

  await renameWindowAsync(changeOwner(namedChange), window.id, "  build logs  ");
  expect(stored()).toBeDefined();
  expect(stored()?.title).toBe("build logs");
  // A fresh read (what a restart's rebuild starts from) and the presented list both keep it: the
  // name belongs to the window, so the shell need not know it.
  const windows = await listWindowsAsync(changeOwner(namedChange));
  expect(windows.find((entry) => entry.id === window.id)).toMatchObject({
    label: "build logs",
    title: "build logs",
  });
  expect(stored()?.title).toBe("build logs");

  // Blank means "use the default again": the record carries no title and the file keeps no key.
  await renameWindowAsync(changeOwner(namedChange), window.id, "   ");
  expect(stored()).toBeDefined();
  expect(stored()?.title).toBeUndefined();
  const file = JSON.parse(await Bun.file(join(stateDir(), "terminal-windows.json")).text()) as {
    readonly changes: Record<string, { readonly id: string; readonly title?: string }[]>;
  };
  expect(file.changes[namedChange]?.find((entry) => entry.id === window.id)).not.toHaveProperty("title");
  expect(
    (await listWindowsAsync(changeOwner(namedChange))).find((entry) => entry.id === window.id)?.title,
  ).toBeUndefined();

  // The writer caps as the reader does: a caller that skips the route cannot store a name the
  // next read would silently shrink.
  await renameWindowAsync(changeOwner(namedChange), window.id, "y".repeat(WINDOW_TITLE_MAX + 10));
  expect(stored()?.title).toBe("y".repeat(WINDOW_TITLE_MAX));

  // A window that is not there is an error, exactly as selecting one by id is.
  await expect(renameWindowAsync(changeOwner(namedChange), "w-missing", "x")).rejects.toThrow(
    /no window w-missing/,
  );
  await stopHostTerminals(changeOwner(namedChange));
}, 60_000);

test("naming a script window leaves its script label alone", async () => {
  // `label` is what makes a window a script run (`@corvi_command`); a name is a separate fact, so
  // renaming one must not stop it being presented as a command window.
  const namedChange = "REG-RENAME-ACTION";
  const action = await newWindowRunningAsync(changeOwner(namedChange), dir, "sleep 30", {
    announce: { label: "Build", notify: false },
  });
  await renameWindowAsync(changeOwner(namedChange), action, "Release build");
  const record = registry.records(keyOf(namedChange)).find((entry) => entry.id === action)!;
  expect(record.label).toBe("Build");
  expect(record.title).toBe("Release build");
  expect((await listWindowsAsync(changeOwner(namedChange))).find((entry) => entry.id === action)?.label).toBe(
    "Release build",
  );
  await stopHostTerminals(changeOwner(namedChange));
}, 60_000);

test("a harness window opened for the user is the active tab, not a background one", async () => {
  const changeId = "REG-HARNESS-ACTIVE";
  const id = await newWindowRunningAsync(changeOwner(changeId), dir, "sleep 30", {
    intent: "activate",
    harness: "workspace:review",
    announce: { label: "Review environment", notify: false },
  });
  const windows = await listWindowsAsync(changeOwner(changeId));
  expect(windows.find((window) => window.id === id)?.active).toBe(true);
  expect(windows.find((window) => window.id === id)?.harness).toBe("workspace:review");
  await stopHostTerminals(changeOwner(changeId));
}, 60_000);

test("closing a terminal that ended by itself keeps how it ended; one closed alive was closed", async () => {
  const client = await workerClient(LOCAL_WORKER);
  const sessionOf = async (id: string): Promise<SessionInfo | undefined> =>
    (await client.list()).find((session) => session.id === id);
  const closings = {
    window: closeWindowAsync,
    change: (owner: ReturnType<typeof changeOwner>) => stopHostTerminals(owner),
  };
  for (const [name, close] of Object.entries(closings)) {
    const owner = changeOwner(`REG-ENDED-${name}`);
    const failed = await newWindowRunningAsync(owner, dir, "exit 3", {
      keepOpen: true,
      announce: { label: "Tests", notify: true },
    });
    const alive = await newWindowRunningAsync(owner, dir, "sleep 600", {
      announce: { label: "Server", notify: false },
    });
    await waitFor("the command to end", async () => (await sessionOf(failed))?.alive === false);
    await close(owner, failed);
    await close(owner, alive);
    await waitFor("the close to land", async () => (await sessionOf(alive))?.alive === false);
    // A read of the windows prunes the closed ones: the answer is still there after it.
    expect(await listWindowsAsync(owner)).toEqual([]);
    expect(endedEvent((await sessionOf(failed))!)?.title).toBe('Script "Tests" ended with exit code 3');
    expect(endedEvent((await sessionOf(alive))!)?.title).toBe('Script "Server" was closed');
  }
}, 60_000);

test("a window opened to resume a session has it open before its agent reports", async () => {
  const owner = changeOwner("REG-RESUME");
  const id = await newWindowRunningAsync(owner, dir, "sleep 30", {
    intent: "activate",
    agent: "opencode",
    agentSession: { harness: "opencode", sessionId: "ses_1" },
  });
  const window = (await listWindowsAsync(owner)).find((entry) => entry.id === id);
  expect(window?.agentSessions).toEqual([{ pane: id, harness: "opencode", sessionId: "ses_1" }]);
  await stopHostTerminals(owner);
}, 60_000);

test("a report that says nothing new leaves the registry as it is, whichever split pane reports", async () => {
  const key = keyOf("REG-AGENT-SPLIT");
  registry.save(key, [
    {
      id: "a",
      worker: LOCAL_WORKER,
      backend: "host",
      panes: ["p1", "p2"],
      activePane: "p1",
      active: true,
      activity: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  const one = { incarnation: 1, harness: "pi", sessionId: "s-1" } as const;
  const two = { incarnation: 1, harness: "claude", sessionId: "s-2" } as const;
  registry.saveAgentSession(key, "p2", two);
  registry.saveAgentSession(key, "p1", one);
  const before = registry.records(key);
  expect(before[0]?.agentSessions).toEqual([
    { pane: "p1", ...one },
    { pane: "p2", ...two },
  ]);
  registry.saveAgentSession(key, "p1", one);
  expect(registry.records(key)).toEqual(before);
  registry.saveAgentSession(key, "p1", undefined);
  expect(registry.records(key)[0]?.agentSessions).toEqual([{ pane: "p2", ...two }]);
  registry.remove(key);
});

test("a session is not open in a pane that ended, nor in another incarnation of it", async () => {
  const owner = changeOwner("REG-AGENT-ENDED");
  const agentSession = { harness: "pi", sessionId: "p-1" } as const;
  const shown = async (id: string): Promise<unknown> => {
    const window = (await listWindowsAsync(owner)).find((entry) => entry.id === id);
    if (window === undefined) throw new Error(`no window ${id}`);
    return window.agentSessions;
  };
  const live = await newWindowRunningAsync(owner, dir, "sleep 30", { agentSession });
  expect(await shown(live)).toEqual([{ pane: live, ...agentSession }]);
  const recorded = registry.records(ownerKey(owner)).find((record) => record.id === live)?.agentSessions?.[0];
  if (recorded === undefined) throw new Error("the session was not recorded");
  registry.saveAgentSession(ownerKey(owner), live, {
    ...agentSession,
    incarnation: recorded.incarnation + 1,
  });
  expect(await shown(live)).toBeUndefined();

  // Kept open after its end: the window is still there, its agent is not.
  const kept = await newWindowRunningAsync(owner, dir, "true", { keepOpen: true, agentSession });
  await waitFor("the kept pane to end", async () =>
    (await (await workerClient(LOCAL_WORKER)).list()).some(
      (session) => session.id === kept && !session.alive,
    ),
  );
  expect(await shown(kept)).toBeUndefined();
  await stopHostTerminals(owner);
}, 60_000);

test("the first, split and action panes all carry their harness key", async () => {
  const change = "REG-HARNESS";
  const pane = async (): Promise<{ harness: string }> => ({ harness: "workspace:review" });
  // The first window is opened explicitly, the way the "+" dialog does it, with the harness the
  // provider resolves.
  await newWindowAsync(changeOwner(change), dir, { cols: 80, rows: 24 }, pane);
  let windows = await listWindowsAsync(changeOwner(change));
  expect(windows[0]?.harness).toBe("workspace:review");

  await splitPaneAsync(changeOwner(change), windows[0]!.id, "down", pane);
  windows = await listWindowsAsync(changeOwner(change));
  expect(windows[0]?.harness).toBe("workspace:review");

  const action = await newWindowRunningAsync(changeOwner(change), dir, "sleep 30", {
    harness: "workspace:action",
  });
  windows = await listWindowsAsync(changeOwner(change));
  expect(windows.find((entry) => entry.id === action)?.harness).toBe("workspace:action");
  await stopHostTerminals(changeOwner(change));
}, 60_000);

test("a launched agent pane presents as an idle agent, while split and shell panes stay plain terminals", async () => {
  const change = "REG-AGENT-LAUNCH";
  const pane = async (): Promise<{ harness: string }> => ({ harness: "builtin:antigravity" });
  const shell = await newWindowAsync(changeOwner(change), dir, { cols: 80, rows: 24 }, pane);
  const agentId = await newWindowRunningAsync(changeOwner(change), dir, "sleep 30", {
    harness: "builtin:antigravity",
    agent: "antigravity",
    intent: "activate",
    announce: { label: "Antigravity", notify: false },
  });

  let windows = await listWindowsAsync(changeOwner(change));
  expect(windows.find((entry) => entry.id === shell.id)).toMatchObject({
    icon: "terminal",
    agent: false,
  });
  expect(windows.find((entry) => entry.id === agentId)).toMatchObject({
    label: "Antigravity",
    icon: "agent",
    state: "idle",
    busy: false,
    agent: true,
    working: false,
    attention: false,
  });

  // Splitting the agent window focuses a plain shell pane, which has no agent metadata.
  await splitPaneAsync(changeOwner(change), agentId, "down", pane);
  windows = await listWindowsAsync(changeOwner(change));
  expect(windows.find((entry) => entry.id === agentId)).toMatchObject({
    icon: "terminal",
    agent: false,
  });
  await stopHostTerminals(changeOwner(change));
}, 60_000);

test("a shell in a checkout keeps the change root as its context", async () => {
  const changeId = "REG-CHECKOUT";
  const checkout = join(dir, "checkout-dir");
  const out = join(dir, "change-dir.txt");
  await mkdir(checkout, { recursive: true });
  const window = await newWindowAsync(
    changeOwner(changeId),
    checkout,
    { cols: 80, rows: 24 },
    undefined,
    dir,
  );
  const client = await workerClient(LOCAL_WORKER);
  await client.write(window.activePane, `printf '%s' "$CORVI_CHANGE_DIR" > '${out}'\n`);
  await waitFor(
    "the env file",
    async () =>
      (await Bun.file(out)
        .text()
        .catch(() => "")) === dir,
  );
  await stopHostTerminals(changeOwner(changeId));
}, 60_000);

test("a command window in a checkout seeds its env from the change root", async () => {
  const changeId = "REG-COMMAND-CHECKOUT";
  const checkout = join(dir, "checkout-command");
  const out = join(dir, "command-change-dir.txt");
  await mkdir(checkout, { recursive: true });
  await newWindowRunningAsync(changeOwner(changeId), checkout, `printf '%s' "$CORVI_CHANGE_DIR" > '${out}'`, {
    cwd: checkout,
    envDir: dir,
    env: {},
  });
  await waitFor(
    "the command's env file",
    async () =>
      (await Bun.file(out)
        .text()
        .catch(() => "")) === dir,
  );
  await stopHostTerminals(changeOwner(changeId));
}, 60_000);

test("the current pane's directory is what the harness window's current choice resolves", async () => {
  const changeId = "REG-CURRENT";
  const checkout = join(dir, "checkout-current");
  await mkdir(checkout, { recursive: true });
  await newWindowAsync(changeOwner(changeId), checkout, { cols: 80, rows: 24 }, undefined, dir);
  await waitFor(
    "the pane cwd",
    async () => (await currentPaneDirectory(changeOwner(changeId), dir)) === checkout,
  );
  expect(await currentPaneDirectory(changeOwner(changeId), dir)).toBe(checkout);
  await stopHostTerminals(changeOwner(changeId));
}, 60_000);

test("a pane warning is written as an inert comment, never run", async () => {
  const warningChange = "REG-WARNING";
  const marker = join(dir, "executed.txt");
  const alive = join(dir, "alive.txt");
  const window = await newWindowAsync(changeOwner(warningChange), dir);
  await writeToPane(window.activePane, `touch '${marker}'`);
  const client = await workerClient(LOCAL_WORKER);
  // End the comment and let the shell report itself; the warning's text must never run. The shell
  // reads its input in order, so once it has run the line after the warning, a warning that ran
  // would already have made its file.
  await client.write(window.activePane, "\n");
  await client.write(window.activePane, `echo ALIVE > '${alive}'\n`);
  await waitFor(
    "the shell to run the line after the warning",
    () => Bun.file(alive).exists(),
    budget(30_000),
  );
  expect(await Bun.file(marker).exists()).toBe(false);
  await stopHostTerminals(changeOwner(warningChange));
}, 60_000);

test("a window's extra environment reaches the process it runs", async () => {
  const envChange = "REG-ENV";
  const out = join(dir, "env.txt");
  await newWindowRunningAsync(changeOwner(envChange), dir, `printf '%s' "$PI_CODING_AGENT_DIR" > '${out}'`, {
    env: { PI_CODING_AGENT_DIR: "/tmp/generated-harness" },
  });
  await waitFor(
    "the env file",
    async () =>
      (await Bun.file(out)
        .text()
        .catch(() => "")) === "/tmp/generated-harness",
  );
  await stopHostTerminals(changeOwner(envChange));
}, 60_000);

test("a background window does not take the active one; explicit creation does", async () => {
  const backgroundChange = "REG-INTENT";
  const explicit = await newWindowAsync(changeOwner(backgroundChange), dir);
  // A script run opens in the background: it must leave the current terminal selected.
  const background = await newWindowRunningAsync(changeOwner(backgroundChange), dir, "sleep 30", {});
  let records = registry.records(keyOf(backgroundChange));
  expect(records.find((record) => record.id === explicit.id)?.active).toBe(true);
  expect(records.find((record) => record.id === background)?.active).toBe(false);

  // The strip's new-window control is explicit: its window becomes the active one and leads the
  // row, while the background window stays at the end where it was added.
  const chosen = await newWindowAsync(changeOwner(backgroundChange), dir);
  records = registry.records(keyOf(backgroundChange));
  expect(records.find((record) => record.id === chosen.id)?.active).toBe(true);
  expect(records.find((record) => record.id === explicit.id)?.active).toBe(false);
  expect(records.map((record) => record.id)).toEqual([chosen.id, explicit.id, background]);
  await stopHostTerminals(changeOwner(backgroundChange));
}, 60_000);

test("select-window-by-id selects exactly that window; a missing id is a failure", async () => {
  const byIdChange = "REG-BY-ID";
  const first = await newWindowAsync(changeOwner(byIdChange), dir);
  const second = await newWindowAsync(changeOwner(byIdChange), dir);
  expect(registry.records(keyOf(byIdChange)).find((record) => record.active)?.id).toBe(second.id);

  // The stable id picks the first window even though the second is the active one and leads the
  // row.
  await selectWindowByIdAsync(changeOwner(byIdChange), first.id);
  expect(registry.records(keyOf(byIdChange)).find((record) => record.active)?.id).toBe(first.id);

  // A window that is not there is an error, never a fallback to whatever is at index 0.
  await expect(selectWindowByIdAsync(changeOwner(byIdChange), "w-missing")).rejects.toThrow(
    /no window w-missing/,
  );
  expect(registry.records(keyOf(byIdChange)).find((record) => record.active)?.id).toBe(first.id);
  await stopHostTerminals(changeOwner(byIdChange));
}, 60_000);

test("a background window is still a usable default when none was active", async () => {
  const backgroundChange = "REG-BG-FIRST";
  const background = await newWindowRunningAsync(changeOwner(backgroundChange), dir, "sleep 30", {});
  const records = registry.records(keyOf(backgroundChange));
  expect(records.map((record) => record.id)).toEqual([background]);
  expect(records.filter((record) => record.active)).toHaveLength(1);
  expect(records[0]?.active).toBe(true);
  await stopHostTerminals(changeOwner(backgroundChange));
}, 60_000);

test("a read rebuilds from the live host sessions and keeps the persisted order", async () => {
  const before = ids();
  await listWindowsAsync(changeOwner(changeId));
  expect(ids()).toEqual(before);
}, 30_000);

test("a window holds panes: split adds and focuses one, focus-pane moves, close-pane removes", async () => {
  const window = await newWindowAsync(changeOwner(changeId), dir);
  let record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  expect(record.panes).toEqual([window.id]);
  expect(record.activePane).toBe(window.id);

  await splitPaneAsync(changeOwner(changeId), window.id, "right");
  record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  expect(record.panes).toHaveLength(2);
  const pane = record.panes.find((entry) => entry !== window.id)!;
  // The window id is stable; the new pane is the focused one.
  expect(record.id).toBe(window.id);
  expect(record.activePane).toBe(pane);

  await focusPaneAsync(changeOwner(changeId), window.id, window.id);
  expect(registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)?.activePane).toBe(
    window.id,
  );

  // Closing the split pane leaves the window with its first pane, and still the current one: only a
  // window that goes hands the active flag on.
  await closePaneAsync(changeOwner(changeId), window.id, pane);
  record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  expect(record.panes).toEqual([window.id]);
  expect(record.active).toBe(true);

  // Closing the last pane drops the window.
  await closePaneAsync(changeOwner(changeId), window.id, window.id);
  expect(registry.records(keyOf(changeId)).some((entry) => entry.id === window.id)).toBe(false);
}, 60_000);

test("a split window is busy while any pane runs something, the focused one or not", async () => {
  const window = await newWindowAsync(changeOwner(changeId), dir);
  // The split takes the focus, so the first pane is the one in the background.
  await splitPaneAsync(changeOwner(changeId), window.id, "right");
  const busy = async (): Promise<boolean | undefined> =>
    (await listWindowsAsync(changeOwner(changeId))).find((entry) => entry.id === window.id)?.busy;
  // Both panes at a prompt: nothing would be lost.
  await waitFor("both panes at a prompt", async () => (await busy()) === false, 15_000);
  const client = await workerClient(LOCAL_WORKER);
  await client.write(window.id, "sleep 60\n");
  await waitFor("the background pane's command to count", async () => (await busy()) === true, 15_000);
  // An agent's turn in the background pane is the window's too: the power rule reads `working`.
  await markState(window.id, "working");
  const windows = await listWindowsAsync(changeOwner(changeId));
  expect(windows.find((entry) => entry.id === window.id)?.working).toBe(true);
  // The power rule lists the window as an agent at work, so the machine does not count down.
  expect(isQuiet(agentStates(windows, []))).toBe(false);
  await closeWindowAsync(changeOwner(changeId), window.id);
}, 60_000);

test("a shell split beside a script run is not the run: the window is idle once the run ends", async () => {
  const change = "REG-BUSY-ACTION";
  const action = await newWindowRunningAsync(changeOwner(change), dir, "sleep 6", {
    announce: { label: "Build", notify: false },
  });
  await splitPaneAsync(changeOwner(change), action, "right");
  const busy = async (): Promise<boolean | undefined> =>
    (await listWindowsAsync(changeOwner(change))).find((entry) => entry.id === action)?.busy;
  // The run is still going, in the pane that is no longer focused.
  await waitFor("the run to count while it goes", async () => (await busy()) === true, 5_000);
  // Its end leaves only the split shell, at a prompt: nothing still runs.
  await waitFor("the run to end and the window to read idle", async () => (await busy()) === false, 15_000);
  await stopHostTerminals(changeOwner(change));
}, 60_000);

test("closing a window ends every pane in it and leaves the others; closing it again is nothing", async () => {
  const other = await newWindowAsync(changeOwner(changeId), dir);
  const window = await newWindowAsync(changeOwner(changeId), dir);
  const pane = await splitPaneAsync(changeOwner(changeId), window.id, "right");
  await closeWindowAsync(changeOwner(changeId), window.id);
  expect(ids()).not.toContain(window.id);
  expect(ids()).toContain(other.id);
  await waitFor(
    "both panes to end",
    async () =>
      !(await (await workerClient(LOCAL_WORKER)).list()).some(
        (session) => session.alive && (session.id === window.id || session.id === pane),
      ),
    15_000,
  );
  await closeWindowAsync(changeOwner(changeId), window.id);
  expect((await listWindowsAsync(changeOwner(changeId))).map((entry) => entry.id)).toContain(other.id);
  await closeWindowAsync(changeOwner(changeId), other.id);
}, 60_000);

test("closing the active window selects its neighbour, not the row's first", async () => {
  const neighbourChange = "REG-NEIGHBOUR";
  const owner = changeOwner(neighbourChange);
  const activeId = (): string | undefined =>
    registry.records(keyOf(neighbourChange)).find((record) => record.active)?.id;
  // Each window you open leads the row: the row reads third, second, first.
  const first = await newWindowAsync(owner, dir);
  const second = await newWindowAsync(owner, dir);
  const third = await newWindowAsync(owner, dir);
  expect(registry.records(keyOf(neighbourChange)).map((record) => record.id)).toEqual([
    third.id,
    second.id,
    first.id,
  ]);
  await selectWindowByIdAsync(owner, second.id);
  await closeWindowAsync(owner, second.id);
  expect(activeId()).toBe(first.id);
  // A read rebuilds against the live host and keeps that choice.
  await listWindowsAsync(owner);
  expect(activeId()).toBe(first.id);
  // The last of the row closes: the one to its left takes over.
  await closeWindowAsync(owner, first.id);
  expect(activeId()).toBe(third.id);
  await stopHostTerminals(owner);
}, 60_000);

test("closing the last pane does not resurrect the window while its pty lingers", async () => {
  // A command that ignores SIGHUP: `pty.kill()` cannot end it promptly, so its host session stays
  // alive after the close. It exits on its own after ~2 s.
  const ready = join(dir, "lingering-ready.txt");
  const id = await newWindowRunningAsync(
    changeOwner(changeId),
    dir,
    `trap '' HUP; echo ready > ${ready}; i=0; while [ $i -lt 20 ]; do sleep 0.1; i=$((i+1)); done`,
    {},
  );
  // The trap must be installed before the signal, or the default SIGHUP ends the shell first.
  await waitFor("the shell to ignore SIGHUP", async () => await Bun.file(ready).exists(), budget(15_000));
  await closePaneAsync(changeOwner(changeId), id, id);
  expect(registry.records(keyOf(changeId)).some((entry) => entry.id === id)).toBe(false);
  // The tombstone is persisted with the registry, so a restart does not re-adopt the lingering pty.
  expect(registry.closedSessions()).toContainEqual({ id, worker: LOCAL_WORKER });
  // The lingering session is alive; a rebuild must not re-adopt it and recreate the window.
  expect(
    (await (await workerClient(LOCAL_WORKER)).list()).some((entry) => entry.id === id && entry.alive),
  ).toBe(true);
  const windows = await listWindowsAsync(changeOwner(changeId));
  expect(windows.some((window) => window.id === id)).toBe(false);
  expect(registry.records(keyOf(changeId)).some((entry) => entry.id === id)).toBe(false);

  // It ignores SIGHUP, so only its own loop ends it; wait for that here rather than leaving a
  // live session for the lifecycle stop below (which cannot kill it) to race.
  await waitFor(
    "the lingering session to exit on its own",
    async () =>
      (await (await workerClient(LOCAL_WORKER)).list()).every((entry) => entry.id !== id || !entry.alive),
    budget(15_000),
  );
}, 60_000);

test("adopts a live pane whose window exists, so a crash mid-split leaves no orphan", async () => {
  const window = await newWindowAsync(changeOwner(changeId), dir);
  // A split that opened its host session but crashed before saving its record: the pane's metadata
  // names the window, so a rebuild adopts it instead of leaving an invisible, immortal shell.
  const orphan = randomUUID();
  await (
    await workerClient(LOCAL_WORKER)
  ).open(orphan, {
    cwd: dir,
    command: ["/bin/sh"],
    cols: 80,
    rows: 24,
    metadata: { change: changeId, window: window.id, pane: orphan },
  });
  await listWindowsAsync(changeOwner(changeId));
  const record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  expect(record.panes).toContain(orphan);
  expect(record.activePane).not.toBe(orphan); // adoption does not steal the focus
}, 60_000);

test("keeps a window whose other panes exit while a split is in flight", async () => {
  const window = await newWindowAsync(changeOwner(changeId), dir);
  // The split's session exists (metadata names the window) but the window's own pane exits before
  // the split's record is saved. The record would otherwise drop and orphan the new shell.
  const orphan = randomUUID();
  await (
    await workerClient(LOCAL_WORKER)
  ).open(orphan, {
    cwd: dir,
    command: ["/bin/sh"],
    cols: 80,
    rows: 24,
    metadata: { change: changeId, window: window.id, pane: orphan },
  });
  await (await workerClient(LOCAL_WORKER)).kill(window.id);
  await waitFor(
    "the window's first pane to exit",
    async () =>
      (await (await workerClient(LOCAL_WORKER)).list()).some(
        (entry) => entry.id === window.id && !entry.alive,
      ),
    15_000,
  );
  await listWindowsAsync(changeOwner(changeId));
  const record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  expect(record.panes).toEqual([orphan]);
}, 60_000);

test("closing the first pane of a split keeps the window id and releases the first pane's screen", async () => {
  const window = await newWindowRunningAsync(changeOwner(changeId), dir, "echo KEEPME; sleep 30", {
    keepOpen: true,
    announce: { label: "Kept", notify: false },
  });
  await splitPaneAsync(changeOwner(changeId), window, "right");
  const first = window; // the first pane's session id is the window id
  expect(isKeptOpen(keyOf(changeId), first)).toBe(true);

  await closePaneAsync(changeOwner(changeId), window, first);
  const record = registry.records(keyOf(changeId)).find((entry) => entry.id === window)!;
  // The window id is stable; the closed first pane's screen is released, the survivor's is kept.
  expect(record.panes).not.toContain(first);
  expect(isKeptOpen(keyOf(changeId), first)).toBe(false);
  expect(isKeptOpen(keyOf(changeId), record.activePane)).toBe(true);
}, 60_000);

test("the socket resolves the pane it names, not the active one", async () => {
  const window = await newWindowAsync(changeOwner(changeId), dir);
  await splitPaneAsync(changeOwner(changeId), window.id, "right");
  const record = registry.records(keyOf(changeId)).find((entry) => entry.id === window.id)!;
  const firstPane = record.panes[0]!;
  const secondPane = record.panes[1]!;
  expect(record.activePane).toBe(secondPane); // the split is focused

  const { closeAttachments, flushScreens } = await import("@corvi/terminals/node/session");
  const { openSession } = await import("../src/terminals/server/window-session.ts");
  // The page names the first pane; the session it gets is that pane's, not the active one.
  const session = await openSession(changeOwner(changeId), { cols: 80, rows: 24 }, firstPane);
  expect(session.sessionId).toBe(firstPane);
  flushScreens();
  closeAttachments();
}, 60_000);

test("a named pane that is gone is refused; no other session is attached or created", async () => {
  const staleChange = "REG-STALE";
  const window = await newWindowAsync(changeOwner(staleChange), dir);
  const before = await (await workerClient(LOCAL_WORKER)).list();
  const beforeIds = new Set(before.map((session) => session.id));

  const { closeAttachments, flushScreens } = await import("@corvi/terminals/node/session");
  const { openSession } = await import("../src/terminals/server/window-session.ts");
  // An explicitly named pane that no longer exists fails closed: it must not attach the active
  // window and must not start a shell.
  await expect(openSession(changeOwner(staleChange), { cols: 80, rows: 24 }, "w-gone-pane")).rejects.toThrow(
    /no live pane w-gone-pane/,
  );

  const after = await (await workerClient(LOCAL_WORKER)).list();
  expect(after.filter((session) => !beforeIds.has(session.id))).toEqual([]);
  expect(registry.records(keyOf(staleChange)).find((record) => record.id === window.id)?.panes).toEqual([
    window.id,
  ]);

  // The ordinary unnamed attach keeps its behavior: the active pane.
  const session = await openSession(changeOwner(staleChange), { cols: 80, rows: 24 });
  expect(session.sessionId).toBe(window.id);
  flushScreens();
  closeAttachments();
  await stopHostTerminals(changeOwner(staleChange));
}, 60_000);

test("a window created and gone between two looks is still announced", async () => {
  const blinking = "REG-BLINK";
  // A watcher reads every change and drops registry entries for the ones that no longer exist;
  // this file's changes live only in the registry, so its prune is put back before the next test.
  const saved = registry.read();
  const news: string[] = [];
  const watcher = Effect.runFork(watch((entry) => news.push(entry.event)));
  try {
    // The watcher's first look is its greeting: it starts with nothing remembered and says what it
    // can see. Waiting for it is what makes the state before the window the one it has sampled.
    await waitFor(
      "the watcher's first look",
      async () => news.filter((event) => event === "windows").length === 1,
      budget(15_000),
    );
    // A window that exists for less than one of the watcher's intervals: by its next look the
    // state is the one it already saw, so a comparison of sampled states can never mention it.
    // Only the creation's own word can, and that is what this pins.
    await newWindowRunningAsync(changeOwner(blinking), dir, "true", { intent: "background" });
    await waitFor(
      "the news after the creation",
      async () => news.filter((event) => event === "windows").length > 1,
      budget(5_000),
    );
  } finally {
    await Effect.runPromise(Fiber.interrupt(watcher));
    await stopHostTerminals(changeOwner(blinking));
    for (const [key, records] of saved.owners) registry.save(key, records);
  }
}, 60_000);

test("a run whose window closes with it is announced once, and only when it ended by itself", async () => {
  const closing = changeOwner("REG-CLOSING");
  const saved = registry.read();
  const run = (label: string, command: string): Promise<string> =>
    newWindowRunningAsync(closing, dir, command, {
      keepOpen: "on-failure",
      announce: { label, notify: true },
    });
  const dead = async (id: string): Promise<boolean> =>
    (await (await workerClient(LOCAL_WORKER)).list()).some((session) => session.id === id && !session.alive);
  const early = await run("Early", "true");
  await waitFor("the early run to end", () => dead(early), budget(15_000));

  const news: { event: string; data?: string }[] = [];
  const labels = (): string[] =>
    news
      .filter((entry) => entry.event === "notify")
      .map((entry) => (JSON.parse(entry.data ?? "{}") as { label: string }).label);
  const looks = (): number => news.filter((entry) => entry.event === "windows").length;
  const watcher = Effect.runFork(watch((entry) => news.push(entry)));
  try {
    await waitFor("the watcher's first look", async () => looks() > 0, budget(15_000));
    // That look also read the runs that had already ended, and seeded them unannounced.
    const closed = await run("Closed", "sleep 60");
    await closePaneAsync(closing, closed, closed);
    await waitFor("the closed run to end", () => dead(closed), budget(15_000));
    await run("First", "true");
    await waitFor("the first run's notice", async () => labels().includes("First"), budget(15_000));
    // A later run's notice shows the watcher looked again: the first one is not said twice.
    await run("Second", "true");
    await waitFor("the second run's notice", async () => labels().includes("Second"), budget(15_000));
    expect(labels()).toEqual(["First", "Second"]);
  } finally {
    await Effect.runPromise(Fiber.interrupt(watcher));
    await stopHostTerminals(closing);
    for (const [key, records] of saved.owners) registry.save(key, records);
  }
}, 90_000);

test("completing/cancelling a change stops its host sessions through the lifecycle service", async () => {
  expect(ids().length).toBeGreaterThan(0);
  // The product's own stop (the `TerminalSessions` capability `completeChange`/`cancelChange`
  // call), not the raw windows helper: this is the path a completed change takes.
  await Effect.runPromise(
    Effect.provide(
      Effect.flatMap(TerminalSessions, (sessions) =>
        sessions.stop(changeId as Parameters<typeof sessions.stop>[0]),
      ),
      terminalSessionsLayer,
    ),
  );
  expect(registry.records(keyOf(changeId))).toEqual([]);
  // The host sessions are killed, not merely forgotten.
  await waitFor(
    "the change's host sessions to be gone",
    async () =>
      (await (await workerClient(LOCAL_WORKER)).list()).every(
        (session) => session.metadata?.change !== changeId || !session.alive,
      ),
    budget(15_000),
  );
}, 60_000);

test("a background shell that prints lights its window until it is selected; an agent's or a subagent's does not", async () => {
  const change = "REG-OUTPUT";
  const owner = changeOwner(change);
  const back = await newWindowAsync(owner, dir);
  const agent = await newWindowRunningAsync(owner, dir, "while :; do echo busy; sleep 0.1; done", {
    agent: "pi",
  });
  const subagent = await newSubagentWindowAsync(owner, {
    changeDir: dir,
    cwd: dir,
    subagentId: "reviewer",
    label: "reviewer",
    command: ["/bin/sh", "-c", "while :; do echo busy; sleep 0.1; done"],
  });
  await newWindowAsync(owner, dir); // in front of them all
  const activityOf = async (id: string): Promise<boolean | undefined> =>
    (await listWindowsAsync(owner)).find((entry) => entry.id === id)?.activity;
  const client = await workerClient(LOCAL_WORKER);
  const printed = async (id: string): Promise<number> =>
    (await client.list()).find((session) => session.id === id)?.lastSeq ?? 0;
  // The prompt has been drawn and read as already there.
  await waitFor("the background shell at its prompt", async () => (await printed(back.id)) > 0, 15_000);
  await activityOf(back.id);

  await client.write(back.id, "echo news\n");
  await waitFor("the bell", async () => (await activityOf(back.id)) === true, 15_000);
  // The agent's window printed all along, between reads that saw it.
  for (const id of [agent, subagent]) {
    const before = await printed(id);
    await waitFor("the agent to print more", async () => (await printed(id)) > before, 15_000);
    expect(await activityOf(id)).toBe(false);
  }

  await selectWindowByIdAsync(owner, back.id);
  expect(await activityOf(back.id)).toBe(false);
  await stopHostTerminals(owner);
}, 60_000);
