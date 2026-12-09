import { expect, mock, test } from "bun:test";

/**
 * The browser tabs' guard: what a `<webview>` guest is allowed to be when the page attaches one.
 * Its preferences are forced safe whatever the page asked for, and it attaches only in the tabs'
 * own profile at a web page's address. `electron` is mocked: the rules are plain functions.
 */
mock.module("electron", () => ({ Menu: {}, session: {}, shell: {} }));

const { BROWSER_PARTITION, guardGuest, isBrowserTabUrl } = await import("../src/electron/webview.ts");
type GuestPreferences = import("../src/electron/webview.ts").GuestPreferences;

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
