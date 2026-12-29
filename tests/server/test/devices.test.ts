/** Devices and the port for other machines: who gets in, with what, and when that ends. */
import { beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { until, waitFor } from "@corvi/test-support/wait";
import { apiOf } from "../src/api.ts";
import { bearer, pairDevice, reservePort, sendLines, upgradeStatus } from "../src/machines.ts";
import { openSocket } from "../src/sockets.ts";
import { suite } from "../src/suite.ts";

let port = 0;
const corvi = suite("suite-devices", {
  before: async (root) => {
    port = await reservePort();
    await Bun.write(join(root, "config.json"), JSON.stringify({ remoteAccess: { enabled: true, port } }));
  },
});
const { api } = corvi;
const externalUrl = (): string => `http://127.0.0.1:${port}`;
/** The server as another machine reaches it. */
const outside = apiOf(externalUrl);

const REDEEM = "/api/devices/pairing-codes/redeem";
const newCode = async (): Promise<string> => (await api.post("/api/devices/pairing-codes")).body.code;
const statusWith = async (headers: Record<string, string>, path = "/api/devices"): Promise<number> =>
  (await outside.get(path, { headers })).status;
type Stored = {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
};
const stored = async (id: string): Promise<Stored | undefined> =>
  ((await corvi.json("config.json")).devices as Stored[]).find((device) => device.id === id);

/** An event stream on the port for other machines; `ended` settles when the server ends it. */
const follow = async (
  headers: Record<string, string>,
): Promise<{ ended: Promise<void>; text: () => string }> => {
  const response = await fetch(`${externalUrl()}/api/events`, { headers });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  await reader.read();
  let text = "";
  const decoder = new TextDecoder();
  const ended = (async (): Promise<void> => {
    for (let read = await reader.read(); !read.done; read = await reader.read())
      text += decoder.decode(read.value, { stream: true });
  })().catch(() => undefined);
  return { ended, text: () => text };
};

beforeAll(async () => {
  // A socket that opens needs a speech program; this one only waits for its input to end.
  const program = await corvi.write("data/corvi/voice/whisper-stream", "#!/bin/sh\nexec cat >/dev/null\n");
  await Bun.$`chmod +x ${program}`.quiet();
  await corvi.write("data/corvi/voice/model.bin", "a model");
});

test("a code is good for one device and a few minutes, typed as it comes", async () => {
  const made = await api.post("/api/devices/pairing-codes");
  expect(made.status).toBe(201);
  expect(made.body.code).toMatch(/^[0-9A-F]{16}$/);
  const minutes = (Date.parse(made.body.expiresAt) - Date.now()) / 60_000;
  expect(minutes).toBeGreaterThan(3);
  expect(minutes).toBeLessThanOrEqual(5);

  const typed = ` ${made.body.code.toLowerCase()} `;
  const redeemed = await api.post(REDEEM, { code: typed, name: " Phone " });
  expect(redeemed.status).toBe(201);
  expect(redeemed.body.device).toMatchObject({ name: "Phone" });
  expect(redeemed.body.token).toMatch(/^[\w-]{43}$/);
  expect((await api.post(REDEEM, { code: made.body.code })).status).toBe(400);

  const unnamed = await api.post(REDEEM, { code: await newCode(), name: "  " });
  expect(unnamed.body.device.name).toBe("Unnamed device");
});

test("one code redeemed twice at once makes one device, two codes make two", async () => {
  const names = async (): Promise<string[]> =>
    (await api.get("/api/devices")).body.devices.map((device: { name: string }) => device.name);
  const code = await newCode();
  const same = await Promise.all([
    api.post(REDEEM, { code, name: "A" }),
    api.post(REDEEM, { code, name: "A" }),
  ]);
  expect(same.map(({ status }) => status).sort()).toEqual([201, 400]);
  expect((await names()).filter((name) => name === "A")).toHaveLength(1);
  await Promise.all(["B", "C"].map((name) => pairDevice(api, name)));
  expect(await names()).toEqual(expect.arrayContaining(["B", "C"]));
});

test("the file holds a hash of the token, for its owner alone, and nothing reads it back", async () => {
  const { id, token } = await pairDevice(api, "Hashed");
  expect(await stored(id)).toEqual({
    id,
    name: "Hashed",
    tokenHash: createHash("sha256").update(token).digest("hex"),
    createdAt: expect.any(String),
  });
  for (const name of ["config.json", "config.json.bak"]) {
    const path = join(corvi.root(), name);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).not.toContain(token);
  }
  const { tokenHash } = (await stored(id))!;
  for (const path of ["/api/devices", "/api/settings", "/api/workspaces"]) {
    const { text } = await api.get(path);
    expect(text).not.toContain(token);
    expect(text).not.toContain(tokenHash);
  }
});

