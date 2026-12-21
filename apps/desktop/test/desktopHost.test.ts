import { expect, test, mock } from "bun:test";
import { rm } from "node:fs/promises";
import {
  DEFAULT_BACKGROUND,
  readThemeBackground,
  validHexColor,
  writeThemeBackground,
} from "../src/electron/theme-bg.ts";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * The Electron host's click-back: the page's registered handler must receive the source the
 * notification carried — including when the click arrives before the page has mounted its
 * handler, which the preload's pending slot holds. `electron` is mocked; nothing else about the
 * preload is.
 */
type Open = (change: string, window: string, source?: string) => void;
type Listener = (event: unknown, change: string, window: string, source?: string) => void;

let listener: Listener | undefined;
let textSizeListener: ((event: unknown, change: string) => void) | undefined;
let leaderListener: (() => void) | undefined;
type Exposed = {
  onTextSize: (callback: (change: string) => void) => void;
  onLeader: (callback: () => void) => void;
  readBrowserTab: (guestId: number, kind: string) => Promise<unknown>;
  onOpenWindow: (callback: Open) => void;
  setZoom: (factor: number) => void;
};
let exposed: Exposed | undefined;
const sent: unknown[][] = [];
const invoked: unknown[][] = [];

mock.module("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, value: unknown) => {
      exposed = value as Exposed;
    },
  },
  ipcRenderer: {
    on: (channel: string, callback: never) => {
      if (channel === "corvi:text-size") textSizeListener = callback;
      else if (channel === "corvi:leader") leaderListener = callback;
      else if (channel === "corvi:open-window") listener = callback;
    },
    invoke: (...message: unknown[]) => {
      invoked.push(message);
      return Promise.resolve(undefined);
    },
    send: (...message: unknown[]) => {
      sent.push(message);
    },
  },
}));

await import("../src/electron/preload.ts");

test("a click before the page registers is held, source and all, and flushed once", () => {
  const seen: [string, string, string | undefined][] = [];
  // The main process can call back before the page's handler exists (a fresh launch, a reload).
  listener!(null, "NOTIF-1", "w-0", "remote-client");

  const open: Open = (change, window, source) => seen.push([change, window, source]);
  exposed!.onOpenWindow(open);
  expect(seen).toEqual([["NOTIF-1", "w-0", "remote-client"]]);

  // The pending slot is spent: registering again does not replay the held click.
  exposed!.onOpenWindow(open);
  expect(seen).toHaveLength(1);
});

test("a click-back carries the source the notice came from", () => {
  const seen: [string, string, string | undefined][] = [];
  exposed!.onOpenWindow((change, window, source) => seen.push([change, window, source]));

  listener!(null, "NOTIF-1", "w-1", "remote-client");
  expect(seen).toEqual([["NOTIF-1", "w-1", "remote-client"]]);

  // A local notice has no source, and still opens.
  listener!(null, "NOTIF-1", "w-2");
  expect(seen[1]).toEqual(["NOTIF-1", "w-2", undefined]);
});

test("a text-size chord from a browser tab reaches the page once, however often it registers", () => {
  // Before the page listens there is nothing to resize.
  textSizeListener!(null, "larger");
  const seen: string[] = [];
  exposed!.onTextSize((change) => seen.push(change));
  exposed!.onTextSize((change) => seen.push(change));
  textSizeListener!(null, "smaller");
  expect(seen).toEqual(["smaller"]);
});

test("the leader chord from a browser tab reaches the page once, however often it registers", () => {
  // Before the page listens there is no mode to open.
  leaderListener!();
  let seen = 0;
  exposed!.onLeader(() => seen++);
  exposed!.onLeader(() => seen++);
  leaderListener!();
  expect(seen).toBe(1);
});

test("a read of a browser tab asks the main process, naming the guest and what to read", async () => {
  await exposed!.readBrowserTab(7, "text");
  expect(invoked).toContainEqual(["corvi:read-tab", 7, "text"]);
});

test("the page's zoom is sent to the main process", () => {
  exposed!.setZoom(1.25);
  expect(sent).toContainEqual(["corvi:zoom", 1.25]);
});

test("cold-launch theme background persists valid hex and falls back to Dusk otherwise", async () => {
  const dir = await testTempDir("theme-bg");
  try {
    expect(readThemeBackground(dir)).toBe(DEFAULT_BACKGROUND);
    expect(validHexColor("#112233")).toBe("#112233");
    expect(validHexColor("not-a-color")).toBeUndefined();
    expect(writeThemeBackground("javascript:alert(1)", dir)).toBe(false);
    expect(readThemeBackground(dir)).toBe(DEFAULT_BACKGROUND);

    expect(writeThemeBackground("#000000", dir)).toBe(true);
    expect(readThemeBackground(dir)).toBe("#000000");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
