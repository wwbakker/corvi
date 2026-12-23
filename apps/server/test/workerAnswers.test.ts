import { expect, test } from "bun:test";

import { isForAPerson } from "../src/workers/server/answers.ts";

/** What a session on another machine may ask of the API: its own work, and never who may do what. */
test("a session on another machine reads the settings and does not change them", () => {
  for (const path of ["settings", "container-variables", "tailscale", "workspaces"])
    expect([path, isForAPerson("GET", `/api/${path}`)]).toEqual([path, false]);
  for (const [method, path] of [
    ["PUT", "settings"],
    ["PUT", "Settings"],
    ["PUT", "%73ettings"],
    ["PUT", "container-variables"],
    ["POST", "tailscale/publish"],
    ["POST", "workspaces/pair-remote"],
  ] as const)
    expect([path, isForAPerson(method, `/api/${path}`)]).toEqual([path, true]);
});

test("who is paired is not its to read, and the machines are but for their queue only read", () => {
  expect(isForAPerson("GET", "/api/devices")).toBe(true);
  expect(isForAPerson("GET", "/api/worker-service")).toBe(true);
  expect(isForAPerson("PUT", "/api/machines/local/workspaces")).toBe(true);
  expect(isForAPerson("GET", "/api/machines")).toBe(false);
  expect(isForAPerson("POST", "/api/machines/queue/drop")).toBe(false);
  expect(isForAPerson("POST", "/api/changes/A/scripts")).toBe(false);
});
