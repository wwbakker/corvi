/** A change's workflow over the wire: each call names its route and method, an operation carries
 * who made it, and the answers decode. */
import { expect, test } from "bun:test";

import { ChangeId } from "@corvi/contracts/changes";
import { makeCorviClient } from "../src/index.ts";

const EMPTY = { workflow: null, text: "", revision: "r0" };

test("the workflow calls name their routes, and an operation says who made it", async () => {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const client = makeCorviClient({
    baseUrl: "http://x",
    fetch: async (input, init) => {
      const url = String(input);
      calls.push({
        method: init?.method ?? "GET",
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith("/api/workflow-pointers")) {
        return Response.json({ A: { step: "plan", label: "Plan", status: "waiting" } });
      }
      return Response.json(EMPTY);
    },
  });
  const id = ChangeId.make("A");

  expect((await client.workflow.read(id)).workflow).toBeNull();
  await client.workflow.operate(id, { op: "done", outcome: "approved", note: "ship it" }, "user");
  await client.workflow.write(id, "label: x\n", "r0");
  await client.workflow.attach(id, "feature");
  await client.workflow.detach(id);
  await client.workflow.waitingAgent(id, "drop");
  expect((await client.workflow.pointers())["A"]?.status).toBe("waiting");

  expect(calls.map((call) => `${call.method} ${call.url.replace("http://x", "")}`)).toEqual([
    "GET /api/changes/A/workflow",
    "POST /api/changes/A/workflow/operations",
    "PUT /api/changes/A/workflow",
    "POST /api/changes/A/workflow/attach",
    "DELETE /api/changes/A/workflow",
    "POST /api/changes/A/workflow/agent",
    "GET /api/workflow-pointers",
  ]);
  expect(calls[1]?.body).toEqual({
    operation: { op: "done", outcome: "approved", note: "ship it" },
    by: "user",
  });
  expect(calls[2]?.body).toEqual({ text: "label: x\n", revision: "r0" });
  expect(calls[3]?.body).toEqual({ template: "feature" });
  expect(calls[5]?.body).toEqual({ waiting: "drop" });
});
