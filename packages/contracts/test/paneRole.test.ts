import { expect, test } from "bun:test";

import { PANE_ROLE_VARIABLES, paneRoleOf, paneRoleVariables, type PaneRole } from "../src/paneRole.ts";

test("a change's pane names its change", () => {
  expect(paneRoleOf({ CORVI_CHANGE_ID: "PROJ-1" })).toEqual({ role: "change", changeId: "PROJ-1" });
});

test("the orchestrator's variable wins over a change's", () => {
  expect(paneRoleOf({ CORVI_ORCHESTRATOR_WORKSPACE: "personal", CORVI_CHANGE_ID: "PROJ-1" })).toEqual({
    role: "orchestrator",
    workspace: "personal",
  });
});

test("outside a Corvi pane, or with empty or undefined values, there is no role", () => {
  expect(paneRoleOf({})).toBeUndefined();
  expect(paneRoleOf({ CORVI_CHANGE_ID: "", CORVI_ORCHESTRATOR_WORKSPACE: "" })).toBeUndefined();
  expect(paneRoleOf({ CORVI_CHANGE_ID: undefined, CORVI_ORCHESTRATOR_WORKSPACE: undefined })).toBeUndefined();
  for (const unset of ["", undefined]) {
    expect(paneRoleOf({ CORVI_ORCHESTRATOR_WORKSPACE: unset, CORVI_CHANGE_ID: "PROJ-1" })).toEqual({
      role: "change",
      changeId: "PROJ-1",
    });
  }
});

test("values are taken as they are, not trimmed", () => {
  expect(paneRoleOf({ CORVI_CHANGE_ID: " PROJ-1 " })).toEqual({ role: "change", changeId: " PROJ-1 " });
  expect(paneRoleOf({ CORVI_ORCHESTRATOR_WORKSPACE: " " })).toEqual({ role: "orchestrator", workspace: " " });
});

test("a role's variables are exactly its own, and read back as that role", () => {
  expect(paneRoleVariables({ role: "change", changeId: "PROJ-1" })).toEqual({ CORVI_CHANGE_ID: "PROJ-1" });
  expect(paneRoleVariables({ role: "orchestrator", workspace: "personal" })).toEqual({
    CORVI_ORCHESTRATOR_WORKSPACE: "personal",
  });
  const roles: readonly PaneRole[] = [
    { role: "change", changeId: "PROJ-1" },
    { role: "orchestrator", workspace: "personal" },
  ];
  for (const role of roles) {
    expect(paneRoleOf(paneRoleVariables(role))).toEqual(role);
    const names: readonly string[] = PANE_ROLE_VARIABLES;
    for (const name of Object.keys(paneRoleVariables(role))) expect(names).toContain(name);
  }
});
