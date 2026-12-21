import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { PlanDocDto } from "@corvi/contracts/api";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * The plan route's save contract over a running server (`GET`/`PUT /api/changes/:id/plan`): the
 * one the editor's saves are built on (`useSavedText`). A write based on the revision it read is
 * refused once the plan has moved on, not turned into an overwrite; a write without a base is the
 * deliberate overwrite; and a finished change's plan stays readable as its record, refusing writes. The editor that drives it is the UI's page test
 * (`packages/ui-corvi/test/plan.page.test.ts`), whose fake keeps this same contract.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  tmp = await testTempDir("plan-route");
  ({ server, url } = await startTestServer(tmp));
});

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

const read = async (id: string): Promise<PlanDocDto> =>
  (await (await fetch(`${url}/api/changes/${id}/plan`)).json()) as PlanDocDto;

const write = (id: string, body: Record<string, unknown>): Promise<Response> =>
  fetch(`${url}/api/changes/${id}/plan`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("a plan write against the revision it read is refused, not an overwrite", async () => {
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "PROJ-2", state: "Ideation" }),
  });
  expect(created.status).toBe(201);

  // An empty plan is a document too: it has a revision to edit from.
  const base = await read("PROJ-2");
  expect(base.text).toBe("");
  expect((await write("PROJ-2", { text: "first words", baseRevision: base.revision })).status).toBe(200);
  const afterSave = await read("PROJ-2");
  expect(afterSave.text).toBe("first words");
  expect(afterSave.revision).not.toBe(base.revision);

  // Someone else wrote in between (an outside editor's save lands unconditionally); a write
  // still based on the older revision is refused, and their text stands.
  expect((await write("PROJ-2", { text: "their words" })).status).toBe(200);
  expect((await write("PROJ-2", { text: "my words", baseRevision: afterSave.revision })).status).toBe(409);
  expect((await read("PROJ-2")).text).toBe("their words");

  // The deliberate overwrite — creation, and the banner's "Keep mine" — carries no base.
  expect((await write("PROJ-2", { text: "my words" })).status).toBe(200);
  expect((await read("PROJ-2")).text).toBe("my words");
});

test("a finished change's plan is a record: still read, never written", async () => {
  // Finished the way an early change is: abandoned. No checkouts, so nothing goes but the idea.
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "PROJ-DONE", state: "Ideation", plan: "# What was planned\n" }),
  });
  expect(created.status).toBe(201);
  const cancelled = await fetch(`${url}/api/changes/PROJ-DONE/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ force: true }),
  });
  expect(cancelled.status).toBe(200);

  const record = await read("PROJ-DONE");
  expect(record.text).toBe("# What was planned\n");
  const refused = await write("PROJ-DONE", { text: "rewritten", baseRevision: record.revision });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain("read-only");
  expect((await read("PROJ-DONE")).text).toBe("# What was planned\n");
});
