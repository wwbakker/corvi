import { expect, test } from "bun:test";

import { makeCorviClient } from "@corvi/client";
import type { BrowserReadResultDto } from "@corvi/contracts/browser";

import { MCP_SURFACE } from "../src/mcp/tools.ts";
import { operationNamed, perform, prepare } from "../src/operations/index.ts";

/**
 * An agent reading a browser tab back: what is asked of the server, and how the answer reads. The
 * server's answers are fixed here; the server's side is apps/server/test/browserReads.test.ts.
 */
const run = async (
  name: string,
  raw: unknown,
  body: BrowserReadResultDto,
): Promise<{ readonly human: string; readonly asked: string; readonly sent: unknown }> => {
  let asked = "";
  let sent: unknown;
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000",
    fetch: async (input, init) => {
      asked = `${init?.method ?? "GET"} ${new URL(input).pathname}`;
      sent = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    },
  });
  const op = operationNamed(name);
  const context = {
    client,
    role: { role: "change", changeId: "c-1" } as const,
    env: {},
    cwd: "/",
    rediscover: async () => {},
    surface: MCP_SURFACE,
  };
  const { human } = await perform(op, context, prepare(op, raw, MCP_SURFACE));
  return { human, asked, sent };
};

test("a screenshot asks the tab's read route and prints where the picture was saved", async () => {
  const { human, asked, sent } = await run(
    "browser.screenshot",
    { id: "b2" },
    { kind: "screenshot", url: "http://localhost:3000/", path: "/changes/c-1/browser-captures/x-b2.png" },
  );
  expect(asked).toBe("POST /api/changes/c-1/browser/b2/read");
  expect(sent).toEqual({ kind: "screenshot" });
  expect(human).toBe("/changes/c-1/browser-captures/x-b2.png");
});

test("a page's text prints with its address and title, and says when it was cut short", async () => {
  const page = { kind: "text", url: "http://localhost:3000/", title: "Dev", text: "Hello" } as const;
  const whole = await run("browser.text", { id: "b1" }, { ...page, truncated: false });
  expect(whole.asked).toBe("POST /api/changes/c-1/browser/b1/read");
  expect(whole.sent).toEqual({ kind: "text" });
  expect(whole.human).toBe("http://localhost:3000/\nDev\n\nHello");
  const cut = await run("browser.text", { id: "b1" }, { ...page, truncated: true });
  expect(cut.human).toBe("http://localhost:3000/\nDev\n\nHello\n[the page has more text than this]");
});
