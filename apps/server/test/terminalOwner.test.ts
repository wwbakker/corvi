import { expect, test } from "bun:test";
import {
  changeOwner,
  isFormerOrchestratorKey,
  ownerKey,
  ownerOfKey,
  projectOwner,
  sessionOwnerKey,
} from "../src/terminals/server/owner.ts";

/**
 * Where a host session's owner is read: its metadata field `change`, which holds an owner key
 * (a change id, or `project/<workspace>/<project>`) under its name from before owners existed.
 */
test("a session's owner key is read from its metadata's `change`, and a session without one has none", () => {
  expect(sessionOwnerKey({})).toBeUndefined();
  expect(sessionOwnerKey({ metadata: {} })).toBeUndefined();
  expect(sessionOwnerKey({ metadata: { change: "" } })).toBeUndefined();
  expect(sessionOwnerKey({ metadata: { change: "PROJ-1", window: "w" } })).toBe(
    ownerKey(changeOwner("PROJ-1")),
  );
  expect(sessionOwnerKey({ metadata: { change: "project/personal/notes" } })).toBe(
    ownerKey(projectOwner("personal", "notes")),
  );
});

test("a project's key names its workspace and itself, and no change's id is read as one", () => {
  const owner = projectOwner("work", "long-lived");
  expect(String(ownerKey(owner))).toBe("project/work/long-lived");
  expect(ownerOfKey(ownerKey(owner))).toEqual(owner);
  expect(ownerOfKey(ownerKey(changeOwner("project")))).toEqual({ role: "change", changeId: "project" });
});

test("the key of an orchestrator's former pane is told apart, and is no change's", () => {
  const former = sessionOwnerKey({ metadata: { change: "orchestrator/work/notes" } })!;
  expect(isFormerOrchestratorKey(former)).toBe(true);
  expect(ownerOfKey(former)).toEqual(projectOwner("work", "notes"));
  for (const owner of [projectOwner("work", "notes"), changeOwner("orchestrator")])
    expect(isFormerOrchestratorKey(ownerKey(owner))).toBe(false);
});
