import { expect, test } from "bun:test";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { corviExtensionDir } from "@corvi/agents/node";

/** The extension a generated pi agent directory links to is pi's, in this checkout: the agents
 * package names `integrations/pi/src` by path, so a move on either side is caught here. */
test("the agents' default Corvi extension is pi's extension on disk", async () => {
  expect((await lstat(join(corviExtensionDir(), "index.ts"))).isFile()).toBe(true);
});
