/** What an earlier Corvi left behind, converted once when the server starts. */
import { expect, test } from "bun:test";
import { until } from "@corvi/test-support/wait";
import { suite } from "../src/suite.ts";

const createdAt = "2025-01-01T12:00:00.000Z";
const ENTRY = "20250101-120000-abcd";
const OLD: Record<string, unknown> = {
  // From when a script could wait for a slot: nothing runs it any more, so the user is told.
  "changes/OLD-1/queued-runs.json": { runs: [{ label: "Tests" }] },
  "changes/OLD-1/change.json": {
    id: "OLD-1",
    branch: "OLD-1",
    workspace: "home",
    checkouts: [],
    createdAt,
    userHarness: "builtin:claude",
    mine: "kept",
  },
  [`workspaces-data/home/feedback/${ENTRY}.json`]: {
    id: ENTRY,
    kind: "idea",
    status: "open",
    source: "user",
    description: "Old entry",
    tags: [],
    images: [],
    metadata: { workspace: "home", repositories: ["/repo"] },
    createdAt,
    updatedAt: createdAt,
  },
};

const corvi = suite("suite-migrations", {
  config: {
    harnessDefaults: { user: "builtin:claude" },
    workspaces: [{ id: "home", name: "Home" }],
    ownKey: { kept: true },
  },
  before: async (root) => {
    for (const [path, value] of Object.entries(OLD))
      await Bun.write(`${root}/${path}`, JSON.stringify(value));
    await Bun.write(
      `${root}/workspaces/home/actions/lint.script.md`,
      "---\nlabel: Lint\nkind: command\n---\ntrue\n",
    );
    await Bun.write(`${root}/changes/OLD-1/notes.md`, "remember\n");
  },
});
const { api } = corvi;

const FILES = [
  "config.json",
  "changes/OLD-1/change.json",
  "changes/OLD-1/extensions/notes/notes.md",
  `workspaces-data/home/feedback/${ENTRY}.json`,
  "workspaces/home/scripts/lint.script.md",
];

test("a server serves what an earlier one left in today's shape", async () => {
  const settings = (await api.get("/api/settings")).body.file;
  expect(settings.harnessProfileDefaults).toEqual({ user: "builtin:claude" });
  expect(await corvi.json("changes", "OLD-1", "change.json")).toMatchObject({
    userHarnessProfile: "builtin:claude",
    mine: "kept",
  });
  expect((await api.get("/api/ext/notes/changes/OLD-1/notes")).body).toEqual({ text: "remember\n" });
  const [entry] = (await api.get("/api/feedback?workspace=home")).body.entries;
  expect(entry.description).toBe("Old entry");
  expect(entry.metadata.repositories[0]).toMatchObject({ path: "/repo", location: "new" });
  expect(await corvi.file("workspaces", "home", "scripts", "lint.script.md")).toBe(
    "---\nlabel: Lint\n---\ntrue\n",
  );
});

test("what could not be converted is told, once", async () => {
  const told = async (): Promise<{ title: string }[]> =>
    (await api.get("/api/event-log?kinds=migration.failed")).body.events.filter(
      ({ kind }: { kind: string }) => kind === "migration.failed",
    );
  await until(async () => (await told()).length, 1);
  expect((await told())[0]?.title).toContain("Tests");
});

test("each conversion is written down, so that a second start changes nothing", async () => {
  const config = await corvi.json("config.json");
  expect(config.ownKey).toEqual({ kept: true });
  // A Corvi that knows more or fewer of them finds these by name: they are not renamed.
  expect(config.migrations).toEqual([
    "2026-12-18-scripts-and-prompts",
    "2026-12-22-change-harness-profiles",
    "2026-12-22-feedback-repositories",
    "2026-12-22-harness-profile-defaults",
    "2026-12-22-notes-into-extension",
    "2026-12-25-without-workers",
  ]);
  const read = (): Promise<string[]> => Promise.all(FILES.map((path) => corvi.file(path)));
  const converted = await read();
  await corvi.restart();
  expect(await read()).toEqual(converted);
  const { events } = (await api.get("/api/event-log?limit=100")).body;
  const kinds = events.map(({ kind }: { kind: string }) => kind);
  expect(kinds.filter((kind: string) => kind === "migration.failed")).toHaveLength(1);
});

test("notes are the change's own file", async () => {
  expect((await api.put("/api/ext/notes/changes/OLD-1/notes", { text: "and this\n" })).status).toBe(200);
  expect(await corvi.file("changes", "OLD-1", "extensions", "notes", "notes.md")).toBe("and this\n");
});
