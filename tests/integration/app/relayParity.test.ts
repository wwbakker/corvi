import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");

/**
 * Both agent extensions run outside Corvi's module graph and therefore carry their own copies of
 * `relay-core.ts`, `inbox-core.ts` and `node/log.ts`. Pinning the copies byte-for-byte identical guarantees a fix
 * in one integration can never silently miss the other.
 */
for (const file of ["src/relay-core.ts", "src/inbox-core.ts", "src/node/log.ts"] as const) {
  test(`pi and opencode keep ${file} byte-for-byte identical`, async () => {
    const [pi, opencode] = await Promise.all([
      readFile(join(root, "integrations", "pi", file), "utf8"),
      readFile(join(root, "integrations", "opencode", file), "utf8"),
    ]);
    expect(opencode).toBe(pi);
  });
}

/**
 * The Claude and antigravity integrations are loaded the same way, and carry their own copies of
 * the turn outbox (`node/turn-outbox.ts`), the log it writes to, the process lookups
 * (`node/processes.ts`; Claude's own lookup of children is in its `node/children.ts`) and the files a
 * reporter shares with its hooks (`node/reporter-files.ts`; what differs is in each `node/state.ts`).
 */
for (const file of [
  "src/node/turn-outbox.ts",
  "src/node/log.ts",
  "src/node/processes.ts",
  "src/node/reporter-files.ts",
] as const) {
  test(`claude and antigravity keep ${file} byte-for-byte identical`, async () => {
    const [claude, antigravity] = await Promise.all([
      readFile(join(root, "integrations", "claude", file), "utf8"),
      readFile(join(root, "integrations", "antigravity", file), "utf8"),
    ]);
    expect(antigravity).toBe(claude);
  });
}

/**
 * pi reads its pane's role with its own copy of `@corvi/contracts/pane-role`, the module the CLI
 * and the server use, so the role union and its variables cannot drift between them.
 */
test("pi keeps its pane-role.ts byte-for-byte identical to @corvi/contracts", async () => {
  const [contracts, pi] = await Promise.all([
    readFile(join(root, "packages", "contracts", "src", "paneRole.ts"), "utf8"),
    readFile(join(root, "integrations", "pi", "src", "pane-role.ts"), "utf8"),
  ]);
  expect(pi).toBe(contracts);
});

/**
 * pi starts `corvi mcp` with the variables `@corvi/contracts/mcp-environment` names, from its own
 * copy: the same filter the server applies for opencode, so a variable `corvi mcp` comes to need
 * reaches it under every harness.
 */
test("pi keeps its mcp-environment.ts byte-for-byte identical to @corvi/contracts", async () => {
  const [contracts, pi] = await Promise.all([
    readFile(join(root, "packages", "contracts", "src", "mcpEnvironment.ts"), "utf8"),
    readFile(join(root, "integrations", "pi", "src", "mcp-environment.ts"), "utf8"),
  ]);
  expect(pi).toBe(contracts);
});
