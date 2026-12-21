import { afterAll, expect, test } from "bun:test";
import { LOCAL_WORKER } from "@corvi/contracts/runners";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { parseScriptFile } from "@corvi/scripts-and-prompts/script";

import {
  agentWaits,
  dropHeldStart,
  isAgentHeld,
  openOnceSetUp,
  startHeldNow,
} from "../src/change-workflow/server/held-start.ts";
import { currentDirOf, readChange, writeChange } from "../src/change/server/index.ts";
import { runCreateScriptsFor, runPromptFor, runScriptFor } from "../src/scripts-and-prompts/server/run.ts";
import { convertFeedback } from "../src/feedback/server/convert.ts";
import { createFeedback } from "../src/feedback/server/store.ts";
import type { Change } from "@corvi/changes/record";
import { closeLocalWorker, workerClient } from "@corvi/terminals/node/workers";
import * as registry from "../src/terminals/server/registry.ts";
import { setStatus } from "../src/terminals/server/status.ts";
import { endedRunsAsync, listWindowsAsync, setupRunsAsync } from "../src/terminals/server/window-reads.ts";
import { newWindowAsync } from "../src/terminals/server/windows.ts";
import { configPath, DEFAULT_WORKSPACE, reloadConfigSync } from "../src/workspace/server/index.ts";
import { callGuarded, commitIn, gitRepo, rememberEnv, runSh, testTempDir, waitFor } from "./helpers.ts";
import { changeOwner, ownerKey } from "../src/terminals/server/owner.ts";

/**
 * Script and prompt delivery on host sessions. A script's run opens a host window for the command
 * and the command takes effect; this is the path `deliver.ts` uses once a change's terminals are host sessions.
 *
 * The host must run on Node, so the test points the server's host client at `node`
 * (`CORVI_HOST_RUNTIME`) and shuts it down when it is done — the host outlives a server by design,
 * but a test leaves no process behind.
 */
const own = await testTempDir("run-host");
// The env this file mutates, saved so a co-located test file does not inherit it (bun runs the
// files of a run in one process) — a config path into this file's own directory, deleted
// afterwards, would leave later files writing into nothing.
const restoreEnv = rememberEnv("CORVI_HOST_RUNTIME", "CORVI_CONFIG");
process.env.CORVI_CONFIG = join(own, "config.json");

process.env.CORVI_HOST_RUNTIME = "node";
/** The change's workspace's folder (the default workspace's). */
const workspaceDir = join(own, "workspaces", "default");
await mkdir(join(workspaceDir, "scripts"), { recursive: true });
await mkdir(join(workspaceDir, "prompts"), { recursive: true });
await writeFile(configPath(), "{}");
// Read now: a file run before this one in the process may have left its own config loaded, and
// the change's workspace is looked up in the loaded one.
reloadConfigSync();

/** Which of the two each written id is: what `run` hands it to. */
const typeOfId = new Map<string, "script" | "prompt">();

/** A script or a prompt file of the workspace's, as the Configuration view writes one: a script in
 * `scripts/`, a prompt in `prompts/`. */
const writeRunnableFile = ({
  type,
  id,
  text,
}: {
  readonly type: "script" | "prompt";
  readonly id: string;
  readonly text: string;
}): Effect.Effect<void> =>
  Effect.promise(() => {
    typeOfId.set(id, type);
    return writeFile(join(workspaceDir, `${type}s`, `${id}.${type}.md`), text);
  });

/** Run a written file by its key, as the change's menu would. */
const run = (on: Change, id: string): ReturnType<typeof runScriptFor> =>
  typeOfId.get(id) === "prompt"
    ? runPromptFor(on, `workspace:prompts/${id}`)
    : runScriptFor(on, `workspace:scripts/${id}`);

const change: Change = {
  id: "PROJ-run-host",
  branch: "PROJ-run-host",
  checkouts: [],
  state: "Implementation",
  createdAt: new Date().toISOString(),
};
await mkdir(join(process.env.CORVI_ROOT ?? "", change.id), { recursive: true });

afterAll(async () => {
  await closeLocalWorker();
  await rm(own, { recursive: true, force: true });
  restoreEnv();
});

test("a script runs in a host window and its command takes effect", async () => {
  const stamp = join(own, "script-ran.txt");
  await Effect.runPromise(
    writeRunnableFile({
      type: "script",
      id: "mark",
      text: `---\nlabel: Mark\ntarget: new\n---\necho ran > ${stamp}\n`,
    }),
  );
  const result = await Effect.runPromise(run(change, "mark"));
  expect(result.started).toBe(true);
  expect(result.window?.id).toBeDefined();
  await waitFor(
    "the script's command to write the file",
    async () =>
      (
        await Bun.file(stamp)
          .text()
          .catch(() => "")
      ).trim() === "ran",
    20_000,
  );
  expect((await Bun.file(stamp).text()).trim()).toBe("ran");
}, 30_000);

