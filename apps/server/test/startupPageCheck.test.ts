import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { serverEnv, stopRunHost, testRun, testTempDir } from "./helpers.ts";

/** Ports the Fetch standard blocks: Node's fetch refuses them with "bad port", and so does a
 * browser, so a server on one can serve nobody. Several, because another program on this machine
 * may hold one. */
const BLOCKED_PORTS = ["10080", "6697", "6000", "5061", "4045"];

const startOn = async (tmp: string, port: string): Promise<{ code: number; stderr: string }> => {
  const server = Bun.spawn(["node", "apps/server/src/server.ts", `--corvi-test-run=${testRun()}`], {
    env: serverEnv(tmp, { CORVI_PORT: port }),
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([server.exited, new Response(server.stderr).text()]);
  return { code, stderr };
};

/** The startup check asks the server for its own page. When that request cannot be made at all,
 * the server once reported "the page was not built … served 0 bytes" — the build's message, for a
 * failure that had nothing to do with the build. */
test("a server on a port fetch refuses says so, not that the page was not built", async () => {
  const tmp = await testTempDir("blocked-port");
  try {
    // A port something else holds never gets the server as far as the check: the next one does.
    let port = BLOCKED_PORTS[0]!;
    let started = await startOn(tmp, port);
    for (const next of BLOCKED_PORTS.slice(1)) {
      if (!started.stderr.includes("EADDRINUSE")) break;
      port = next;
      started = await startOn(tmp, port);
    }
    const { code, stderr } = started;
    expect({ code, stderr }).toEqual({ code: 1, stderr: expect.stringContaining("bad port") });
    expect(stderr).toContain(`port ${port} is one fetch and browsers refuse to open`);
    expect(stderr).not.toContain("the page was not built");
  } finally {
    await stopRunHost(tmp);
    await rm(tmp, { recursive: true, force: true });
  }
}, 60_000);
