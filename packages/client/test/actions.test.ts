/** The actions operations: what a change may run, running one by key, and the action files —
 * each names its route, and the wire never carries an action's text. */
import { expect, test } from "bun:test";

import { ChangeId } from "@corvi/contracts/changes";
import { makeCorviClient } from "../src/index.ts";

test("list names what a change may run", async () => {
  const urls: string[] = [];
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input) => {
      urls.push(String(input));
      return Response.json([
        {
          key: "builtin:brief",
          label: "Send PLAN.md instructions",
          kind: "prompt",
          target: "agent",
          source: "builtin",
        },
      ]);
    },
  });
  const actions = await client.actions.list(ChangeId.make("demo"));
  expect(urls).toEqual(["http://127.0.0.1:4000/api/changes/demo/actions"]);
  expect(actions.map((a) => a.key)).toEqual(["builtin:brief"]);
});

test("run names the action and the window — and never any text", async () => {
  const sent: { url: string; body: unknown } = { url: "", body: undefined };
  const client = makeCorviClient({
    baseUrl: "http://127.0.0.1:4000/",
    fetch: async (input, init) => {
      sent.url = String(input);
      sent.body = JSON.parse(String(init?.body));
      return Response.json({
        kind: "prompt",
        submitted: false,
        started: false,
        window: { id: "@2", label: "pi working" },
      });
    },
  });
  const result = await client.actions.run(ChangeId.make("demo"), "workspace:review", "@2");
  expect(sent.url).toBe("http://127.0.0.1:4000/api/changes/demo/actions");
  // The wire carries the key and the window: the text stays on the machine.
  expect(sent.body).toEqual({ key: "workspace:review", window: "@2" });
  expect(result.window?.label).toBe("pi working");
});

// The file routes are named without the `/api` the transport adds — a doubled prefix would ask
// a path the server has never had, and only a real round trip would notice.
