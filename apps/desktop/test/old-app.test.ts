import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";

import { electronAbove, openAfter, processesIn } from "../src/old-app.ts";

const LISTED = `
    1     0 /sbin/launchd
  100     1 /Users/me/Applications/Corvi.app/Contents/MacOS/Corvi
  105   100 /bin/zsh -ilc cd '/Users/me/corvi' && exec env ELECTRON_RUN_AS_NODE=1 Corvi apps/server/src/server.ts
  110   105 /Users/me/Applications/Corvi.app/Contents/MacOS/Corvi apps/server/src/server.ts
  121   110 bun apps/desktop/src/install.ts install --in-place /Users/me/Applications/Corvi.app
  200     1 -zsh
  201   200 bun apps/desktop/src/install.ts install
  300     1 /Users/me/Applications/Corvi.app/Contents/MacOS/Corvi
  305   300 /Users/me/Applications/Corvi.app/Contents/Resources/programs/corvi serve
  310   305 bun apps/desktop/src/install.ts install --in-place /Users/me/Applications/Corvi.app
`;

test("the app of before that asked for an install is the Electron above its server", () => {
  const all = processesIn(LISTED);
  expect([121, 201, 310, 999].map((pid) => electronAbove(all, pid))).toEqual([
    100,
    undefined,
    undefined,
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

test("a terminal that the old app opened finds the installed Corvi", async () => {
  const home = await testTempDir("old-app");
  // The folder that the old server put on the PATH of its terminals.
  const corvi = join(import.meta.dir, "../../cli-and-mcp/bin/corvi");
  for (const installed of [
    ".local/share/corvi/app/corvi",
    "Applications/Corvi.app/Contents/Resources/programs/corvi",
  ]) {
    const own = await mkdir(join(home, installed, ".."), { recursive: true }).then(() =>
      join(home, installed),
    );
    await writeFile(own, '#!/bin/sh\necho "$0: $*"\n', { mode: 0o755 });
    const { stdout } = Bun.spawnSync([corvi, "hook", "claude", "two words"], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });
    expect(stdout.toString()).toBe(`${own}: hook claude two words\n`);
    await Bun.file(own).delete();
  }
});
