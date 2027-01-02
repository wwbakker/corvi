/** What is another program on Windows: terminals over ConPTY, agents that npm installed as batch files, and a server that no
 * signal can ask to end. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { besideIn, CORVI } from "@corvi/server/node/beside";
import { followServerUrl, serverEnv } from "@corvi/test-support/server";
import { pidAlive, testTempDir } from "@corvi/test-support/temp";
import { until, waitFor } from "@corvi/test-support/wait";
import { apiOf } from "../src/api.ts";
import { view, windowsOf } from "../src/terminals.ts";

/** As npm makes one: a batch file, which gives its words to a program. */
const AGENT = `await Bun.write(process.env.AGENT_LOG, JSON.stringify(process.argv.slice(2)));
console.log("the agent is ready");
await Bun.sleep(600_000);
`;

describe.skipIf(process.platform !== "win32")("on Windows", () => {
  let root = "";
  let url = "";
  let environment: Record<string, string | undefined> = {};
  let server: ReturnType<typeof serve>;
  const state = (): string => join(root, "state", "corvi");
  const api = apiOf(() => url);

  const serve = (): Bun.Subprocess<"ignore", "pipe", "inherit"> =>
    Bun.spawn([CORVI, "serve"], {
      cwd: root,
      env: environment,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
  const begin = async (): Promise<void> => {
    server = serve();
    url = await followServerUrl(server, { timeoutMs: 60_000 });
  };
  /** As the window asks it. */
  const end = async (): Promise<number> => {
    await writeFile(join(state(), `corvi-stop-${server.pid}`), "");
    return server.exited;
  };
  const hostPid = async (): Promise<number> =>
    (JSON.parse(await readFile(join(state(), "host.sock.owner.json"), "utf8")) as { pid: number }).pid;

  beforeAll(async () => {
    root = await testTempDir("windows");
    const bin = join(root, "bin");
    await mkdir(bin);
    await mkdir(join(root, "home"));
    await writeFile(
      join(root, "config.json"),
      JSON.stringify({
        workspaces: [{ id: "main", name: "Main", settings: { disabledHarnesses: ["pi", "opencode"] } }],
      }),
    );
    await writeFile(join(bin, "agent.ts"), AGENT);
    await writeFile(join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0agent.ts" %*\r\n`);
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 9\n");
    const path = Object.entries(process.env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
    environment = {
      ...Object.fromEntries(
        Object.entries(
          serverEnv(root, {
            HOME: join(root, "home"),
            CORVI_APP_KIND: "",
            AGENT_LOG: join(root, "agent.json"),
            ...(await besideIn(join(root, "beside"))),
          }),
        ).filter(([name]) => !["PATH", "SHELL"].includes(name.toUpperCase())),
      ),
      // As Windows writes it.
      Path: `${bin}${delimiter}${path}`,
    };
    await begin();
  }, 90_000);

  afterAll(async () => {
    if (root === "") return;
    await end();
    const host = await hostPid().catch(() => 0);
    if (host > 0) {
      process.kill(host);
      await until(() => Promise.resolve(pidAlive(host)), false);
    }
    // What ran in its terminals ends a moment after it.
    await waitFor("the folder to go", () =>
      rm(root, { recursive: true, force: true }).then(
        () => true,
        () => false,
      ),
    );
  }, 60_000);

  test("a terminal runs the shell of Windows, finds corvi, and outlives the server", async () => {
    expect((await api.post("/api/changes", { id: "SHELL" })).status).toBe(201);
    const windows = windowsOf(api, "changes/SHELL");
    const { id } = await windows.open();
    const viewer = await view(url, "changes/SHELL");
    await viewer.shows(">");
    viewer.type("where corvi.exe && echo found-%OS%\r");
    await viewer.shows("found-Windows_NT");
    viewer.close();
    const host = await hostPid();
    expect(await end()).toBe(0);
    await begin();
    expect(await hostPid()).toBe(host);
    expect((await windows.list()).map((window) => window.id)).toEqual([id]);
  });

  test("an agent that is a batch file gets its message as it was written", async () => {
    expect((await api.post("/api/changes", { id: "AGENT" })).status).toBe(201);
    const prompt = `/compact "two words" & echo %PATH% it's`;
    await mkdir(join(root, "workspaces", "main"), { recursive: true });
    await writeFile(
      join(root, "workspaces", "main", "go.prompt.md"),
      `---\nlabel: Go\ntarget: new\n---\n${prompt}\n`,
    );
    const answer = await api.post("/api/changes/AGENT/prompts", { key: "workspace:go" });
    expect(answer.body).toMatchObject({ submitted: true, started: true });
    const log = join(root, "agent.json");
    await waitFor("the agent", () => Promise.resolve(existsSync(log)));
    const args = JSON.parse(await readFile(log, "utf8")) as string[];
    expect(args.at(-1)).toContain(prompt);
  });
});
