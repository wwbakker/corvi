import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { budget, poll, waitFor } from "@corvi/test-support/wait";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostEvent, PluginContext } from "../src/host.ts";
import plugin from "../src/index.ts";
import { created, delivered, ended, queued, started } from "./events.ts";

/** The whole plugin as opencode runs it, on a fake opencode and a `corvi` that records its calls. */

let root = "";
const VARIABLES = ["PATH", "CORVI_SESSION_ID", "OPENCODE_SESSION_ID", "CORVI_SUBAGENT_ID", "CORVI_QUESTIONS"];
const saved = new Map(VARIABLES.map((name) => [name, process.env[name]]));

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "opencode-plugin-test-"));
  await writeFile(
    join(root, "corvi"),
    `#!/bin/sh\n[ "$2" = clear ] && [ -e '${join(root, "slow")}' ] && sleep 2.5\necho "$*" >> '${join(root, "calls")}'\n`,
  );
  await chmod(join(root, "corvi"), 0o755);
});
beforeEach(async () => {
  for (const name of VARIABLES.slice(1)) delete process.env[name];
  process.env.PATH = `${root}:${saved.get("PATH") ?? ""}`;
  process.env.CORVI_SESSION_ID = "w-1";
  await writeFile(join(root, "calls"), "");
});
afterAll(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});

const calls = async (): Promise<readonly string[]> =>
  (await readFile(join(root, "calls"), "utf8")).split("\n").filter((line) => line !== "");

const reaches = async (last: string): Promise<void> => {
  const read = await poll(
    async () => (await calls()).at(-1),
    (call) => call === last,
    budget(5_000),
    10,
  );
  expect(read).toBe(last);
};

/** A fake opencode: `emit` reaches every subscription, as opencode's events reach every instance. */
const fakeOpencode = (
  parents: Readonly<Record<string, string>> = {},
): {
  readonly context: PluginContext;
  readonly emit: (...events: readonly HostEvent[]) => void;
  readonly listening: () => number;
  /** End every subscription, as a stream that breaks off does. */
  readonly breakOff: () => void;
} => {
  const listeners = new Set<(event: HostEvent) => void>();
  const ends = new Set<() => void>();
  const context: PluginContext = {
    event: {
      subscribe: ({ signal }) => ({
        [Symbol.asyncIterator]: () => {
          const waiting: HostEvent[] = [];
          let wake = (): void => {};
          let over = false;
          const listener = (event: HostEvent): void => {
            waiting.push(event);
            wake();
          };
          listeners.add(listener);
          const end = (): void => {
            over = true;
            listeners.delete(listener);
            ends.delete(end);
            wake();
          };
          ends.add(end);
          signal.addEventListener("abort", end);
          return {
            next: async () => {
              while (waiting.length === 0 && !over) await new Promise<void>((resolve) => (wake = resolve));
              const value = waiting.shift();
              return value === undefined ? { done: true, value } : { done: false, value };
            },
          };
        },
      }),
    },
    session: {
      get: async ({ sessionID }) => ({
        id: sessionID,
        ...(parents[sessionID] === undefined ? {} : { parentID: parents[sessionID] }),
      }),
      prompt: async () => ({ id: "m" }),
    },
  };
  return {
    context,
    emit: (...events: readonly HostEvent[]) => {
      for (const event of events) for (const listener of listeners) listener(event);
    },
    listening: () => listeners.size,
    breakOff: () => {
      for (const end of [...ends]) end();
    },
  };
};

const run = [queued("ses_1", "m1"), started("ses_1"), delivered("ses_1", "m1"), ended("ses_1")];

test("one instance reports for the process, and another takes over when it is cleaned up", async () => {
  const opencode = fakeOpencode();
  const first = await plugin.setup(opencode.context);
  const second = await plugin.setup(opencode.context);
  await reaches("status waiting --name opencode");
  expect(opencode.listening()).toBe(1);
  opencode.emit(created("ses_1"), ...run);
  await reaches("status waiting --reason done --name opencode --agent-session ses_1");

  await first();
  expect(await calls()).toContain("status clear");
  await reaches("status waiting --name opencode");
  expect(opencode.listening()).toBe(1);

  await second();
  expect((await calls()).at(-1)).toBe("status clear");
  expect(opencode.listening()).toBe(0);
});

test("a session made before the plugin loaded is looked up, so a subagent's is not the pane's", async () => {
  const opencode = fakeOpencode({ ses_1: "ses_root" });
  const stop = await plugin.setup(opencode.context);
  await reaches("status waiting --name opencode");
  opencode.emit(started("ses_1"));
  await reaches("status working --name opencode");
  opencode.emit(ended("ses_1"));
  // Not `done`: no turn of the user's ended.
  await reaches("status waiting --name opencode");
  await stop();
});

test("outside a Corvi pane, and in an opencode the pane's own one started, the plugin is silent", async () => {
  const opencode = fakeOpencode();
  process.env.OPENCODE_SESSION_ID = "ses_outer";
  await (
    await plugin.setup(opencode.context)
  )();
  delete process.env.OPENCODE_SESSION_ID;
  delete process.env.CORVI_SESSION_ID;
  await (
    await plugin.setup(opencode.context)
  )();
  expect(opencode.listening()).toBe(0);
  expect(await calls()).toEqual([]);
});

test("a takeover waits for a slow last status, and a second cleanup changes nothing", async () => {
  const opencode = fakeOpencode();
  const first = await plugin.setup(opencode.context);
  const second = await plugin.setup(opencode.context);
  await reaches("status waiting --name opencode");
  await writeFile(join(root, "slow"), "");
  // Answers in time for opencode to exit, with the status still on its way.
  await first();
  expect(await calls()).not.toContain("status clear");
  await rm(join(root, "slow"));
  await first();
  await waitFor("the successor's status", async () => (await calls()).length >= 3, budget(5_000));
  expect((await calls()).slice(1)).toEqual(["status clear", "status waiting --name opencode"]);
  await first();
  expect(opencode.listening()).toBe(1);
  await second();
  expect(opencode.listening()).toBe(0);
}, 15_000);

test("a stream that breaks off leaves no stale working, and is taken up again", async () => {
  const opencode = fakeOpencode();
  const stop = await plugin.setup(opencode.context);
  opencode.emit(created("ses_1"), started("ses_1"));
  await reaches("status working --name opencode");
  opencode.breakOff();
  await reaches("status waiting --name opencode");
  await waitFor("the stream to be taken up again", async () => opencode.listening() > 0, budget(5_000));
  // The run was still going: its next step says so.
  opencode.emit({ type: "session.step.started", data: { sessionID: "ses_1" } });
  await reaches("status working --name opencode");
  await stop();
}, 15_000);
