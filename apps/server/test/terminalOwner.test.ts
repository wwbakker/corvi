import { expect, test } from "bun:test";
import { changeOwner, orchestratorOwner, ownerKey, sessionOwnerKey } from "../src/terminals/server/owner.ts";

/**
 * Where a host session's owner is read: its metadata field `change`, which holds an owner key
 * (a change id, or `orchestrator/<workspace>`) under its name from before owners existed.
 */
test("a session's owner key is read from its metadata's `change`, and a session without one has none", () => {
  expect(sessionOwnerKey({})).toBeUndefined();
  expect(sessionOwnerKey({ metadata: {} })).toBeUndefined();
  expect(sessionOwnerKey({ metadata: { change: "" } })).toBeUndefined();
  expect(sessionOwnerKey({ metadata: { change: "PROJ-1", window: "w" } })).toBe(
    ownerKey(changeOwner("PROJ-1")),
  );
  expect(sessionOwnerKey({ metadata: { change: "orchestrator/personal" } })).toBe(
    ownerKey(orchestratorOwner("personal")),
  );
});
