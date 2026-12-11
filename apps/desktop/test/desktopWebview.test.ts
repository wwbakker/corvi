import { expect, test } from "bun:test";

import {
  agentMayRead,
  unreadableFrame,
  BROWSER_PARTITION,
  chromeUserAgent,
  guardGuest,
  guestLeader,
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

test("the leader chord pressed in a guest is the page's: Ctrl+Space going down, nothing else", () => {
  const key = (over: Partial<GuestInput>): GuestInput => ({
    type: "keyDown",
    key: " ",
    code: "Space",
    control: true,
    meta: false,
    alt: false,
    shift: false,
    isComposing: false,
    ...over,
  });
  expect(guestLeader(key({}))).toBe(true);
  // Its release, another modifier, or a composition in progress stay the guest's.
  expect(guestLeader(key({ type: "keyUp" }))).toBe(false);
  expect(guestLeader(key({ shift: true }))).toBe(false);
  expect(guestLeader(key({ alt: true }))).toBe(false);
  expect(guestLeader(key({ meta: true }))).toBe(false);
  expect(guestLeader(key({ control: false }))).toBe(false);
  expect(guestLeader(key({ isComposing: true }))).toBe(false);
  expect(guestLeader(key({ code: "KeyK", key: "k" }))).toBe(false);
});

test("an agent reads only a page on this machine's loopback or a private address", () => {
  for (const url of [
    "http://localhost:3000/",
    "https://localhost/",
    "http://app.localhost:5173/x",
    "http://127.0.0.1:8080/",
    "http://127.1.2.3/",
    "http://[::1]:3000/",
    "http://192.168.1.10:3000/",
    "http://10.0.0.2/",
    "http://172.16.0.1/",
    "http://172.31.255.255:8080/",
    "http://[fd12:3456::1]:3000/",
    "http://[fc00::2]/",
  ]) {
    expect([url, agentMayRead(url)]).toEqual([url, true]);
  }
  for (const url of [
    "https://example.com/",
    "https://mail.google.com/",
    "http://172.15.0.1/",
    "http://172.32.0.1/",
    "http://192.169.0.1/",
    "http://8.8.8.8/",
    "http://169.254.169.254/",
    "http://[2001:db8::1]/",
    "http://[fe80::1]/",
    "http://10.0.0.2.example.com/",
    "http://localhost.example.com/",
    "http://127.0.0.1.example.com/",
    "file:///etc/passwd",
    "not a url",
  ]) {
    expect([url, agentMayRead(url)]).toEqual([url, false]);
  }
});

test("a page framing anything off this machine and its network is not read: a screenshot would show the frame", () => {
  expect(unreadableFrame([])).toBeUndefined();
  expect(
    unreadableFrame(["http://localhost:3000/a", "http://192.168.1.10/", "about:blank", "about:srcdoc", ""]),
  ).toBeUndefined();
  expect(unreadableFrame(["http://localhost:3000/a", "https://mail.example.com/inbox"])).toBe(
    "https://mail.example.com/inbox",
  );
  expect(unreadableFrame(["data:text/html,hi"])).toBe("data:text/html,hi");
});
