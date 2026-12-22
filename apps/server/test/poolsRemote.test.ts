import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { PoolsResponseDto } from "@corvi/contracts/pools";
import type { SettingsViewDto } from "@corvi/contracts/api";
import { gatewayRoutes } from "../src/gateway/routes.ts";
import { poolsRoutes } from "../src/pools/routes.ts";
import { routeFetchOf, startTestServer, stopTestServer, testTempDir, writeTestConfig } from "./helpers.ts";

/**
 * A remote workspace's pools belong to its own server: they are read there through the gateway, with
 * the limits that server has, and this one refuses to answer for them.
 */
let tmp: string;
let remote: ReturnType<typeof Bun.spawn>;
let url: string;

beforeAll(async () => {
  tmp = await testTempDir("pools-remote");
  ({ server: remote, url } = await startTestServer(tmp));
  writeTestConfig({ workspaces: [{ id: "far", name: "Far", remote: { url, workspace: "default" } }] });
}, 60_000);

afterAll(async () => {
  await stopTestServer(remote, tmp);
  await rm(tmp, { recursive: true, force: true });
});

test("a remote workspace's pools are read from its own server", async () => {
  const { file } = (await (await fetch(`${url}/api/settings`)).json()) as SettingsViewDto;
  const saved = await fetch(`${url}/api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...file, pools: [{ name: "theirs", target: {}, active: 1, total: 2 }] }),
  });
  expect(saved.status).toBe(200);

  const answer = await routeFetchOf(gatewayRoutes)("/remote/far/api/pools?workspace=default");
  const { workspace, pools } = (await answer.json()) as PoolsResponseDto;
  expect(workspace).toBe("default");
  expect(pools).toMatchObject([{ name: "theirs", activeLimit: 1, totalLimit: 2, sessions: [], queue: [] }]);

  expect((await routeFetchOf(poolsRoutes)("/api/pools?workspace=far")).status).toBe(400);
});