test("without a token every route is closed to another machine, but for redeeming a code", async () => {
  const routes = (await readFile(join(import.meta.dirname, "../routes.txt"), "utf8"))
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(" ") as [string, string]);
  // The list is kept by hand. An extension's routes are under one line there.
  const shapes = await Bun.file(join(import.meta.dirname, "../../../apps/api/shapes.json")).json();
  const known = Object.keys({ ...shapes.answers, ...shapes.requests }).filter(
    (key) => !key.includes("/ext/"),
  );
  expect(known.length).toBeGreaterThan(100);
  const listed = new Set(routes.map((route) => route.join(" ")));
  expect(known.filter((route) => !listed.has(route))).toEqual([]);
  // Asked with `fetch` itself: a refusal is no test of what the route does.
  const open = await Promise.all(
    routes.map(async ([method, route]) => {
      const path = route.replaceAll(/:\w+|\*/g, "x");
      const { status } = await fetch(`${externalUrl()}${path}`, {
        method,
        ...(method === "GET" ? {} : { body: "{}", headers: { "content-type": "application/json" } }),
      });
      return status === 401 ? [] : [`${method} ${route} ${status}`];
    }),
  );
  expect(open.flat().sort()).toEqual([`POST /api/devices/pair 400`, `POST ${REDEEM} 400`]);
  // Nor does a path that no route has say so.
  expect(await statusWith({}, "/api/no-such-route")).toBe(401);
});

test("what is refused has not run", async () => {
  const body = { id: "DEV-NO", state: "Ideation" };
  expect((await outside.post("/api/changes", body)).status).toBe(401);
  expect((await outside.post("/api/changes", body, { headers: bearer("wrong") })).status).toBe(401);
  expect((await api.get("/api/changes/DEV-NO")).status).toBe(404);
});

test("a token works as a bearer or in the cookie, and nothing else does", async () => {
  const { id, token } = await pairDevice(api, "Bearer");
  expect(await statusWith(bearer(token))).toBe(200);
  expect(await statusWith({ authorization: `bearer ${token}` })).toBe(200);
  expect(await statusWith({ cookie: `other=1; corvi_device=${token}` })).toBe(200);

  const { tokenHash } = (await stored(id))!;
  const wrong: Record<string, string>[] = [
    bearer("not-a-token"),
    bearer(tokenHash),
    bearer(token.slice(0, -1)),
    bearer(`${token}x`),
    bearer(id),
    { authorization: token },
    { authorization: `Basic ${btoa(`corvi:${token}`)}` },
    { authorization: "Bearer " },
    { cookie: `corvi_device=${tokenHash}` },
    { cookie: `device=${token}` },
    { "x-corvi-device": token },
    // The bearer is what counts when both are there.
    { ...bearer("not-a-token"), cookie: `corvi_device=${token}` },
  ];
  for (const headers of wrong) expect(await statusWith(headers)).toBe(401);
  expect(await statusWith({}, `/api/devices?token=${token}&corvi_device=${token}`)).toBe(401);
});

