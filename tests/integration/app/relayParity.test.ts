import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");

/**
 * Both agent extensions run outside Corvi's module graph and therefore carry their own copies of
 * `relay-core.ts` and `node/log.ts`. Pinning the copies byte-for-byte identical guarantees a fix
 * in one integration can never silently miss the other.
 */
for (const file of ["src/relay-core.ts", "src/node/log.ts"] as const) {
  test(`pi and opencode keep ${file} byte-for-byte identical`, async () => {
    const [pi, opencode] = await Promise.all([
      readFile(join(root, "integrations", "pi", file), "utf8"),
      readFile(join(root, "integrations", "opencode", file), "utf8"),
    ]);
    expect(opencode).toBe(pi);
  });
}