test("a prompt for the window you are on is refused in a windowless change, and opens no shell", async () => {
  const bare: Change = { ...change, id: "PROJ-run-active-prompt" };
  await mkdir(join(process.env.CORVI_ROOT ?? "", bare.id), { recursive: true });
  await Effect.runPromise(
    writeRunnableFile({
      type: "prompt",
      id: "note",
      text: "---\nlabel: Note\ntarget: active\n---\nhello\n",
    }),
  );
  // A fresh shell is not an agent: pasting the prompt there would hand it to the shell.
  await expect(Effect.runPromise(run(bare, "note"))).rejects.toThrow("no window to run this in");
  expect(await listWindowsAsync(changeOwner(bare.id))).toHaveLength(0);
}, 30_000);

test("a prompt for the window you are on is refused when that window is a shell", async () => {
  const shelled: Change = { ...change, id: "PROJ-run-shell-prompt" };
  await mkdir(join(process.env.CORVI_ROOT ?? "", shelled.id), { recursive: true });
  await newWindowAsync(changeOwner(shelled.id), join(process.env.CORVI_ROOT ?? own, shelled.id));
  await Effect.runPromise(
    writeRunnableFile({
      type: "prompt",
      id: "shell-note",
      text: "---\nlabel: Shell note\ntarget: active\n---\nhello\n",
    }),
  );
  await expect(Effect.runPromise(run(shelled, "shell-note"))).rejects.toThrow(
    /"Shell note" pastes into an agent window; ".*" is a shell/,
  );
}, 30_000);

test("a prompt for the window you are on pastes into the agent there, unsubmitted, and opens no shell", async () => {
  const agented: Change = { ...change, id: "PROJ-run-agent-prompt" };
  await mkdir(join(process.env.CORVI_ROOT ?? "", agented.id), { recursive: true });
  const session = await newWindowAsync(
    changeOwner(agented.id),
    join(process.env.CORVI_ROOT ?? own, agented.id),
  );
  const hostSession = (await (await workerClient(LOCAL_WORKER)).list()).find(
    (entry) => entry.id === session.id,
  );
  expect(hostSession).toBeDefined();
  setStatus(session.id, hostSession!.incarnation, {
    state: "working",
    name: "pi",
    at: new Date().toISOString(),
  });
  await Effect.runPromise(
    writeRunnableFile({
      type: "prompt",
      id: "agent-active-note",
      text: "---\nlabel: Agent active note\ntarget: active\n---\nhello\n",
    }),
  );
  const result = await Effect.runPromise(run(agented, "agent-active-note"));
  expect(result.started).toBe(false);
  expect(result.submitted).toBe(false);
  expect(result.window?.id).toBe(session.id);
  expect(await listWindowsAsync(changeOwner(agented.id))).toHaveLength(1);

  // A command for the window you are on is refused there: an agent is not a shell.
  await Effect.runPromise(
    writeRunnableFile({
      type: "script",
      id: "agent-active-command",
      text: "---\nlabel: Agent active command\ntarget: active\n---\necho no\n",
    }),
  );
  await expect(Effect.runPromise(run(agented, "agent-active-command"))).rejects.toThrow(
    /"Agent active command" runs in a shell; ".*" is an agent window/,
  );
  expect(await listWindowsAsync(changeOwner(agented.id))).toHaveLength(1);
}, 40_000);

test("notify without keepOpen keeps the window, frozen with its label, and fires the notify edge", async () => {
  const stamp = join(own, "frozen-output.txt");
  await Effect.runPromise(
    writeRunnableFile({
      type: "script",
      id: "freeze",
      text: `---\nlabel: Freeze me\ntarget: new\nnotify: true\n---\necho FROZEN-OUTPUT > ${stamp}\n`,
    }),
  );
  const result = await Effect.runPromise(run(change, "freeze"));
  expect(result.started).toBe(true);
  const id = result.window?.id;
  expect(id).toBeDefined();
  // The record carries the announced label, not the raw command text.
  const record = registry.records(ownerKey(changeOwner(change.id))).find((entry) => entry.id === id);
  expect(record?.label).toBe("Freeze me");
  expect(record?.keepOpen).toBe(true);
  expect(record?.notify).toBe(true);

  await waitFor(
    "the command to run",
    async () =>
      (await Bun.file(stamp)
        .text()
        .catch(() => "")) === "FROZEN-OUTPUT\n",
    20_000,
  );
  await waitFor(
    "the retained window to present as finished",
    async () => {
      const frozen = (await listWindowsAsync(changeOwner(change.id))).find((window) => window.id === id);
      return frozen?.attention === true && frozen?.label === "Freeze me" && frozen?.busy === false;
    },
    20_000,
  );
  const frozen = (await listWindowsAsync(changeOwner(change.id))).find((window) => window.id === id);
  expect(frozen?.label).toBe("Freeze me");
  expect(frozen?.note).toContain("exit code 0");
}, 40_000);