test("no way to write a path gets around the token", async () => {
  const { host } = new URL(externalUrl());
  const answerTo = (path: string): Promise<string> =>
    sendLines(externalUrl(), [`GET ${path} HTTP/1.1`, `Host: ${host}`, "Connection: close"]);
  await pairDevice(api, "Path secret");
  for (const path of [
    "/api/devices/",
    "/api/devices?x=/api/devices/pair",
    "/x/../api/devices",
    "/x/%2e%2e/api/devices",
    "/./api/devices",
    "/api/devices/pair/../",
    `${REDEEM}/../../../devices`,
  ])
    expect(await answerTo(path)).toStartWith("HTTP/1.1 401 ");
  for (const path of ["//api/devices", "/\\api/devices", "/%61pi/devices", "/API/devices", "/api%2Fdevices"])
    expect(await answerTo(path)).not.toContain("Path secret");
  // Only the redemption itself is open, however it is written.
  expect((await outside.get(REDEEM)).status).toBe(401);
  expect((await outside.get("/api/devices/pair")).status).toBe(401);
  expect((await outside.post(`${REDEEM}/`, { code: "0000000000000001" })).status).toBe(400);
});

test("a host that is no name is refused before anything else is looked at", async () => {
  for (const host of ["[", "a b", "]:1", "[::1"]) {
    const lines = ["GET /api/devices HTTP/1.1", `Host: ${host}`, "Connection: close"];
    expect([host, await sendLines(externalUrl(), lines)]).toEqual([
      host,
      expect.stringMatching(/^HTTP\/1\.1 400 /),
    ]);
  }
  expect((await outside.get("/api/devices")).status).toBe(401);
});

test("a token does not let another website in", async () => {
  const { token } = await pairDevice(api, "Browser");
  const cookie = `corvi_device=${token}`;
  expect(await statusWith({ cookie, "sec-fetch-site": "cross-site" })).toBe(403);
  expect(await statusWith({ cookie, origin: "https://example.com" })).toBe(403);
  expect(await statusWith({ cookie, origin: externalUrl() })).toBe(200);
  // Also where no token is asked for.
  const code = await newCode();
  const elsewhere = { headers: { origin: "https://example.com" } };
  expect((await outside.post(REDEEM, { code }, elsewhere)).status).toBe(403);
  expect((await outside.post(REDEEM, { code })).status).toBe(201);
});

test("a page that pairs gets the token in a cookie it cannot read", async () => {
  const code = await newCode();
  expect((await api.post("/api/devices/pair", { code, name: "Here" })).status).toBe(400);
  // Refused on this machine's own port, where there is nothing to pair; the code is still good.
  const paired = await outside.post("/api/devices/pair", { code, name: "Page" });
  expect(paired.status).toBe(201);
  expect(Object.keys(paired.body)).toEqual(["device"]);
  expect(paired.headers.get("cache-control")).toBe("no-store");
  const cookie = paired.headers.get("set-cookie") ?? "";
  const [value = "", ...attributes] = cookie.split("; ");
  expect(value).toMatch(/^corvi_device=[\w-]{43}$/);
  expect(attributes).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]));
  expect((await outside.get("/api/devices/session", { headers: { cookie: value } })).body).toEqual({
    authenticated: true,
    local: false,
    device: expect.objectContaining({ id: paired.body.device.id, name: "Page" }),
  });
  expect((await api.get("/api/devices/session")).body).toEqual({ authenticated: true, local: true });

  const redeemed = await outside.post(REDEEM, { code: await newCode() });
  expect(redeemed.headers.get("set-cookie")).toStartWith(`corvi_device=${redeemed.body.token};`);
  expect(redeemed.headers.get("cache-control")).toBe("no-store");
  const local = await api.post(REDEEM, { code: await newCode() });
  expect(local.headers.get("set-cookie")).toBeNull();
  expect(local.headers.get("cache-control")).toBe("no-store");
});

test("a device that asks something is seen, which is written now and then", async () => {
  const { id, token } = await pairDevice(api, "Seen");
  expect((await stored(id))?.lastSeenAt).toBeUndefined();
  expect(await statusWith(bearer(token))).toBe(200);
  const first = (await stored(id))?.lastSeenAt;
  expect(Date.parse(first ?? "")).toBeGreaterThan(Date.now() - 60_000);
  expect(await statusWith(bearer(token))).toBe(200);
  expect((await stored(id))?.lastSeenAt).toBe(first);
  const listed = (await api.get("/api/devices")).body.devices.find((device: Stored) => device.id === id);
  expect(listed.lastSeenAt).toBe(first);
});

