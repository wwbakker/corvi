import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { corviExec } from "../src/node/corvi.ts";

test("a corvi that hangs is ended by its signal, and the call answers a failure", async () => {
  const bin = await mkdtemp(join(tmpdir(), "opencode-corvi-test-"));
  const path = process.env.PATH;
  try {
    await writeFile(join(bin, "corvi"), "#!/bin/sh\nexec sleep 30\n");
    await chmod(join(bin, "corvi"), 0o755);
    process.env.PATH = `${bin}:${path ?? ""}`;
    const began = Date.now();
    const result = await corviExec(AbortSignal.timeout(100))(["status", "clear"]);
    expect(result.code).not.toBe(0);
    expect(Date.now() - began).toBeLessThan(5000);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  }
});
