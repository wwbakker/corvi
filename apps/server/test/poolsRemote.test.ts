import { afterAll, beforeAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { MachinesResponseDto } from "@corvi/contracts/machines";
import { gatewayRoutes } from "../src/gateway/routes.ts";
import { routeFetchOf, startTestServer, stopTestServer, testTempDir, writeTestConfig } from "./helpers.ts";

/**
 * A remote workspace's work runs on its own server's machines: they are read there through the gateway,
 * with the limits that server has.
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

test("a remote workspace's machines are read from its own server", async () => {
  const set = await fetch(`${url}/api/machines/local/pools`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pools: [{ name: "theirs", active: 1, total: 2 }] }),
  });
  expect(set.status).toBe(200);

  const answer = await routeFetchOf(gatewayRoutes)("/remote/far/api/machines");
  const { machines } = (await answer.json()) as MachinesResponseDto;
  expect(machines[0]?.pools).toMatchObject([
    { name: "theirs", activeLimit: 1, totalLimit: 2, sessions: [], queue: [] },
  ]);
});