test("a notified run with keepOpen: false closes its window on success and keeps a failed one", async () => {
  const runOne = async (id: string, body: string): Promise<string> => {
    await Effect.runPromise(
      writeRunnableFile({
        type: "script",
        id,
        text: `---\nlabel: ${id}\ntarget: new\nnotify: true\nkeepOpen: false\n---\n${body}\n`,
      }),
    );
    const window = (await Effect.runPromise(run(change, id))).window?.id;
    if (window === undefined) throw new Error(`${id} started no window`);
    return window;
  };
  const listed = async (
    id: string,
  ): Promise<Awaited<ReturnType<typeof listWindowsAsync>>[number] | undefined> =>
    (await listWindowsAsync(changeOwner(change.id))).find((window) => window.id === id);

  const good = await runOne("close-good", "sleep 1");
  expect((await listed(good))?.busy).toBe(true);
  await waitFor(
    "the successful run's window to close",
    async () => (await listed(good)) === undefined,
    20_000,
  );
  // Its end is still news: the watcher announces it from the ended session.
  expect((await endedRunsAsync()).some((ended) => ended.label === "close-good")).toBe(true);

  const bad = await runOne("close-bad", "sleep 1; exit 3");
  await waitFor("the failed run to finish", async () => (await listed(bad))?.busy === false, 20_000);
  const failed = await listed(bad);
  expect(failed?.attention).toBe(true);
  expect(failed?.note).toContain("exit code 3");
}, 60_000);

test("a run notified on failure closes silently on success, and keeps and announces a failure", async () => {
  const runOne = async (id: string, body: string): Promise<string> => {
    await Effect.runPromise(
      writeRunnableFile({
        type: "script",
        id,
        text: `---\nlabel: ${id}\ntarget: new\nnotify: on-failure\n---\n${body}\n`,
      }),
    );
    const window = (await Effect.runPromise(run(change, id))).window?.id;
    if (window === undefined) throw new Error(`${id} started no window`);
    return window;
  };
  const listed = async (
    id: string,
  ): Promise<Awaited<ReturnType<typeof listWindowsAsync>>[number] | undefined> =>
    (await listWindowsAsync(changeOwner(change.id))).find((window) => window.id === id);

  const good = await runOne("quiet-good", "sleep 1");
  expect((await listed(good))?.busy).toBe(true);
  await waitFor(
    "the successful run's window to close",
    async () => (await listed(good)) === undefined,
    20_000,
  );
  // Nothing to announce: the ended session does not name it.
  expect((await endedRunsAsync()).some((ended) => ended.label === "quiet-good")).toBe(false);

  const bad = await runOne("quiet-bad", "sleep 1; exit 3");
  await waitFor("the failed run to finish", async () => (await listed(bad))?.busy === false, 20_000);
  const failed = await listed(bad);
  expect(failed?.attention).toBe(true);
  expect(failed?.note).toContain("exit code 3");
}, 60_000);

test("two runs arriving together on a windowless change open one window", async () => {
  const racing: Change = { ...change, id: "PROJ-run-race" };
  await mkdir(join(process.env.CORVI_ROOT ?? "", racing.id), { recursive: true });
  for (const [id, label] of [
    ["race-a", "First"],
    ["race-b", "Second"],
  ] as const) {
    await Effect.runPromise(
      writeRunnableFile({
        type: "script",
        id,
        text: `---\nlabel: ${label}\ntarget: active\n---\necho ${label}\n`,
      }),
    );
  }
  // Both runs find the change windowless before either has opened a window: the find and the
  // create have to be one registry step, or each opens a shell of its own.
  const [first, second] = await Promise.all([
    Effect.runPromise(run(racing, "race-a")),
    Effect.runPromise(run(racing, "race-b")),
  ]);
  const windows = await listWindowsAsync(changeOwner(racing.id));
  expect(windows).toHaveLength(1);
  expect(first.window?.id).toBe(windows[0]?.id);
  expect(second.window?.id).toBe(windows[0]?.id);
  const sessions = (await (await workerClient(LOCAL_WORKER)).list()).filter(
    (entry) => entry.metadata?.change === racing.id && entry.alive,
  );
  expect(sessions).toHaveLength(1);
}, 40_000);

test("an agent-target prompt uses a running host agent window", async () => {
  const session = await newWindowAsync(
    changeOwner(change.id),
    join(process.env.CORVI_ROOT ?? own, change.id),
  );
  const hostSession = (await (await workerClient(LOCAL_WORKER)).list()).find(
    (entry) => entry.id === session.id,
  );
  expect(hostSession).toBeDefined();
  setStatus(session.id, hostSession!.incarnation, {
    state: "working",
    name: "pi",
    at: new Date().toISOString(),
  });

  const stamp = join(own, "agent-note.txt");
  await Effect.runPromise(
    writeRunnableFile({
      type: "prompt",
      id: "agent-note",
      text: `---\nlabel: Agent note\ntarget: agent\n---\necho agent-note > ${stamp}\n`,
    }),
  );
  const result = await Effect.runPromise(run(change, "agent-note"));
  // Delivered into the running agent window, not a window of its own.
  expect(result.started).toBe(false);
  expect(result.window?.id).toBe(session.id);
}, 40_000);

