import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import type {
  HarnessCatalogResponseDto,
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
} from "@corvi/contracts/harness-profiles";
import type { SettingsView } from "@corvi/contracts/settings-view";
import { startTestServer, stopTestServer, testTempDir } from "./helpers.ts";

/**
 * Availability over a running server: the catalog at Global and in a workspace, a workspace's own
 * off list, the profiles it marks, and the starts it refuses. Which programs are on the PATH is
 * this machine's, so what is pinned here is the off list, and that the default the selection reports
 * is the catalog's. The rules themselves are `harnessAvailability.test.ts`'s.
 */
let tmp: string;
let url: string;
let server: ReturnType<typeof Bun.spawn>;

const CHANGE = "PAGE-availability";

const get = async <T>(path: string): Promise<T> => (await (await fetch(`${url}${path}`)).json()) as T;

beforeAll(async () => {
  tmp = await testTempDir("harness-availability-route");
  ({ server, url } = await startTestServer(tmp));
  // The default workspace turns Claude Code off for itself, pins its orchestrator to it, and chooses
  // it as its subagent default.
  const view = await get<SettingsView>("/api/settings");
  const saved = await fetch(`${url}/api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...view.file,
      workspaces: [
        {
          id: "default",
          name: "Default workspace",
          settings: {
            disabledHarnesses: ["claude"],
            orchestratorHarnessProfile: "builtin:claude",
            harnessProfileDefaults: { subagents: "builtin:claude" },
          },
        },
      ],
    }),
  });
  expect(saved.status).toBe(200);
  const created = await fetch(`${url}/api/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: CHANGE, title: "Availability", state: "Ideation", workspace: "default" }),
  });
  expect(created.status).toBe(201);
}, 60_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("the catalog reads Global's off list, or a workspace's own, and refuses a workspace it does not have", async () => {
  const global = await get<HarnessCatalogResponseDto>("/api/harnesses");
  expect(global.harnesses.find((one) => one.id === "claude")?.enabled).toBe(true);
  const workspace = await get<HarnessCatalogResponseDto>("/api/harnesses?workspace=default");
  const claude = workspace.harnesses.find((one) => one.id === "claude");
  expect(claude?.enabled).toBe(false);
  expect(claude?.unavailable).toBe("Claude Code is turned off in Settings › Harnesses");
  // Exactly one default, whichever can run here.
  expect(workspace.harnesses.filter((one) => one.default)).toHaveLength(1);
  expect((await fetch(`${url}/api/harnesses?workspace=nope`)).status).toBe(400);
});

test("the workspace's profiles on a harness turned off are marked with why, and its default is the catalog's", async () => {
  const choices = await get<HarnessProfileChoicesResponseDto>("/api/harness-profiles?workspace=default");
  expect(choices.harnessProfiles.find((one) => one.key === "builtin:claude")?.unavailable).toBe(
    "Claude Code is turned off in Settings › Harnesses",
  );
  const listed = await get<HarnessProfileListResponseDto>(`/api/changes/${CHANGE}/harness-profiles?views=0`);
  expect(listed.harnessProfiles.find((one) => one.key === "builtin:claude")?.unavailable).toContain(
    "turned off",
  );
  const catalog = await get<HarnessCatalogResponseDto>("/api/harnesses?workspace=default");
  const builtin = catalog.harnesses.find((one) => one.default)?.builtinProfile;
  expect(listed.selection.userDefault).toBe(builtin ?? "");
  // A default the user chose is never replaced: it stays, and its profile says why it cannot run.
  expect(listed.selection.subagentDefault).toBe("builtin:claude");
  expect(listed.selection.userDefaultNote).toBe(catalog.defaultNote);
  // Its own note only: the subagent default is configured, so it has none.
  expect(listed.selection.subagentDefaultNote).toBeUndefined();
});

test("a start on a harness turned off is refused, naming where it is turned on", async () => {
  const window = await fetch(`${url}/api/changes/${CHANGE}/harness-window`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ harnessProfile: "builtin:claude" }),
  });
  expect(window.status).toBe(400);
  expect(((await window.json()) as { error: string }).error).toContain("turned off in Settings › Harnesses");
  // A harness that cannot resume by id is not handed a session to resume.
  const resumed = await fetch(`${url}/api/changes/${CHANGE}/harness-window`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      harnessProfile: "builtin:antigravity",
      directory: "/the/change",
      resume: { harness: "antigravity", sessionId: "conv-1" },
    }),
  });
  expect(resumed.status).toBe(400);
  expect(((await resumed.json()) as { error: string }).error).toContain("cannot resume a session by its id");
  const project = await fetch(`${url}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Notes" }),
  });
  expect(project.status).toBe(201);
  const orchestrator = await fetch(`${url}/api/orchestrator/pane?workspace=default&project=notes`, {
    method: "POST",
  });
  expect(orchestrator.status).toBe(400);
  expect(((await orchestrator.json()) as { error: string }).error).toContain(
    "turned off in Settings › Harnesses",
  );
  // Refused before anything is written: nothing of the orchestrator's anywhere in the server's tree
  // (its generated environment).
  const written = (await readdir(tmp, { recursive: true })).filter((path) => path.includes("orchestrator"));
  expect(written).toEqual([]);
});
