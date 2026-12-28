import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";

import { electronAbove, openAfter, processesIn } from "../src/old-app.ts";

const LISTED = `
    1     0 /sbin/init
  100     1 /home/me/corvi/node_modules/electron/dist/electron /home/me/.local/share/corvi/app
  110   100 /home/me/corvi/node_modules/electron/dist/electron apps/server/src/server.ts
  120   110 bun run app:install
  121   120 bun apps/desktop/src/install.ts install
  200     1 -zsh
  201   200 bun apps/desktop/src/install.ts install
  300     1 /Applications/Corvi.app/Contents/MacOS/Corvi
  310   300 bun apps/desktop/src/install.ts install --in-place /Applications/Corvi.app
`;

test("the app that asked for an install is the Electron above it", () => {
  const all = processesIn(LISTED);
  expect([121, 201, 310, 999].map((pid) => electronAbove(all, pid))).toEqual([
    100,
    undefined,
    300,
    undefined,
  ]);
});

test("the new window opens once the old app ended, without what that told its server", async () => {
  const folder = await testTempDir("old-app");
  const old = Bun.spawn(["sleep", "60"]);
  const said = join(folder, "said");
  await writeFile(join(folder, "open"), `#!/bin/sh\necho "$1 [$CORVI_APP_KIND]" >'${said}'\n`, {
    mode: 0o755,
  });
  process.env.CORVI_APP_KIND = "app";
  openAfter(old.pid, [join(folder, "open"), "start"]);
  delete process.env.CORVI_APP_KIND;
  await Bun.sleep(600); // Room for it to open too early.
  expect(await Bun.file(said).exists()).toBe(false);
  old.kill();
  await waitFor("the new window", async () => (await readFile(said, "utf8").catch(() => "")) !== "");
  expect(await readFile(said, "utf8")).toBe("start []\n");
});
