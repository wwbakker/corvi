/** The scripts and prompts operations: what a change may run, and running one by key — each names
 * its route, and the wire never carries a script's or a prompt's text. */
import { expect, test } from "bun:test";

import { ChangeId } from "@corvi/contracts/changes";
import { makeCorviClient } from "../src/index.ts";

test("each list names what a change may run, at its own route", async () => {
  const urls: string[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input) => {
      const url = String(input);
      urls.push(url);
      return Response.json(
        url.endsWith("/prompts")
          ? [
              {
                key: "builtin:brief",
                label: "Send PLAN.md instructions",
                target: "active",
                source: "builtin",
              },
            ]
          : [{ key: "workspace:scripts/test", label: "Test", target: "new", source: "workspace" }],
      );
    },
  });
  const prompts = await client.prompts.list(ChangeId.make("demo"));
  const scripts = await client.scripts.list(ChangeId.make("demo"));
  expect(urls).toEqual([
    "http://127.0.0.1:4000/api/changes/demo/prompts",
    "http://127.0.0.1:4000/api/changes/demo/scripts",
  ]);
  expect(prompts.map((one) => one.key)).toEqual(["builtin:brief"]);
  expect(scripts.map((one) => one.key)).toEqual(["workspace:scripts/test"]);
});

test("run names the script and the window — and never any text", async () => {
  const sent: { url: string; body: unknown } = { url: "", body: undefined };
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input, init) => {
      sent.url = String(input);
      sent.body = JSON.parse(String(init?.body));
      return Response.json({
        submitted: true,
        started: false,
        window: { id: "@2", label: "pi working" },
      });
    },
  });
  const result = await client.scripts.run(ChangeId.make("demo"), "workspace:review", "@2");
  expect(sent.url).toBe("http://127.0.0.1:4000/api/changes/demo/scripts");
  // The wire carries the key and the window: the text stays on the machine.
  expect(sent.body).toEqual({ key: "workspace:review", window: "@2" });
  expect(result.window?.label).toBe("pi working");
});

test("a prompt's run names the prompt and its window at the prompts' route, and no window when none is given", async () => {
  const sent: { url: string; body: unknown }[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input, init) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ submitted: false, started: true, window: { id: "@3" } });
    },
  });
  const result = await client.prompts.run(ChangeId.make("demo"), "builtin:workflow");
  expect(sent).toEqual([
    { url: "http://127.0.0.1:4000/api/changes/demo/prompts", body: { key: "builtin:workflow" } },
  ]);
  expect(result).toEqual({ submitted: false, started: true, window: { id: "@3" } });
});
