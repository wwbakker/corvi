import { expect, test } from "bun:test";

import { BROWSER_URL_MAX, browserTabLabel, completeBrowserUrl } from "../src/browser.ts";

/**
 * How a typed address becomes a browser tab's: what the page's address field, the "+" dialog, the
 * CLI and the server all apply, so a tab is opened the same way from each of them.
 */
const completed = (typed: string): string => {
  const result = completeBrowserUrl(typed);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.url;
};

const refused = (typed: string): string => {
  const result = completeBrowserUrl(typed);
  return result.ok ? `(opened ${result.url})` : result.reason;
};

test("a bare local host is completed with http, any other host with https", () => {
  expect(completed("localhost:3000")).toBe("http://localhost:3000/");
  expect(completed("127.0.0.1:5173/app?x=1")).toBe("http://127.0.0.1:5173/app?x=1");
  expect(completed("app.localhost")).toBe("http://app.localhost/");
  expect(completed("192.168.1.20:8080")).toBe("http://192.168.1.20:8080/");
  expect(completed("172.20.0.5:3000")).toBe("http://172.20.0.5:3000/");
  // Outside 172.16.0.0/12 is not a private network.
  expect(completed("172.32.0.5")).toBe("https://172.32.0.5/");
  expect(completed("example.com/docs")).toBe("https://example.com/docs");
  expect(completed("  github.com  ")).toBe("https://github.com/");
});

test("an address with its scheme is kept as typed", () => {
  expect(completed("http://example.com")).toBe("http://example.com/");
  expect(completed("https://localhost:8443/x")).toBe("https://localhost:8443/x");
});

test("only web pages open: no file, script, data or other scheme", () => {
  for (const typed of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "mailto:a@b.c",
    "chrome://gpu",
  ]) {
    expect(refused(typed)).toContain("only http and https");
  }
  expect(refused("")).toBe("the address is empty");
  expect(refused("   ")).toBe("the address is empty");
  expect(refused("http://")).toContain("not an address");
  expect(refused(`example.com/${"x".repeat(BROWSER_URL_MAX)}`)).toContain(`longer than ${BROWSER_URL_MAX}`);
});

test("a tab is called by its own name, then its page's title, then its host", () => {
  const url = "http://localhost:3000/dashboard";
  expect(browserTabLabel({ id: "b1", url, title: "Dev", pageTitle: "Dashboard" })).toBe("Dev");
  expect(browserTabLabel({ id: "b1", url, pageTitle: "Dashboard" })).toBe("Dashboard");
  expect(browserTabLabel({ id: "b1", url })).toBe("localhost:3000");
});
