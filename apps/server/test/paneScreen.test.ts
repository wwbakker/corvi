import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { Effect } from "effect";

import type { TerminalScreenDto } from "@corvi/contracts/api";
import { closeHostClient } from "@corvi/terminals/node/host-connection";
import { closeAttachments } from "@corvi/terminals/node/session";
import { clearSnapshots } from "@corvi/terminals/node/snapshots";

import { changeOwner, orchestratorOwner, type TerminalOwner } from "../src/terminals/server/owner.ts";
import { paneScreen, screenLinesOf, type ScreenTarget } from "../src/terminals/server/pane-screen.ts";
import { listWindowsAsync } from "../src/terminals/server/window-reads.ts";
import {
  closeWindowAsync,
  newSubagentWindowAsync,
  newWindowRunningAsync,
  splitPaneAsync,
} from "../src/terminals/server/windows.ts";
import { testTempDir, waitFor } from "./helpers.ts";

/**
 * Which pane a screen read means: the active window, one named by its window or pane id, a
 * subagent's, live or ended, and never another owner's. Against a real host, as the panes are.
 */
const savedRuntime = process.env.CORVI_HOST_RUNTIME;
let dir: string;

beforeAll(async () => {
  process.env.CORVI_HOST_RUNTIME = "node";
  await closeHostClient();
  dir = await testTempDir("pane-screen");
});

afterEach(() => {
  closeAttachments();
  clearSnapshots();
});

afterAll(async () => {
  await closeHostClient();
  await rm(dir, { recursive: true, force: true });
  if (savedRuntime === undefined) delete process.env.CORVI_HOST_RUNTIME;
  else process.env.CORVI_HOST_RUNTIME = savedRuntime;
});

const read = (owner: TerminalOwner, target: ScreenTarget, lines = 0): Promise<TerminalScreenDto> =>
  Effect.runPromise(paneScreen(owner, target, lines));

const failure = async (owner: TerminalOwner, target: ScreenTarget): Promise<unknown> =>
  Effect.runPromise(Effect.flip(paneScreen(owner, target, 0)));

/** A window that prints `text` and stays; answers its id once the text is drawn. */
const windowShowing = async (
  owner: TerminalOwner,
  text: string,
  intent: "activate" | "background",
): Promise<string> => {
  const before = new Set((await listWindowsAsync(owner)).map((window) => window.id));
  await newWindowRunningAsync(owner, dir, `echo ${text}; sleep 60`, {
    cwd: dir,
    envDir: dir,
    intent,
  });
  const id = (await listWindowsAsync(owner)).find((window) => !before.has(window.id))!.id;
  await waitFor(
    `${text} on the screen`,
    async () => (await read(owner, { window: id })).screen.includes(text),
    25_000,
  );
  return id;
};

test("a read takes the active window, or the one it names, and selects nothing", async () => {
  const owner = changeOwner("SCREEN-1");
  const active = await windowShowing(owner, "FRONT", "activate");
  const back = await windowShowing(owner, "BACK", "background");

  expect(await read(owner, "active")).toMatchObject({ window: active, screen: ["FRONT"] });
  expect(await read(owner, { window: back })).toMatchObject({ window: back, screen: ["BACK"] });
  expect((await listWindowsAsync(owner)).find((window) => window.active)?.id).toBe(active);

  // A split window reads as its focused pane. Its first pane has the window's own id, so only
  // naming it as a pane reaches it.
  const split = await splitPaneAsync(owner, active, "right");
  expect(await read(owner, { window: active })).toMatchObject({ window: active, pane: split });
  expect(await read(owner, { pane: active })).toMatchObject({ pane: active, screen: ["FRONT"] });
  expect(await failure(owner, { pane: "w-nothing" })).toMatchObject({
    message: "no pane w-nothing in change SCREEN-1",
  });
}, 90_000);

test("a window that is not the owner's is not found, and never answered with another", async () => {
  const other = await windowShowing(changeOwner("SCREEN-OTHER"), "PRIVATE", "activate");
  const owner = changeOwner("SCREEN-2");
  expect(await failure(owner, "active")).toMatchObject({
    _tag: "NotFoundError",
    message: "no terminal window in change SCREEN-2",
  });
  await windowShowing(owner, "MINE", "activate");
  for (const window of [other, "w-nothing"]) {
    expect(await failure(owner, { window })).toMatchObject({
      _tag: "NotFoundError",
      message: `no window ${window} in change SCREEN-2`,
    });
  }
}, 90_000);

test("a window that ended reads as what it last showed, until that is forgotten", async () => {
  const owner = changeOwner("SCREEN-ENDED");
  const id = await windowShowing(owner, "GOODBYE", "activate");
  await closeWindowAsync(owner, id);
  await waitFor("the end", async () => (await read(owner, { window: id })).ended !== undefined, 25_000);
  expect(await read(owner, { window: id })).toMatchObject({ window: id, screen: ["GOODBYE"] });

  closeAttachments();
  expect(await failure(owner, { window: id })).toMatchObject({
    _tag: "NotFoundError",
    message: expect.stringContaining("what it showed is no longer kept"),
  });
}, 90_000);

test("a subagent is read by its id: its live window, else the last that ended", async () => {
  const owner = changeOwner("SCREEN-SUB");
  const open = (command: string): Promise<string> =>
    newSubagentWindowAsync(owner, {
      changeDir: dir,
      cwd: dir,
      subagentId: "rev-1",
      label: "Reviewer",
      command: ["sh", "-c", command],
    });
  const target = { subagent: "rev-1" };
  expect(await failure(owner, target)).toMatchObject({
    _tag: "NotFoundError",
    message: expect.stringContaining("subagent rev-1 has no window"),
  });

  await open("echo CRASHED; exit 3");
  await waitFor("the crash", async () => (await read(owner, target)).ended !== undefined, 25_000);
  expect(await read(owner, target)).toMatchObject({ screen: ["CRASHED"], ended: { exitCode: 3 } });

  await open("echo AGAIN; sleep 60");
  await waitFor("the new window", async () => (await read(owner, target)).screen.includes("AGAIN"), 25_000);
  expect((await read(owner, target)).ended).toBeUndefined();
}, 90_000);

test("the orchestrator's pane is its workspace's", async () => {
  const owner = orchestratorOwner("work");
  expect(await failure(owner, "active")).toMatchObject({
    message: "no terminal window in the orchestrator of work",
  });
  await windowShowing(owner, "ORCHESTRATING", "activate");
  expect((await read(owner, "active")).screen).toEqual(["ORCHESTRATING"]);
  expect(await failure(orchestratorOwner("home"), "active")).toMatchObject({ _tag: "NotFoundError" });
}, 90_000);

test("lines is a plain whole number up to the limit", async () => {
  const lines = (query: string): Promise<unknown> =>
    Effect.runPromise(Effect.result(screenLinesOf(`http://corvi/screen${query}`)));
  expect(await lines("")).toMatchObject({ _tag: "Success", success: 0 });
  expect(await lines("?lines=1000")).toMatchObject({ _tag: "Success", success: 1000 });
  for (const bad of ["abc", "0x10", "1e2", "1.5", "-1", "1001", ""]) {
    expect(await lines(`?lines=${bad}`)).toMatchObject({ _tag: "Failure" });
  }
});
