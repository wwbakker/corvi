import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { serverEnv, stopRunHost, testRun, testTempDir } from "./helpers.ts";

/** A port the Fetch standard blocks: Node's fetch refuses it with "bad port", and so does a
 * browser, so a server on it can serve nobody. */
const BLOCKED_PORT = "10080";

/** The startup check asks the server for its own page. When that request cannot be made at all,
 * the server once reported "the page was not built … served 0 bytes" — the build's message, for a
 * failure that had nothing to do with the build. */
test("a server on a port fetch refuses says so, not that the page was not built", async () => {
  const tmp = await testTempDir("blocked-port");
  try {
    const server = Bun.spawn(["node", "apps/server/src/server.ts", `--corvi-test-run=${testRun()}`], {
      env: serverEnv(tmp, { CORVI_PORT: BLOCKED_PORT }),
      stdout: "ignore",
      stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([server.exited, new Response(server.stderr).text()]);
    // Something else on this machine holds the port: the server never got as far as the check.
    if (stderr.includes("EADDRINUSE")) return;
    expect({ code, stderr }).toEqual({ code: 1, stderr: expect.stringContaining("bad port") });
    expect(stderr).toContain(`port ${BLOCKED_PORT} is one fetch and browsers refuse to open`);
    expect(stderr).not.toContain("the page was not built");
  } finally {
    await stopRunHost(tmp);
    await rm(tmp, { recursive: true, force: true });
  }
}, 60_000);