test("a socket asks for the token before it opens", async () => {
  const path = "/api/voice/socket";
  expect(await upgradeStatus(externalUrl(), path)).toBe(401);
  expect(await upgradeStatus(externalUrl(), path, bearer("wrong"))).toBe(401);
  expect(await upgradeStatus(externalUrl(), "/remote/x/api/voice/socket")).toBe(401);
  const { token } = await pairDevice(api, "Socket");
  const other = { ...bearer(token), Origin: "https://example.com" };
  expect(await upgradeStatus(externalUrl(), path, other)).toBe(403);
  for (const headers of [bearer(token), { cookie: `corvi_device=${token}` }]) {
    const socket = await openSocket(externalUrl(), path, headers);
    socket.close();
    await socket.closed;
  }
});

test("revoking a device ends what it has open and may ask, and nothing of another", async () => {
  const lost = await pairDevice(api, "Lost");
  const kept = await pairDevice(api, "Kept");
  const waiting = await newCode();
  const lostStream = await follow(bearer(lost.token));
  const keptStream = await follow(bearer(kept.token));
  const lostSocket = await openSocket(externalUrl(), "/api/voice/socket", bearer(lost.token));

  const revoked = await api.delete(`/api/devices/${lost.id}`);
  expect(revoked.status).toBe(200);
  expect(typeof revoked.body.device.revokedAt).toBe("string");
  await lostStream.ended;
  await lostSocket.closed;
  expect(await statusWith(bearer(lost.token))).toBe(401);
  expect(await statusWith({ cookie: `corvi_device=${lost.token}` })).toBe(401);
  expect(await upgradeStatus(externalUrl(), "/api/voice/socket", bearer(lost.token))).toBe(401);
  expect(await statusWith(bearer(kept.token))).toBe(200);
  // The other one's stream is still there when something happens next.
  expect((await api.post("/api/changes", { id: "STILL-OPEN", state: "Ideation" })).status).toBe(201);
  await until(() => Promise.resolve(keptStream.text().includes("event: changes")), true);
  // A code given out before is not worth anything any more.
  expect((await outside.post(REDEEM, { code: waiting })).status).toBe(400);

  // The record stays, and a second time changes nothing.
  expect((await stored(lost.id))?.revokedAt).toBe(revoked.body.device.revokedAt);
  expect((await api.delete(`/api/devices/${lost.id}`)).body).toEqual(revoked.body);
  expect((await api.delete("/api/devices/nobody")).status).toBe(404);
});

test("a device can revoke itself, and hears that it did", async () => {
  const { id, token } = await pairDevice(api, "Leaving");
  const answer = await outside.delete(`/api/devices/${id}`, undefined, { headers: bearer(token) });
  expect(answer.status).toBe(200);
  expect(answer.body.device.id).toBe(id);
  expect(await statusWith(bearer(token))).toBe(401);
});

test("what someone writes in the file about a device counts, without a restart", async () => {
  const gone = await pairDevice(api, "Taken out");
  const less = await pairDevice(api, "With a role");
  const kept = await pairDevice(api, "Still here");
  const file = await corvi.json("config.json");
  await corvi.write("config.json", {
    ...file,
    devices: [
      ...(file.devices as Stored[])
        .filter(({ id }) => id !== gone.id)
        // Another version of Corvi gave such a device less than a person's: it gets nothing here.
        .map((device) => (device.id === less.id ? { ...device, role: "worker" } : device)),
      { id: "broken", tokenHash: "" },
      "nonsense",
    ],
  });
  await until(() => statusWith(bearer(gone.token)), 401);
  expect(await statusWith(bearer(less.token))).toBe(401);
  expect(await statusWith(bearer(""))).toBe(401);
  expect(await statusWith(bearer(kept.token))).toBe(200);
  const { devices } = (await api.get("/api/devices")).body;
  expect(devices.map((device: Stored) => device.id)).not.toContain("broken");
});

