import { afterEach, expect, jest, test } from "bun:test";

import { WorkerId } from "@corvi/contracts/runners";
import { attachRemoteFiles, detachRemoteFiles } from "@corvi/terminals/node/workers";
import type { RpcPeer } from "@corvi/workers/node/remote";
import { isOnWorker } from "../src/workers/server/askedPrograms.ts";

/** Looking for a program on a worker of another machine, over a connection the test holds. */

const mac = WorkerId.make("mac-asked");
const facts = { name: "mac", labels: {}, protocol: 1, root: "/w", cliDir: "/w/bin", api: "/w/api.sock" };

let detach = (): void => undefined;
const connect = (call: RpcPeer["call"], closed = false): void => {
  const peer: RpcPeer = { call, isClosed: () => closed, close: () => undefined };
  attachRemoteFiles(mac, facts, peer);
  detach = () => detachRemoteFiles(mac, peer);
};

afterEach(() => {
  detach();
  jest.useRealTimers();
});

test("a program is on the worker when its shell finds it", async () => {
  connect((_, params) =>
    Promise.resolve({ exitCode: (params?.["args"] as string[]).at(-1) === "pi" ? 0 : 127 }),
  );
  expect(await isOnWorker(mac, "pi")).toBe(true);
  expect(await isOnWorker(mac, "claude")).toBe(false);
});

test("a worker that never answers is given up on, with nothing left waiting", async () => {
  jest.useFakeTimers();
  connect(() => new Promise(() => undefined));
  const asked = isOnWorker(mac, "pi").catch((error: Error) => error.message);
  jest.advanceTimersByTime(10_000);
  expect(await asked).toContain("did not answer");
  expect(jest.getTimerCount()).toBe(0);
});

test("a worker whose connection for files is down is refused at once: no limit is left to fail later", async () => {
  jest.useFakeTimers();
  connect(() => Promise.reject(new Error("not asked")), true);
  const said = await isOnWorker(mac, "pi").catch((error: Error) => error.message);
  expect(said).toContain("not connected");
  expect(jest.getTimerCount()).toBe(0);
});
