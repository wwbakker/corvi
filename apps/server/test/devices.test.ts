import { afterAll, expect, test } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type {
  DeviceDto,
  PairingCodeResponseDto,
  RedeemPairingCodeResponseDto,
} from "@corvi/contracts/devices";
import { deviceTokenMatches, hashDeviceToken } from "@corvi/configuration/node/devices";
import {
  authorizeExternalRequest,
  createPairingCode,
  listDevices,
  redeemPairingCode,
  revokeDevice,
} from "../src/devices/server/index.ts";
import { devicesRoutes } from "../src/devices/routes.ts";
import { serverRequest } from "../src/capabilities/request.ts";
import { serve } from "../src/capabilities/serve.ts";
import { settingsViewSync, writeSettings } from "../src/settings/server/index.ts";
import { MASK } from "../src/settings/server/secrets.ts";
import { configPath, readFileSync, runtimeConfig } from "../src/workspace/server/index.ts";
import { runEffect, runEffectWithTestClock, writeTestConfig } from "./helpers.ts";

/**
 * Device identity and pairing: a code is single-use and expires, redemption stores only a hash
 * and shows the token once, revocation ends trust, no read surface — the device list or the
 * settings view — ever carries the stored hash, and concurrent config mutations cannot lose a
 * redemption or resurrect a revoked device.
 */

type RouteTable = Record<string, { readonly [method: string]: (req: Request) => Promise<Response> }>;
const routes = devicesRoutes as unknown as RouteTable;

