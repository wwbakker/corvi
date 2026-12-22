import { test, expect, beforeAll, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { archiveDir, changeDir, createChange } from "../src/change/server/index.ts";
import { dispatchIntegrationRoute, widgetsFor } from "../src/integrations/index.ts";
import { serverRequest } from "../src/capabilities/request.ts";
import { runtimeConfig } from "../src/workspace/server/index.ts";
import type { Change } from "@corvi/changes/record";
import { archiveViaStore, checkoutsOf, runEffect, useOwnChangeRoot } from "./helpers.ts";
/**
 * The notes extension: a dashboard widget backed by `ExtensionStore`. Every route goes through the real dispatcher, so the
 * namespace, the change lookup and the status-code mapping are exercised as the app uses them.
 */
let tmp: string;
beforeAll(async () => {
  tmp = await useOwnChangeRoot("notes");
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
const changeFor = (id: string): Promise<Change> =>
  runEffect(createChange({ id, branch: `${id}-work`, checkouts: checkoutsOf([join(tmp, "example-api")]) }));
/** Call the extension's own namespace (the path after `/api/ext/notes/`), as the page does. */
const ext = async (path: string, method = "GET", body?: unknown): Promise<Response> => {
  const response = dispatchIntegrationRoute(
    serverRequest(`http://localhost/api/ext/notes/${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
  );
  if (!response) throw new Error(`no route: ${method} ${path}`);
  return response;
};
const textAt = (path: string): Promise<string> => Bun.file(path).text();
test("the Notes widget is offered only when the extension is enabled", () => {
  const saved = runtimeConfig().workspaces;
  runtimeConfig().workspaces = [
    { id: "with-notes", name: "With notes", settings: { extensions: ["notes"] } },
    { id: "without-notes", name: "Without notes", settings: { extensions: [] } },
  ];
  try {
    const change: Change = {
      id: "PROJ-NOTES-W",
      branch: "PROJ-NOTES-W",
      checkouts: checkoutsOf([]),
      createdAt: "",
    };
    expect(widgetsFor({ ...change, workspace: "with-notes" })).toEqual([
      { id: "notes", title: "Notes", extension: "notes", column: "left" },
    ]);
    // A workspace that dropped notes has no widget for it (where its stale URL lands is the page's
    // business: packages/ui-corvi/test/extensionPages.test.ts).
    expect(widgetsFor({ ...change, workspace: "without-notes" })).toEqual([]);
  } finally {
    runtimeConfig().workspaces = saved;
  }
});
test("notes are written under the extension, and travel with an archived change", async () => {
  const change = await changeFor("PROJ-NOTES-STORE");
  expect(await (await ext(`changes/${change.id}/notes`)).json()).toEqual({ text: "" });
  const saved = await ext(`changes/${change.id}/notes`, "PUT", { text: "answered: keep it\n" });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ text: "answered: keep it\n" });
  expect(await textAt(join(changeDir(change), "extensions", "notes", "notes.md"))).toBe(
    "answered: keep it\n",
  );
  await runEffect(archiveViaStore(change.id));
  const archived = await ext(`changes/${change.id}/notes`);
  expect(await archived.json()).toEqual({ text: "answered: keep it\n" });
  expect(await textAt(join(archiveDir(change), "extensions", "notes", "notes.md"))).toBe(
    "answered: keep it\n",
  );
});
test("a change's notes are its own", async () => {
  const one = await changeFor("PROJ-NOTES-ONE");
  const two = await changeFor("PROJ-NOTES-TWO");
  await ext(`changes/${one.id}/notes`, "PUT", { text: "about one" });
  await ext(`changes/${two.id}/notes`, "PUT", { text: "about two" });
  expect(await (await ext(`changes/${one.id}/notes`)).json()).toEqual({ text: "about one" });
  expect(await (await ext(`changes/${two.id}/notes`)).json()).toEqual({ text: "about two" });
});
test("the notes route answers an unknown change with 404 and a malformed body with 400", async () => {
  const missing = await ext("changes/PROJ-NOPE/notes");
  expect(missing.status).toBe(404);
  expect(((await missing.json()) as { error: string }).error).toMatch(/no such change/);
  const change = await changeFor("PROJ-NOTES-BODY");
  const badBody = dispatchIntegrationRoute(
    new Request(`http://localhost/api/ext/notes/changes/${change.id}/notes`, {
      method: "PUT",
      body: "not json",
      headers: { "content-type": "application/json" },
    }),
  )!;
  expect((await badBody).status).toBe(400);
});
