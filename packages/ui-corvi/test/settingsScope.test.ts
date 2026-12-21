import { test, expect } from "bun:test";
import type { ResolvedDto } from "@corvi/contracts/config";
import { scopeDraft } from "../src/settings/client/settingsScope.ts";
import type { Settings } from "../src/settings/model.ts";

/**
 * Dropping a decision at the global level clears it from the draft, the same way a workspace
 * drops its own: the save clears every setting the draft does not hold, so nothing at the global
 * level needs a clearing value of its own.
 */
const effective = {} as ResolvedDto;

const draftAfter = (draft: Settings, edit: (scope: ReturnType<typeof scopeDraft>) => void): Settings => {
  let next = draft;
  const scoped = scopeDraft({
    draft,
    effective,
    selectedScope: "global",
    lock: () => undefined,
    set: (patch) => {
      next = { ...next, ...patch };
    },
  });
  edit(scoped);
  return next;
};

test("dropping a global decision leaves the draft without it", () => {
  const draft: Settings = { harnessProfileDefaults: { user: "workspace:claude" }, orchestratorMaxActive: 5 };
  const next = draftAfter(draft, ({ sectionScope }) => {
    sectionScope.drop("harnessProfileDefaults");
    sectionScope.drop("orchestratorMaxActive");
  });
  expect(next.harnessProfileDefaults).toBeUndefined();
  expect(next.orchestratorMaxActive).toBeUndefined();
  // What the save sends: JSON drops the key, and the server reads its absence as cleared.
  expect(JSON.parse(JSON.stringify(next))).toEqual({});
});

test("dropping a workspace decision still inherits the global one", () => {
  const draft: Settings = {
    orchestratorMaxActive: 5,
    workspaces: [{ id: "client", name: "Client", settings: { orchestratorMaxActive: 2 } }],
  };
  let next = draft;
  scopeDraft({
    draft,
    effective,
    selectedScope: 0,
    lock: () => undefined,
    set: (patch) => {
      next = { ...next, ...patch };
    },
  }).sectionScope.drop("orchestratorMaxActive");
  expect(next.orchestratorMaxActive).toBe(5);
  expect(next.workspaces?.[0]?.settings).toEqual({});
});

test("dropping a global extension setting leaves the bag without it", () => {
  const draft: Settings = { extensionSettings: { jira: { project: "PROJ", server: "https://x.example" } } };
  const next = draftAfter(draft, (scoped) => {
    scoped.dropBagValue("jira", "project");
  });
  expect(next.extensionSettings).toEqual({ jira: { server: "https://x.example" } });
  const empty = draftAfter(next, (scoped) => {
    scoped.dropBagValue("jira", "server");
  });
  expect(empty.extensionSettings).toEqual({});
});