const request = (path: string, method: string, body?: unknown): Promise<Response> =>
  routes[path]![method]!(
    serverRequest(`http://127.0.0.1:4000${path}`, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

/** A parameter route is called directly, so Bun's own router is not there to fill `req.params`;
 * the test states the path parameter the way the router would. */
const revoke = (id: string): Promise<Response> => {
  const req = serverRequest(`http://127.0.0.1:4000/api/devices/${id}`, {
    method: "DELETE",
    headers: { "sec-fetch-site": "same-origin" },
  });
  Object.assign(req, { params: { id } });
  return routes["/api/devices/:id"]!.DELETE!(req);
};

const newCode = (): Promise<PairingCodeResponseDto> =>
  request("/api/devices/pairing-codes", "POST").then((r) => r.json()) as Promise<PairingCodeResponseDto>;

const redeem = (code: string, name?: string): Promise<RedeemPairingCodeResponseDto> =>
  request("/api/devices/pairing-codes/redeem", "POST", { code, name }).then((r) =>
    r.json(),
  ) as Promise<RedeemPairingCodeResponseDto>;

const pair = async (name?: string): Promise<RedeemPairingCodeResponseDto> =>
  redeem((await newCode()).code, name);

/** Put a config file in place and refill the snapshot, so a tolerance case starts from a known
 * file rather than whatever earlier cases left behind. */
// The config file and its snapshot are shared with the files that run after this one in the same
// process (CI runs them serially): leave them as every test starts, with nothing configured.
afterAll(() => writeTestConfig({}));

test("a pairing code is single-use", async () => {
  const created = await newCode();
  expect(created.code).toMatch(/^[0-9A-F]{16}$/);
  expect(new Date(created.expiresAt).getTime()).toBeGreaterThan(Date.now());

  const first = await request("/api/devices/pairing-codes/redeem", "POST", {
    code: created.code,
    name: "Laptop",
  });
  expect(first.status).toBe(201);
  const body = (await first.json()) as RedeemPairingCodeResponseDto;
  expect(body.device.name).toBe("Laptop");
  // 256 bits in base64url: at least 43 characters worth of token.
  expect(body.token.length).toBeGreaterThanOrEqual(43);
  expect(body.device).not.toHaveProperty("tokenHash");

  // The second attempt is refused, and it is the caller's mistake, not a missing route.
  const second = await request("/api/devices/pairing-codes/redeem", "POST", { code: created.code });
  expect(second.status).toBe(400);

  // A code that was never issued is refused too.
  const unknown = await request("/api/devices/pairing-codes/redeem", "POST", { code: "ZZZZZZZZZZZZZZZZ" });
  expect(unknown.status).toBe(400);
});

test("a pairing code is accepted regardless of case and surrounding space", async () => {
  const created = await newCode();
  const redeemed = await redeem(`  ${created.code.toLowerCase()}  `, "Typed by hand");
  expect(redeemed.device.name).toBe("Typed by hand");
});

test("a pairing code expires after its TTL", async () => {
  const outcome = await runEffectWithTestClock(
    Effect.gen(function* () {
      const created = yield* createPairingCode();
      yield* TestClock.adjust("6 minutes");
      return yield* Effect.result(redeemPairingCode({ code: created.code }));
    }),
  );
  expect(outcome._tag).toBe("Failure");
  if (outcome._tag === "Failure") expect(outcome.failure.message).toContain("expired");
});

test("a device can be revoked, and revoking an unknown one is not found", async () => {
  const { device } = await pair("Phone");
  const revoked = await revoke(device.id);
  expect(revoked.status).toBe(200);
  const body = (await revoked.json()) as { device: { revokedAt?: string } };
  expect(body.device.revokedAt).toBeDefined();

  const missing = await runEffect(Effect.result(revokeDevice("no-such-device")));
  expect(missing._tag).toBe("Failure");
});

test("revoking a device invalidates outstanding pairing codes", async () => {
  const { device } = await pair("To revoke");
  const pending = await runEffect(createPairingCode());
  await runEffect(revokeDevice(device.id));
  // The code minted before the revocation must not mint a fresh device after it.
  const outcome = await runEffect(Effect.result(redeemPairingCode({ code: pending.code })));
  expect(outcome._tag).toBe("Failure");
});

test("revoking a device closes what it has open, and nothing of another device", async () => {
  const [lost, kept] = [await pair("lost"), await pair("kept")];
  const listener = await serve({
    port: 0,
    routes: {
      "/api/stream": () =>
        new Response(new ReadableStream({ start: (stream) => stream.enqueue(new Uint8Array([1])) })),
      "/api/socket": (req: Request, server: { upgrade: (req: Request) => boolean }) =>
        server.upgrade(req) ? undefined : new Response("no upgrade", { status: 400 }),
      "/api/devices/:id": routes["/api/devices/:id"],
    },
    authorize: authorizeExternalRequest,
  });
  const as = (token: string): { readonly headers: Record<string, string> } => ({
    headers: { authorization: `Bearer ${token}`, "sec-fetch-site": "same-origin" },
  });
  const stream = async (token: string): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
    const reader = (await fetch(new URL("/api/stream", listener.url), as(token))).body!.getReader();
    await reader.read();
    return reader;
  };
  const ended = (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<boolean> =>
    reader.read().then(
      ({ done }) => done,
      () => true,
    );
  const socket = async (token: string): Promise<WebSocket> => {
    const opened = new WebSocket(new URL("/api/socket", listener.url), as(token) as never);
    await new Promise((resolve, reject) => {
      opened.onopen = resolve;
      opened.onerror = reject;
    });
    return opened;
  };
  try {
    const lostStream = await stream(lost.token);
    const lostSocket = await socket(lost.token);
    const lostSocketClosed = new Promise((resolve) => (lostSocket.onclose = resolve));
    const keptStream = await stream(kept.token);
    const keptSocket = await socket(kept.token);

    // The device revokes itself, so its own request is among its connections and is still answered.
    const answer = await fetch(new URL(`/api/devices/${lost.device.id}`, listener.url), {
      method: "DELETE",
      ...as(lost.token),
    });
    expect(answer.status).toBe(200);
    expect(await ended(lostStream)).toBe(true);
    await lostSocketClosed;
    expect((await fetch(new URL("/api/stream", listener.url), as(lost.token))).status).toBe(401);

    expect(keptSocket.readyState).toBe(WebSocket.OPEN);
    expect(await Promise.race([ended(keptStream), Bun.sleep(100).then(() => "open")])).toBe("open");
    keptSocket.close();
    await keptStream.cancel();
  } finally {
    listener.stop();
  }
});

test("a request that is let in while its device is being revoked does not run", async () => {
  const { device, token } = await pair("racing");
  const connection = new AbortController();
  const request = serverRequest("http://127.0.0.1:4000/api/changes", {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
  // The revocation is under way, and the config still has the device when the request comes in.
  const revoking = revoke(device.id);
  const refused = await authorizeExternalRequest(request, {
    closed: connection.signal,
    close: () => connection.abort(),
  });
  expect((await revoking).status).toBe(200);
  expect(refused?.status).toBe(401);
  expect(connection.signal.aborted).toBe(true);
});

test("the raw token is stored as a hash and never returned by a read", async () => {
  const { device, token } = await pair();
  const text = await readFile(configPath(), "utf8");
  expect(text).not.toContain(token);
  const stored = (JSON.parse(text) as { devices: DeviceDto[] }).devices.find((d) => d.id === device.id);
  expect(stored?.tokenHash).toBe(hashDeviceToken(token));
  // The file may hold tokens, so the device write is owner-only like the settings write; the
  // replaced version is kept owner-only too.
  expect((await stat(configPath())).mode & 0o777).toBe(0o600);
  expect((await stat(`${configPath()}.bak`)).mode & 0o777).toBe(0o600);

  // The comparison is the one enforcement will use: right token matches, wrong or malformed one
  // does not.
  expect(deviceTokenMatches(token, stored!.tokenHash)).toBe(true);
  expect(deviceTokenMatches(`${token}x`, stored!.tokenHash)).toBe(false);
  expect(deviceTokenMatches(token, "not-a-hash")).toBe(false);

  const listed = (await request("/api/devices", "GET").then((r) => r.json())) as {
    devices: { id: string; tokenHash?: string }[];
  };
  const seen = listed.devices.find((d) => d.id === device.id);
  expect(seen).toBeDefined();
  expect(seen).not.toHaveProperty("tokenHash");
  expect(JSON.stringify(listed)).not.toContain(token);
});

test("the settings view masks device hashes and a save keeps the stored one", async () => {
  const { device, token } = await pair("Desktop");
  const storedHash = hashDeviceToken(token);

  const view = settingsViewSync();
  expect(view.file.devices?.find((d) => d.id === device.id)?.tokenHash).toBe(MASK);
  expect(view.effective.devices?.find((d) => d.id === device.id)?.tokenHash).toBe(MASK);
  // Neither the hash nor the raw token appears anywhere in the read.
  expect(JSON.stringify(view)).not.toContain(storedHash);
  expect(JSON.stringify(view)).not.toContain(token);
  // The redaction copies: the config a request is reading still holds the real hash.
  expect(runtimeConfig().devices.find((d) => d.id === device.id)?.tokenHash).toBe(storedHash);

  // A settings-page save hands the masked list back; the stored device wins, so the mask never
  // becomes the stored hash.
  await runEffect(writeSettings(view.file));
  expect(readFileSync().devices?.find((d) => d.id === device.id)?.tokenHash).toBe(storedHash);
  const written = await readFile(configPath(), "utf8");
  expect(written).not.toContain(MASK);
  expect(written).toContain(storedHash);
});

test("pairing preserves the rest of the config file", async () => {
  await writeTestConfig({
    changesRoot: "/tmp/corvi-preserve-changes",
    extensionSettings: { jira: { project: "PROJ" } },
    workspaces: [{ id: "client", name: "Client" }],
  });
  const { device } = await pair("Preserve");
  const written = JSON.parse(await readFile(configPath(), "utf8")) as {
    changesRoot?: string;
    extensionSettings?: unknown;
    workspaces?: unknown[];
    devices?: DeviceDto[];
  };
  expect(written.changesRoot).toBe("/tmp/corvi-preserve-changes");
  expect(written.extensionSettings).toEqual({ jira: { project: "PROJ" } });
  expect(written.workspaces).toEqual([{ id: "client", name: "Client" }]);
  expect(written.devices?.some((d) => d.id === device.id)).toBe(true);
});

test("two concurrent redemptions of distinct codes both land", async () => {
  const [first, second] = await Promise.all([newCode(), newCode()]);
  const [a, b] = await Promise.all([
    runEffect(redeemPairingCode({ code: first.code, name: "Concurrent A" })),
    runEffect(redeemPairingCode({ code: second.code, name: "Concurrent B" })),
  ]);
  const listed = await runEffect(listDevices());
  expect(listed.some((d) => d.id === a.device.id)).toBe(true);
  expect(listed.some((d) => d.id === b.device.id)).toBe(true);
});

test("a settings save cannot resurrect a concurrently revoked device", async () => {
  const { device } = await pair("Interleaved");
  await Promise.all([
    runEffect(writeSettings({ notificationSound: false })),
    runEffect(revokeDevice(device.id)),
  ]);
  const listed = await runEffect(listDevices());
  expect(listed.find((d) => d.id === device.id)?.revokedAt).toBeDefined();
});

test("one malformed device does not cost the rest of the config", async () => {
  const good: DeviceDto = {
    id: "good-device",
    name: "Good",
    tokenHash: hashDeviceToken("good-token"),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  await writeTestConfig({
    changesRoot: "/tmp/corvi-tolerant-changes",
    extensionSettings: { jira: { project: "TOLERANT" } },
    workspaces: [{ id: "client", name: "Client" }],
    devices: [good, { id: "bad-device", name: 7 }, "not a device"],
  });

  // The valid device and the rest of the file survive the malformed entry.
  expect(runtimeConfig().devices).toEqual([good]);
  expect(runtimeConfig().workspaces).toEqual([{ id: "client", name: "Client" }]);
  expect(runtimeConfig().extensionSettings).toEqual({ jira: { project: "TOLERANT" } });
  // The file still holds the workspace and the extension bag, not just the resolved snapshot.
  const written = readFileSync();
  expect(written.workspaces).toEqual([{ id: "client", name: "Client" }]);
  expect(written.extensionSettings).toEqual({ jira: { project: "TOLERANT" } });

  // The page's file view is filtered too: no bogus device is spread into the page's copy, and
  // its type is honest.
  expect(settingsViewSync().file.devices?.map((d) => d.id)).toEqual(["good-device"]);
});
