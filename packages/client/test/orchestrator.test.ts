/** The orchestrator's settings and prompt operations: the routes they name, the body a write
 * sends, and the answers decoding as the server encodes them. */
import { expect, test } from "bun:test";

import { makeCorviClient } from "../src/index.ts";

test("the orchestrator's settings read and write, and its prompt is submitted, on the workspace's routes", async () => {
  const calls: { readonly url: string; readonly method?: string; readonly body?: unknown }[] = [];
  const settings = {
    workspace: "work",
    own: { maxOpen: 4 },
    effective: { maxActive: 3, maxOpen: 4, cooldownSeconds: 60, harnessProfile: "builtin:pi" },
  };
  const pane = {
    workspace: "work",
    project: "notes",
    running: true,
    sessionId: "w-1",
    socket: "/api/orchestrator/work/notes/terminal/socket",
  };
  const client = makeCorviClient({
    baseUrl: "http://x",
    fetch: async (input, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        ...(body ? { body } : {}),
      });
      return Response.json(String(input).includes("/prompt") ? pane : settings);
    },
  });

  expect(await client.orchestrator.settings("work")).toEqual(settings);
  expect(await client.orchestrator.writeSettings({ maxOpen: null, cooldownSeconds: 0 }, "work")).toEqual(
    settings,
  );
  expect(await client.orchestrator.submitPrompt({ workspace: "work", project: "notes" })).toEqual(pane);
  expect(calls).toEqual([
    { url: "http://x/api/orchestrator/settings?workspace=work", method: "GET" },
    {
      url: "http://x/api/orchestrator/settings?workspace=work",
      method: "PATCH",
      body: { maxOpen: null, cooldownSeconds: 0 },
    },
    { url: "http://x/api/orchestrator/pane/prompt?workspace=work&project=notes", method: "POST" },
  ]);
});

test("a status with the open cap and a cooling change decodes", async () => {
  const status = {
    workspace: "work",
    project: "notes",
    maxActive: 1,
    active: 1,
    maxOpen: 2,
    open: 1,
    cooldownSeconds: 60,
    freeSlots: 0,
    queue: [],
    changes: [
      {
        changeId: "c",
        entryId: "e",
        title: "C",
        state: "working" as const,
        coolingUntil: "2026-12-06T12:00:00.000Z",
      },
    ],
    others: [],
    revision: "r",
  };
  const client = makeCorviClient({ baseUrl: "http://x", fetch: async () => Response.json(status) });
  expect(await client.orchestrator.status({ workspace: "work", project: "notes" })).toEqual(status);
});