test("an agent prompt with no agent running and no start is refused, and opens no window", async () => {
  const empty: Change = { ...change, id: "PROJ-run-no-agent" };
  await mkdir(join(process.env.CORVI_ROOT ?? "", empty.id), { recursive: true });
  await Effect.runPromise(
    writeRunnableFile({
      type: "prompt",
      id: "unstarted",
      text: "---\nlabel: Unstarted\ntarget: agent\n---\nhello\n",
    }),
  );
  await expect(Effect.runPromise(run(empty, "unstarted"))).rejects.toThrow("no window to run this in");
  expect(await listWindowsAsync(changeOwner(empty.id))).toHaveLength(0);
}, 40_000);

/** A change with one new worktree, as far as `runCreateScriptsFor` reads it: the repository does
 * not exist, so the change has no repository scope and only the workspace's files and the built-ins are discovered. */
const newChange = async (id: string): Promise<Change> => {
  const created: Change = {
    ...change,
    id,
    state: "Ideation",
    checkouts: [{ path: join(own, "absent-repo"), location: "new", branch: { kind: "change" } }],
  };
  await mkdir(join(process.env.CORVI_ROOT ?? "", created.id), { recursive: true });
  return created;
};
/** The checkout `newChange` has, reported as made. */
const checkedOut = [join(own, "absent-repo")];
const writeScript = (id: string, text: string): Promise<void> =>
  Effect.runPromise(Effect.asVoid(writeRunnableFile({ type: "script", id, text })));
/** Take this file's workspace scripts away again, so one test's onCreate files do not run in the
 * next. */
const removeScripts = (...ids: readonly string[]): Promise<void[]> =>
  Promise.all(ids.map((id) => rm(join(workspaceDir, "scripts", `${id}.script.md`), { force: true })));
const fileText = (path: string): Promise<string> =>
  Bun.file(path)
    .text()
    .catch(() => "");

test("a new change's onCreate scripts each run once in a window of their own, and no other script runs", async () => {
  const created = await newChange("PROJ-run-on-create");
  const stamp = join(own, "on-create-ran.txt");
  const off = join(own, "on-create-off.txt");
  const elsewhere = join(own, "on-create-other-phase.txt");
  await writeScript(
    "set-up",
    `---\nlabel: Set up\ntarget: new\nkeepOpen: true\nonCreate: true\n---\necho set-up >> ${stamp}\n`,
  );
  await writeScript(
    "set-up-off",
    `---\nlabel: Off\ntarget: new\nonCreate: true\nenabled: false\n---\necho off > ${off}\n`,
  );
  await writeScript(
    "set-up-later",
    `---\nlabel: Later\ntarget: new\nonCreate: true\nphases: [Implementation]\n---\necho later > ${elsewhere}\n`,
  );
  try {
    expect(await Effect.runPromise(runCreateScriptsFor(created, checkedOut))).toEqual([]);
    await waitFor(
      "the onCreate script to run",
      async () => (await fileText(stamp)).trim() === "set-up",
      20_000,
    );
    // The earlier files of this run are not onCreate scripts, and the others are not due: the
    // kept window is the only one started.
    expect((await listWindowsAsync(changeOwner(created.id))).map((window) => window.label)).toEqual([
      "Set up",
    ]);
    expect(await Bun.file(off).exists()).toBe(false);
    expect(await Bun.file(elsewhere).exists()).toBe(false);
  } finally {
    await removeScripts("set-up", "set-up-off", "set-up-later");
  }
}, 30_000);

test("onCreate scripts do not run when no checkout was made, or without a new worktree", async () => {
  const stamp = join(own, "on-create-gated.txt");
  await writeScript("gated", `---\nlabel: Gated\ntarget: new\nonCreate: true\n---\necho gated > ${stamp}\n`);
  try {
    const failed = await newChange("PROJ-run-on-create-failed");
    expect(await Effect.runPromise(runCreateScriptsFor(failed, []))).toEqual([]);
    const inPlace: Change = {
      ...(await newChange("PROJ-run-on-create-in-place")),
      checkouts: [{ path: join(own, "absent-repo"), location: "original", branch: { kind: "current" } }],
    };
    expect(await Effect.runPromise(runCreateScriptsFor(inPlace, checkedOut))).toEqual([]);
    expect(await listWindowsAsync(changeOwner(failed.id))).toHaveLength(0);
    expect(await listWindowsAsync(changeOwner(inPlace.id))).toHaveLength(0);
    expect(await Bun.file(stamp).exists()).toBe(false);
  } finally {
    await removeScripts("gated");
  }
}, 30_000);

test("an onCreate script that cannot start is reported by its label, and the others are still tried", async () => {
  // A completed change has no terminal to run in: each script is refused, and the first refusal
  // does not end the run — the second is tried and reported too, in discovery (name) order.
  const created: Change = {
    ...(await newChange("PROJ-script-on-create-partial")),
    completedAt: new Date().toISOString(),
  };
  await writeScript("a-first", "---\nlabel: First\ntarget: new\nonCreate: true\n---\necho no\n");
  await writeScript("b-second", "---\nlabel: Second\ntarget: new\nonCreate: true\n---\necho no\n");
  try {
    const failures = await Effect.runPromise(runCreateScriptsFor(created, checkedOut));
    expect(failures).toEqual(
      ["First", "Second"].map((label) => ({
        integration: "scripts",
        ok: false,
        error: `${label}: this change is completed: its terminal is gone`,
      })),
    );
    expect(await listWindowsAsync(changeOwner(created.id))).toHaveLength(0);
  } finally {
    await removeScripts("a-first", "b-second");
  }
}, 30_000);