test("a restart keeps the devices and forgets the codes", async () => {
  const { token } = await pairDevice(api, "Stays");
  const code = await newCode();
  await corvi.restart();
  expect(await statusWith(bearer(token))).toBe(200);
  expect((await outside.post(REDEEM, { code })).status).toBe(400);
});

test("both ports are of this machine alone", async () => {
  const addresses = Object.values(networkInterfaces())
    .flatMap((all) => all ?? [])
    .filter(({ internal, family }) => !internal && family === "IPv4")
    .map(({ address }) => address);
  const reaches = (address: string, to: number): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = connect({ host: address, port: to, timeout: 2000 });
      const settle = (reached: boolean) => (): void => {
        socket.destroy();
        resolve(reached);
      };
      socket.once("connect", settle(true));
      socket.once("error", settle(false));
      socket.once("timeout", settle(false));
    });
  const own = Number(new URL(corvi.server().url).port);
  for (const to of [own, port]) {
    expect(await reaches("127.0.0.1", to)).toBe(true);
    for (const address of addresses) expect(await reaches(address, to)).toBe(false);
  }
});

test("the port opens, moves and closes with the settings, and one that is taken is said", async () => {
  const { token } = await pairDevice(api, "Mover");
  const reached = (to: number): Promise<number> =>
    fetch(`http://127.0.0.1:${to}/api/devices`, { headers: bearer(token) }).then(
      ({ status }) => status,
      () => 0,
    );
  const save = async (enabled: boolean, to: number): Promise<{ listening: boolean; error?: string }> => {
    const saved = await api.put("/api/settings", { remoteAccess: { enabled, port: to } });
    expect(saved.status).toBe(200);
    return saved.body.remoteAccessStatus;
  };
  const second = await reservePort();
  expect(await save(true, second)).toMatchObject({ enabled: true, listening: true, port: second });
  expect(await reached(second)).toBe(200);
  expect(await reached(port)).toBe(0);

  // The record a server leaves of itself says where other machines reach it, as it was at its start.
  await corvi.restart();
  const own = new URL(corvi.server().url).port;
  const record = await corvi.json("state", "corvi", `corvi-app-${own}.json`);
  expect(record.remoteUrl).toBe(`http://127.0.0.1:${second}/`);

  const blocker = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => blocker.once("listening", resolve));
  const taken = (blocker.address() as { port: number }).port;
  try {
    const status = await save(true, taken);
    expect(status).toMatchObject({ enabled: true, listening: false });
    expect(status.error).toBeString();
    expect((await api.get("/api/devices")).status).toBe(200);
  } finally {
    blocker.close();
  }

  expect(await save(false, second)).toEqual({ enabled: false, listening: false } as never);
  expect(await reached(second)).toBe(0);
  expect(await save(true, port)).toMatchObject({ listening: true });
  await waitFor("the first port to answer again", async () => (await reached(port)) === 200);
});

// The last ones: they use up what a server allows, which only a restart gives back.
test("guessing one code stops after a few times", async () => {
  await corvi.restart();
  const guess = (): Promise<number> =>
    outside.post(REDEEM, { code: "FFFFFFFFFFFFFFFF" }).then(({ status }) => status);
  const answers: number[] = [];
  for (let at = 0; at < 6; at++) answers.push(await guess());
  expect(answers).toEqual([400, 400, 400, 400, 400, 429]);
});

test("after many attempts nobody pairs for a while, also with a body that is none; devices go on", async () => {
  const { token } = await pairDevice(api, "Before");
  await corvi.restart();
  const code = await newCode();
  const attempt = (at: number): ReturnType<typeof outside.post> =>
    outside.post(at % 2 === 0 ? REDEEM : "/api/devices/pair", at % 3 === 0 ? "{" : { code: `WRONG-${at}` });
  for (let at = 0; at < 60; at++) expect((await attempt(at)).status).toBe(400);
  for (const path of [REDEEM, "/api/devices/pair"]) {
    const limited = await outside.post(path, { code });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  }
  expect(await statusWith(bearer(token))).toBe(200);
});
