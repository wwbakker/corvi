import { afterAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

import {
  ANDROID_APP_FILE,
  ANDROID_OFFER_FILE,
  type AndroidAppOfferDto,
  type BuiltAndroidApp,
  type PhonesDto,
} from "@corvi/contracts/android-app";
import { hashDeviceToken } from "@corvi/configuration/node/devices";
import { runtimeRemoteAccessStatus, setRemoteAccessStatus } from "../src/capabilities/runtime.ts";
import { makeRemoteAccess } from "../src/remote-access/server.ts";
import { installOnPhone, phones, type AndroidAppOptions } from "../src/app-update/android.ts";
import { androidAppRoutes } from "../src/app-update/routes.ts";
import { SERVER_STARTED_AT } from "../src/app-update/run-guard.ts";
import {
  fakeShell,
  reservePort,
  runWithShell,
  testTempDir,
  waitFor,
  writeTestConfig,
  type FakeShell,
} from "./helpers.ts";

/**
 * What a paired phone updates itself with, and the first install over USB. The build itself is scripted:
 * it needs the Android SDK (`apps/android/src/build.ts`).
 */

const APK = new Uint8Array(200_000).map((_, index) => index % 251);

const tmp = await testTempDir("android-app");
const root = join(tmp, "checkout");
const options: AndroidAppOptions = { root, app: true, androidDir: join(tmp, "android") };
await mkdir(join(root, "apps/android/src"), { recursive: true });
await Bun.write(join(root, "apps/android/src/build.ts"), "");
afterAll(() => rm(tmp, { recursive: true, force: true }));

const built: BuiltAndroidApp = {
  id: "abc",
  sha256: "def",
  size: APK.length,
  root,
  builtAt: new Date(SERVER_STARTED_AT - 1000).toISOString(),
};

const leave = async (offer: string | undefined): Promise<void> => {
  await rm(options.androidDir, { recursive: true, force: true });
  if (offer === undefined) return;
  await Bun.write(join(options.androidDir, ANDROID_APP_FILE), APK);
  await Bun.write(join(options.androidDir, ANDROID_OFFER_FILE), offer);
};

/** Asks over the listener a phone reaches, with a device token unless told otherwise. */
const withPhone = async (
  body: (get: (path: string, token?: string) => Promise<Response>) => Promise<void>,
): Promise<void> => {
  const device = {
    id: "phone",
    name: "Pixel",
    tokenHash: hashDeviceToken("secret"),
    createdAt: "2026-12-01T00:00:00Z",
  };
  const status = runtimeRemoteAccessStatus();
  const remote = makeRemoteAccess({ routes: androidAppRoutes(options), websocket: {} });
  // In the file: recording when the device was last seen reads it again.
  writeTestConfig({ devices: [device], remoteAccess: { enabled: true, port: await reservePort() } });
  try {
    await Effect.runPromise(remote.reconcile());
    const { url } = runtimeRemoteAccessStatus();
    await body((path, token = "secret") =>
      fetch(new URL(path, url), { headers: { authorization: `Bearer ${token}` } }),
    );
  } finally {
    remote.stop();
    setRemoteAccessStatus(status);
    writeTestConfig({});
  }
};

test("a phone is offered the app of the version that runs, and gets its bytes", async () => {
  await withPhone(async (get) => {
    await leave(JSON.stringify(built));
    const { offer } = (await (await get("/api/android-app")).json()) as AndroidAppOfferDto;
    expect(offer).toEqual({ id: "abc", sha256: "def", size: APK.length });
    const file = await get("/api/android-app/file");
    expect(file.headers.get("content-length")).toBe(String(APK.length));
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(APK);

    expect((await get("/api/android-app", "wrong")).status).toBe(401);
    expect((await get("/api/android-app/file", "wrong")).status).toBe(401);
  });
});

for (const [what, offer] of [
  ["nothing was built", undefined],
  [
    "it waits for the restart",
    JSON.stringify({ ...built, builtAt: new Date(Date.now() + 1000).toISOString() }),
  ],
  ["it is another checkout's", JSON.stringify({ ...built, root: tmp })],
  ["its description is cut off", JSON.stringify(built).slice(0, 40)],
  ["its time is none", JSON.stringify({ ...built, builtAt: "soon" })],
] as const)
  test(`no app is offered when ${what}`, async () => {
    await leave(offer);
    await withPhone(async (get) => {
      expect(await (await get("/api/android-app")).json()).toEqual({ offer: null });
      expect((await get("/api/android-app/file")).status).toBe(404);
    });
  });

// The install over USB.

const PIXEL = { serial: "A1", name: "Pixel 9", allowed: true };
const LOCKED = { serial: "B2", name: "B2", allowed: false };

/** A computer with the tools and these phones; `failing` is the flag of the command that fails. */
const computer = (connected: readonly unknown[], failing?: string): FakeShell =>
  fakeShell((cmd) => {
    if (failing !== undefined && cmd.includes(failing)) return { code: 1, stderr: "it broke" };
    return cmd.includes("--phones") ? JSON.stringify(connected) : undefined;
  });

const look = (shell: FakeShell): Promise<PhonesDto> => runWithShell(shell, phones(options));
const install = (
  shell: FakeShell,
  serial: string,
): Promise<{
  readonly _tag: string;
  readonly failure?: { readonly _tag: string; readonly reason: string };
}> => runWithShell(shell, Effect.result(installOnPhone(options, { serial }))) as never;

const ended = async (shell: FakeShell): Promise<PhonesDto["install"]> => {
  let last: PhonesDto["install"] = null;
  await waitFor("the install to end", async () => {
    last = (await look(shell)).install;
    return last?.state === "done" || last?.state === "failed";
  });
  return last;
};

test("the connected phones are listed, on a computer that can build the app", async () => {
  expect(await look(computer([]))).toEqual({ available: true, phones: [], install: null });
  expect((await look(computer([PIXEL, LOCKED]))).phones).toEqual([PIXEL, LOCKED]);
  expect(await look(computer([PIXEL], "--check"))).toEqual({ available: false, phones: [], install: null });
  const elsewhere = await runWithShell(computer([PIXEL]), phones({ ...options, app: false }));
  expect(elsewhere.available).toBe(false);
});

test("an install is refused for a phone that is gone or did not allow it", async () => {
  expect((await install(computer([]), "A1")).failure?.reason).toBe("the phone is not connected");
  expect((await install(computer([LOCKED]), "B2")).failure?.reason).toBe(
    "allow USB debugging on the phone first",
  );
});

test("an install builds the app and puts it on the chosen phone, one at a time", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const inner = computer([PIXEL, { ...PIXEL, serial: "C3" }]);
  const shell: FakeShell = {
    calls: inner.calls,
    run: (cmd, opts) =>
      cmd.includes("--offer")
        ? Effect.andThen(
            Effect.promise(() => gate),
            inner.run(cmd, opts),
          )
        : inner.run(cmd, opts),
  };
  expect((await install(shell, "C3"))._tag).toBe("Success");
  expect((await look(shell)).install).toEqual({ serial: "C3", state: "building" });
  expect((await install(shell, "A1")).failure?._tag).toBe("UpdateBusy");
  release();
  expect(await ended(shell)).toEqual({ serial: "C3", state: "done" });
  const script = ["bun", "apps/android/src/build.ts"];
  const apk = join(options.androidDir, ANDROID_APP_FILE);
  const ran = inner.calls
    .map((c) => c.cmd)
    .filter((cmd) => cmd.includes("--offer") || cmd.includes("--install"));
  expect(ran).toEqual([
    [...script, "--offer", options.androidDir],
    [...script, "--install", "--built", apk, "--serial", "C3"],
  ]);
});

test("an install that fails says why, and can be tried again", async () => {
  const failing = computer([PIXEL], "--install");
  await install(failing, "A1");
  const failed = await ended(failing);
  expect(failed?.state).toBe("failed");
  expect(failed?.reason).toContain("it broke");
  const working = computer([PIXEL]);
  expect((await install(working, "A1"))._tag).toBe("Success");
  expect((await ended(working))?.state).toBe("done");
});
