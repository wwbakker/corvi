import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ensureHost, type HostClient } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";

/** The host ends by itself when nothing runs in it and nobody is connected, should this process be killed. */
const IDLE_MS = 5000;

/** How long the host may take to end its programs and itself. */
const END_MS = 5000;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** End the host, and wait until it is gone: it still writes in its folder until then. */
const end = async (client: HostClient): Promise<void> => {
  try {
    // One that ended by itself has closed the connection, and there is nothing left to do.
    if (client.isClosed()) return;
    const { pid } = await client.info();
    await client.shutdown();
    const deadline = Date.now() + END_MS;
    while (isAlive(pid) && Date.now() < deadline) await sleep(20);
  } catch (failure) {
    if (!client.isClosed()) throw failure;
  } finally {
    client.close();
  }
};

/**
 * Run something with a terminal host of its own, which ends with it. Never the host of a Corvi that runs: that
 * one has the terminals of real changes.
 */
export const withHost = async <T>(use: (socket: string) => Promise<T>): Promise<T> => {
  const state = await mkdtemp(join(tmpdir(), "blood-mockup-"));
  try {
    const { client } = await ensureHost({
      socket: join(state, "host.sock"),
      checkout: fileURLToPath(new URL("../../..", import.meta.url)),
      buildId: hostBuildId(),
      idleMs: IDLE_MS,
    });
    try {
      return await use(join(state, "host.sock"));
    } finally {
      await end(client);
    }
  } finally {
    await rm(state, { recursive: true, force: true });
  }
};