test("creating a change runs a repository's onCreate script in its new worktree, not in one used in place", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const fresh = await gitRepo(own, "fresh-repo");
  const kept = await gitRepo(own, "kept-repo");
  const freshStamp = join(own, "repository-on-create-fresh.txt");
  const keptStamp = join(own, "repository-on-create-kept.txt");
  for (const [repo, stamp] of [
    [fresh, freshStamp],
    [kept, keptStamp],
  ] as const) {
    await mkdir(join(repo, ".corvi", "scripts"), { recursive: true });
    await writeFile(
      join(repo, ".corvi", "scripts", "set-up.script.md"),
      `---\nlabel: Set up\ntarget: new\nonCreate: true\n---\npwd > ${stamp} && cd {checkout} && pwd > ${stamp}.checkout\n`,
    );
    await runSh(["git", "add", "."], repo);
    await commitIn(repo, "set-up script");
  }
  const response = await callGuarded(changeRoutes, "POST", "/api/changes", {
    body: {
      id: "PROJ-run-on-create-route",
      state: "Ideation",
      checkouts: [
        { path: fresh, location: "new", branch: { kind: "change" } },
        { path: kept, location: "original", branch: { kind: "current" } },
      ],
    },
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { provision: readonly { integration: string; ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toEqual([]);
  await waitFor(
    "the new worktree's onCreate script to run",
    async () => (await fileText(freshStamp)) !== "",
    20_000,
  );
  // It runs from the change's directory, as a script from the menu does.
  expect((await fileText(freshStamp)).trim()).toBe(
    join(process.env.CORVI_ROOT ?? "", "PROJ-run-on-create-route"),
  );
  // ...and names its own checkout with {checkout}, whatever the clone is called.
  await waitFor(
    "the script to reach its checkout",
    async () => (await fileText(`${freshStamp}.checkout`)) !== "",
    20_000,
  );
  expect((await fileText(`${freshStamp}.checkout`)).trim()).toBe(
    join(process.env.CORVI_ROOT ?? "", "PROJ-run-on-create-route", "fresh-repo"),
  );
  expect(await Bun.file(keptStamp).exists()).toBe(false);
}, 60_000);

test("converting feedback into a change runs its new worktree's onCreate script too", async () => {
  const repo = await gitRepo(own, "feedback-repo");
  const stamp = join(own, "feedback-on-create.txt");
  await mkdir(join(repo, ".corvi", "scripts"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "scripts", "set-up.script.md"),
    `---\nlabel: Set up\ntarget: new\nonCreate: true\n---\necho converted > ${stamp}\n`,
  );
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "set-up script");
  const entry = await Effect.runPromise(
    createFeedback({
      description: "Set up a converted change",
      source: "agent",
      metadata: {
        workspace: DEFAULT_WORKSPACE.id,
        repositories: [{ path: repo, location: "new", branch: { kind: "change" } }],
      },
    }),
  );
  await Effect.runPromise(convertFeedback(DEFAULT_WORKSPACE.id, entry.id));
  await waitFor(
    "the converted change's onCreate script to run",
    async () => (await fileText(stamp)).trim() === "converted",
    20_000,
  );
}, 60_000);

/** A repository whose own kept `onCreate` script adds a line to `stamp` each time it runs: what
 * the tests of a worktree made after creation count. */
const repositoryWithSetUp = async (name: string, stamp: string): Promise<string> => {
  const repo = await gitRepo(own, name);
  await mkdir(join(repo, ".corvi", "scripts"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "scripts", "set-up.script.md"),
    `---\nlabel: Set up\ntarget: new\nkeepOpen: true\nonCreate: true\n---\necho ran >> ${stamp}\n`,
  );
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "set-up script");
  return repo;
};
const runsIn = async (stamp: string): Promise<number> =>
  (await fileText(stamp)).split("\n").filter((line) => line === "ran").length;
const newSpec = (path: string) => ({ path, location: "new", branch: { kind: "change" } }) as const;
const createThrough = async (
  id: string,
  checkouts: readonly ReturnType<typeof newSpec>[],
): Promise<Change> => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const response = await callGuarded(changeRoutes, "POST", "/api/changes", {
    body: { id, state: "Ideation", checkouts },
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { change: Change; provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toEqual([]);
  return body.change;
};

test("a repository added to a change later has its new worktree set up, and the others are not set up again", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const firstStamp = join(own, "added-later-first.txt");
  const addedStamp = join(own, "added-later-added.txt");
  const first = await repositoryWithSetUp("first-repo", firstStamp);
  const added = await repositoryWithSetUp("added-repo", addedStamp);
  const created = await createThrough("PROJ-run-on-create-added", [newSpec(first)]);
  await waitFor("the first worktree's set-up", async () => (await runsIn(firstStamp)) === 1, 20_000);

  const response = await callGuarded(changeRoutes, "POST", "/api/changes/:id/repos", {
    params: { id: created.id },
    body: { checkouts: [newSpec(first), newSpec(added)] },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toEqual([]);
  await waitFor("the added worktree's set-up", async () => (await runsIn(addedStamp)) === 1, 20_000);
  // The edit answers after its scripts started: two kept windows, the creation's and the added
  // repository's, and no second run in the worktree that was already there.
  expect(await listWindowsAsync(changeOwner(created.id))).toHaveLength(2);
  expect(await runsIn(firstStamp)).toBe(1);
}, 60_000);

test("a repository added later in place runs no set-up: its checkout is the user's own", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const firstStamp = join(own, "in-place-later-first.txt");
  const keptStamp = join(own, "in-place-later-kept.txt");
  const first = await repositoryWithSetUp("in-place-first-repo", firstStamp);
  const kept = await repositoryWithSetUp("in-place-kept-repo", keptStamp);
  const created = await createThrough("PROJ-run-on-create-in-place-later", [newSpec(first)]);
  await waitFor("the first worktree's set-up", async () => (await runsIn(firstStamp)) === 1, 20_000);

  const response = await callGuarded(changeRoutes, "POST", "/api/changes/:id/repos", {
    params: { id: created.id },
    body: { checkouts: [newSpec(first), { path: kept, location: "original", branch: { kind: "current" } }] },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toEqual([]);
  // The edit answers after any script it starts has its window: only the creation's is there.
  expect(await listWindowsAsync(changeOwner(created.id))).toHaveLength(1);
  expect(await Bun.file(keptStamp).exists()).toBe(false);
  expect(await runsIn(firstStamp)).toBe(1);
}, 60_000);

test("a worktree the card's retry makes is set up, as one made at creation is", async () => {
  const { default: git } = await import("../src/integrations/git/index.ts");
  const stamp = join(own, "retried.txt");
  const repo = await repositoryWithSetUp("retried-repo", stamp);
  const created = await createThrough("PROJ-run-on-create-retried", [newSpec(repo)]);
  await waitFor("the creation's set-up", async () => (await runsIn(stamp)) === 1, 20_000);
  // The worktree goes, so the card offers "Create worktree" for it.
  const worktree = join(process.env.CORVI_ROOT ?? "", created.id, "retried-repo");
  await runSh(["git", "worktree", "remove", "--force", worktree], repo);

  const card = git.cards[0];
  if (card?.run === undefined) throw new Error("the git card has no actions");
  await Effect.runPromise(card.run(created, "add", repo));
  await waitFor("the retried worktree's set-up", async () => (await runsIn(stamp)) === 2, 20_000);
  expect(existsSync(join(worktree, ".git"))).toBe(true);
}, 60_000);

/** Make a repository's next checkout fail: it gets an `origin` that is not there, so the fetch every
 * checkout starts with does not answer. Returns the repair, after which a retry succeeds. */
const breakCheckout = async (repo: string): Promise<() => Promise<unknown>> => {
  await runSh(["git", "remote", "add", "origin", join(own, "no-such-origin.git")], repo);
  return () => runSh(["git", "remote", "remove", "origin"], repo);
};

test("a worktree made beside a checkout that failed at creation is set up, and the retry sets up only its own", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const { default: git } = await import("../src/integrations/git/index.ts");
  const madeStamp = join(own, "beside-made.txt");
  const failedStamp = join(own, "beside-failed.txt");
  const made = await repositoryWithSetUp("beside-made-repo", madeStamp);
  const failed = await repositoryWithSetUp("beside-failed-repo", failedStamp);
  const repair = await breakCheckout(failed);

  // The failing one first: it must not stop what comes after it either.
  const response = await callGuarded(changeRoutes, "POST", "/api/changes", {
    body: {
      id: "PROJ-run-on-create-beside",
      state: "Ideation",
      checkouts: [newSpec(failed), newSpec(made)],
    },
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    change: Change;
    provision: readonly { ok: boolean; error?: string }[];
  };
  const problems = body.provision.filter((result) => !result.ok);
  expect(problems).toHaveLength(1);
  expect(problems[0]?.error).toStartWith("beside-failed-repo: fetch failed");
  await waitFor("the made worktree's set-up", async () => (await runsIn(madeStamp)) === 1, 20_000);
  // Creation answers after its scripts have their windows: only the made worktree's is there.
  expect(await listWindowsAsync(changeOwner(body.change.id))).toHaveLength(1);
  expect(await runsIn(failedStamp)).toBe(0);

  await repair();
  const card = git.cards[0];
  if (card?.run === undefined) throw new Error("the git card has no actions");
  await Effect.runPromise(card.run(body.change, "add", failed));
  await waitFor("the retried worktree's set-up", async () => (await runsIn(failedStamp)) === 1, 20_000);
  expect(await listWindowsAsync(changeOwner(body.change.id))).toHaveLength(2);
  expect(await runsIn(madeStamp)).toBe(1);
}, 60_000);

test("a repository added beside one whose checkout fails is set up", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const firstStamp = join(own, "edit-first.txt");
  const madeStamp = join(own, "edit-made.txt");
  const failedStamp = join(own, "edit-failed.txt");
  const first = await repositoryWithSetUp("edit-first-repo", firstStamp);
  const made = await repositoryWithSetUp("edit-made-repo", madeStamp);
  const failed = await repositoryWithSetUp("edit-failed-repo", failedStamp);
  await breakCheckout(failed);
  const created = await createThrough("PROJ-run-on-create-edit-beside", [newSpec(first)]);
  await waitFor("the first worktree's set-up", async () => (await runsIn(firstStamp)) === 1, 20_000);

  const response = await callGuarded(changeRoutes, "POST", "/api/changes/:id/repos", {
    params: { id: created.id },
    body: { checkouts: [newSpec(first), newSpec(failed), newSpec(made)] },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toHaveLength(1);
  await waitFor("the added worktree's set-up", async () => (await runsIn(madeStamp)) === 1, 20_000);
  expect(await listWindowsAsync(changeOwner(created.id))).toHaveLength(2);
  expect(await runsIn(firstStamp)).toBe(1);
  expect(await runsIn(failedStamp)).toBe(0);
}, 60_000);

test("reopening a cancelled change sets its worktrees up again", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const stamp = join(own, "reopened.txt");
  const repo = await repositoryWithSetUp("reopened-repo", stamp);
  const created = await createThrough("PROJ-run-on-create-reopened", [newSpec(repo)]);
  await waitFor("the creation's set-up", async () => (await runsIn(stamp)) === 1, 20_000);

  const cancelled = await callGuarded(changeRoutes, "POST", "/api/changes/:id/cancel", {
    params: { id: created.id },
    body: { force: true },
  });
  expect(cancelled.status).toBe(200);
  const reopened = await callGuarded(changeRoutes, "POST", "/api/changes/:id/reopen", {
    params: { id: created.id },
    body: {},
  });
  expect(reopened.status).toBe(200);
  const body = (await reopened.json()) as { provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toEqual([]);
  await waitFor("the reopened worktree's set-up", async () => (await runsIn(stamp)) === 2, 20_000);
}, 60_000);

test("reopening sets up the worktree it made beside a checkout that failed", async () => {
  const { changeRoutes } = await import("../src/change/routes.ts");
  const madeStamp = join(own, "reopen-made.txt");
  const failedStamp = join(own, "reopen-failed.txt");
  const made = await repositoryWithSetUp("reopen-made-repo", madeStamp);
  const failed = await repositoryWithSetUp("reopen-failed-repo", failedStamp);
  const created = await createThrough("PROJ-run-on-create-reopen-beside", [newSpec(failed), newSpec(made)]);
  await waitFor(
    "the creation's set-ups",
    async () => (await runsIn(madeStamp)) === 1 && (await runsIn(failedStamp)) === 1,
    20_000,
  );
  // Work in both worktrees, so cancelling shelves it and reopening has a shelf for the one that fails.
  for (const name of ["reopen-made-repo", "reopen-failed-repo"]) {
    await writeFile(join(process.env.CORVI_ROOT ?? "", created.id, name, "README.md"), "unfinished\n");
  }
  const cancelled = await callGuarded(changeRoutes, "POST", "/api/changes/:id/cancel", {
    params: { id: created.id },
    body: { force: true },
  });
  expect(cancelled.status).toBe(200);
  await breakCheckout(failed);

  const reopened = await callGuarded(changeRoutes, "POST", "/api/changes/:id/reopen", {
    params: { id: created.id },
    body: {},
  });
  expect(reopened.status).toBe(200);
  const body = (await reopened.json()) as { provision: readonly { ok: boolean }[] };
  expect(body.provision.filter((result) => !result.ok)).toHaveLength(1);
  // Which repositories were checked out is the server's own: the answer keeps its shape.
  expect(body).not.toHaveProperty("checkedOut");
  await waitFor("the reopened worktree's set-up", async () => (await runsIn(madeStamp)) === 2, 20_000);
  // Cancelling ended the creation's windows: the made worktree's is the only one.
  expect(await listWindowsAsync(changeOwner(created.id))).toHaveLength(1);
  expect(await runsIn(failedStamp)).toBe(1);
}, 60_000);

test("the repository's own setup script parses, and runs when a change is created", async () => {
  const text = await Bun.file(join(import.meta.dir, "../../../.corvi/scripts/setup.script.md")).text();
  // A script says nothing of its kind: its extension does.
  expect(text).not.toMatch(/^kind:/m);
  const parsed = parseScriptFile(text);
  if (Result.isFailure(parsed))
    throw new Error(`setup.script.md is not a script: ${parsed.failure.reasons.join("; ")}`);
  expect(parsed.success).toMatchObject({ target: "new", onCreate: true, enabled: true });
  // A setup that worked is not news; one that failed keeps its window and calls you.
  expect(parsed.success).toMatchObject({ notify: "on-failure", keepOpen: false });
  // It names its checkout by placeholder: a clone under another name is set up all the same.
  expect(parsed.success.body.trim()).toBe("cd {checkout} && bun run setup");
});

test("a change's setup reads as running, then as it ended, and a rerun replaces a failure", async () => {
  const created = await newChange("PROJ-setup-state");
  const owner = changeOwner(created.id);
  const gate = join(own, "setup-gate.txt");
  const broken = join(own, "setup-broken.txt");
  await Bun.write(broken, "");
  await writeScript(
    "setup-slow",
    `---\nlabel: Slow\ntarget: new\nonCreate: true\n---\nwhile [ ! -e ${gate} ]; do sleep 0.05; done\n`,
  );
  await writeScript(
    "setup-broken",
    `---\nlabel: Broken\ntarget: new\nnotify: on-failure\nonCreate: true\n---\n[ ! -e ${broken} ] || exit 7\n`,
  );
  const states = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries((await setupRunsAsync(owner)).map((run) => [run.label, run.state]));
  try {
    expect(await states()).toEqual({});
    expect(await Effect.runPromise(runCreateScriptsFor(created, checkedOut))).toEqual([]);
    await waitFor(
      "the broken script to fail beside the running one",
      async () =>
        JSON.stringify(await states()) ===
        JSON.stringify({ Broken: { _tag: "Failed", exitCode: 7 }, Slow: { _tag: "Running" } }),
      20_000,
    );
    await Bun.write(gate, "");
    await rm(broken);
    await Effect.runPromise(runScriptFor(created, "setup-broken"));
    await waitFor(
      "both to have ended well",
      async () =>
        JSON.stringify(await states()) ===
        JSON.stringify({ Broken: { _tag: "Done" }, Slow: { _tag: "Done" } }),
      20_000,
    );
  } finally {
    await removeScripts("setup-slow", "setup-broken");
  }
}, 60_000);

test("an agent held for a setup that never ends opens at the limit, and one for a finished change never", async () => {
  await writeScript("setup-endless", "---\nlabel: Endless\ntarget: new\nonCreate: true\n---\nsleep 600\n");
  try {
    const opened: string[] = [];
    const hold = async (id: string, limitMs: number): Promise<Change> => {
      const created = await newChange(id);
      await Effect.runPromise(writeChange(created));
      expect(await Effect.runPromise(runCreateScriptsFor(created, checkedOut))).toEqual([]);
      const open = openOnceSetUp(created, async () => (opened.push(id), "w-agent"), { limitMs, pollMs: 20 });
      // Asked for twice while it waits, it is still one agent.
      for (let asked = 0; asked < 2; asked += 1)
        expect(await open(changeOwner(id), own, "agent", { cwd: own, env: {} })).toBe("");
      expect(opened).not.toContain(id);
      expect(isAgentHeld(id)).toBe(true);
      return created;
    };
    await hold("PROJ-held-limit", 300);
    await waitFor("the agent to open at the limit", async () => !isAgentHeld("PROJ-held-limit"), 10_000);
    expect(opened).toEqual(["PROJ-held-limit"]);

    // A record that cannot be read does not say the change is over.
    const unreadable = await hold("PROJ-held-unreadable", 1_500);
    const file = join((await Effect.runPromise(currentDirOf(unreadable.id)))!, "change.json");
    expect(existsSync(file)).toBe(true);
    await writeFile(file, "{");
    await waitFor("the agent to open all the same", async () => !isAgentHeld(unreadable.id), 10_000);
    expect(opened).toEqual(["PROJ-held-limit", unreadable.id]);

    const finished = await hold("PROJ-held-finished", 1_500);
    const record = (await Effect.runPromise(readChange(finished.id)))!;
    await Effect.runPromise(writeChange({ ...record, completedAt: new Date().toISOString() }));
    await waitFor("the hold to be over", async () => !isAgentHeld(finished.id), 10_000);
    expect(opened).toEqual(["PROJ-held-limit", unreadable.id]);

    // The user ends the wait: one agent now, or none. The limit is out of reach of both.
    const now = await hold("PROJ-held-now", 600_000);
    expect(agentWaits(now.id)).toBe(true);
    await Effect.runPromise(startHeldNow(now.id));
    // Opening already: too late to drop.
    expect(agentWaits(now.id)).toBe(false);
    await Effect.runPromise(dropHeldStart(now.id));
    await waitFor("the agent to open when asked", async () => !isAgentHeld(now.id), 10_000);
    expect(opened).toEqual(["PROJ-held-limit", unreadable.id, now.id]);

    const dropped = await hold("PROJ-held-dropped", 600_000);
    await Effect.runPromise(dropHeldStart(dropped.id));
    expect(isAgentHeld(dropped.id)).toBe(false);
    expect(opened).not.toContain(dropped.id);
  } finally {
    await removeScripts("setup-endless");
  }
}, 40_000);
