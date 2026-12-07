import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { pidAlive, testTempDir } from "@corvi/test-support/temp";

const REPO = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO, "scripts", "sandbox-server.ts");

const stopSandbox = async (root: string): Promise<{ code: number; output: string }> => {
  const stop = Bun.spawn(["bun", SCRIPT, "--stop", root], { cwd: REPO, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    stop.exited,
    new Response(stop.stdout).text(),
    new Response(stop.stderr).text(),
  ]);
  return { code, output: out + err };
};

/** An agent starts a sandbox in the background and must be able to stop it without finding its
 * process by name or port: `--stop <root>` signals the pid the sandbox recorded, and the sandbox's
 * own cleanup then takes its server, its terminal host and its root. */
test("a sandbox started in the background is stopped by --stop <root>, and cleans up", async () => {
  const sandbox = Bun.spawn(["bun", SCRIPT, "--empty"], {
    cwd: REPO,
    env: withoutPaneVariables(process.env),
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  let root: string | undefined;
  try {
    const decoder = new TextDecoder();
    for await (const chunk of sandbox.stdout) {
      output += decoder.decode(chunk, { stream: true });
      // The stop line is the last the sandbox prints once it is up, and it names the root.
      root = /--stop (\S+)/.exec(output)?.[1];
      if (root !== undefined) break;
    }
    if (root === undefined) {
      throw new Error(`the sandbox never came up:\n${output}\n${await new Response(sandbox.stderr).text()}`);
    }
    expect(Number(await Bun.file(join(root, "sandbox.pid")).text())).toBe(sandbox.pid);

    const stopped = await stopSandbox(root);
    expect(stopped).toEqual({ code: 0, output: expect.stringContaining("stopped the sandbox") });
    // `--stop` returns once the sandbox has exited, its cleanup done: by its own SIGINT path.
    expect(await sandbox.exited).toBe(130);
    expect(existsSync(root)).toBe(false);

    // Nothing is recorded there any more, and nothing is signalled.
    const again = await stopSandbox(root);
    expect(again).toEqual({ code: 1, output: expect.stringContaining("no sandbox is recorded") });
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test("--stop leaves a pid alone that is not a sandbox", async () => {
  const root = await testTempDir("sandbox-stop");
  // This test's own process: alive, and not scripts/sandbox-server.ts.
  await Bun.write(join(root, "sandbox.pid"), `${process.pid}\n`);
  try {
    const refused = await stopSandbox(root);
    expect(refused).toEqual({ code: 1, output: expect.stringContaining("is not a sandbox any more") });
    expect(refused.output).toContain("nothing was stopped");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
