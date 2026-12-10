import { expect, test } from "bun:test";

import {
  BROWSER_PARTITION,
  chromeUserAgent,
  guardGuest,
  guestTextSize,
  isBrowserTabUrl,
  type GuestInput,
  type GuestPreferences,
} from "../src/electron/webview-guard.ts";

/**
 * The browser tabs' guard: what a `<webview>` guest is allowed to be when the page attaches one.
 * Its preferences are forced safe whatever the page asked for, and it attaches only in the tabs'
 * own profile at a web page's address. The rules are plain functions, apart from Electron.
 */

test("a guest's preferences are forced safe: no preload, no node, isolated and sandboxed", () => {
  const preferences: GuestPreferences = {
    preload: "/tmp/evil.js",
    nodeIntegration: true,
    nodeIntegrationInSubFrames: true,
    nodeIntegrationInWorker: true,
    contextIsolation: false,
    sandbox: false,
    webviewTag: true,
    webSecurity: false,
    allowRunningInsecureContent: true,
  };
  expect(guardGuest(preferences, { partition: BROWSER_PARTITION, src: "http://localhost:3000/" })).toBe(true);
  expect(preferences).toEqual({
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  });
});

test("a guest attaches only in the tabs' profile, and only at a web page", () => {
  const attaches = (params: Record<string, string>): boolean => guardGuest({}, params);
  expect(attaches({ partition: BROWSER_PARTITION, src: "https://example.com/" })).toBe(true);
  // Corvi's own session, or any other profile, is not the tabs'.
  expect(attaches({ src: "https://example.com/" })).toBe(false);
  expect(attaches({ partition: "persist:other", src: "https://example.com/" })).toBe(false);
  // Only web pages: not a file, not script, not the app's internals, not nothing.
  for (const src of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://gpu", ""]) {
    expect(attaches({ partition: BROWSER_PARTITION, src })).toBe(false);
  }
});

test("only http and https are a browser tab's addresses", () => {
  expect(isBrowserTabUrl("http://127.0.0.1:5173/app")).toBe(true);
  expect(isBrowserTabUrl("https://github.com/")).toBe(true);
  expect(isBrowserTabUrl("mailto:someone@example.com")).toBe(false);
  expect(isBrowserTabUrl("not a url")).toBe(false);
});

test("a tab introduces itself as Chrome on this system, not as Electron", () => {
  expect(chromeUserAgent("linux", "142.0.7444.59")).toBe(
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  );
  expect(chromeUserAgent("darwin", "142.0.7444.59")).toContain("(Macintosh; Intel Mac OS X 10_15_7)");
  expect(chromeUserAgent("win32", "142.0.7444.59")).toContain("(Windows NT 10.0; Win64; x64)");
  expect(chromeUserAgent("linux", "142.0.7444.59")).not.toMatch(/Electron|corvi/i);
});

test("a text-size chord in a guest is read from its key press; other keys stay the guest's", () => {
  const input = (over: Partial<GuestInput>): GuestInput => ({
    type: "keyDown",
    key: "=",
    code: "Equal",
    control: true,
    meta: false,
    alt: false,
    shift: false,
    isComposing: false,
    ...over,
  });
  expect(guestTextSize(input({}))).toBe("larger");
  expect(guestTextSize(input({ key: "-", code: "Minus", control: false, meta: true }))).toBe("smaller");
  expect(guestTextSize(input({ key: "0", code: "Digit0" }))).toBe("reset");
  expect(guestTextSize(input({ type: "keyUp" }))).toBeUndefined();
  expect(guestTextSize(input({ control: false }))).toBeUndefined();
  expect(guestTextSize(input({ key: "c", code: "KeyC" }))).toBeUndefined();
});
