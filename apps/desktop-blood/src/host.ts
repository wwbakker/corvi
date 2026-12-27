import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureHost } from "@corvi/terminal-host/node/host-client";
import { hostBuildId } from "@corvi/terminal-host/node/host-identity";

/** The host ends by itself when nothing runs in it and nobody is connected, should this process be killed. */
const IDLE_MS = 5000;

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
      if (!client.isClosed()) await client.shutdown();
    }
  } finally {
    await rm(state, { recursive: true, force: true });
  }
};
