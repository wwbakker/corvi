import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { pidAlive, testRun, testTempDir } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import { runOf, testRoots } from "../../../scripts/clean-test.ts";

const REPO = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO, "scripts", "sandbox-server.ts");

const stopSandbox = async (
  root: string,
  env: Readonly<Record<string, string>> = {},
): Promise<{ code: number; output: string }> => {
  const stop = Bun.spawn(["bun", SCRIPT, "--stop", root], {
    cwd: REPO,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    stop.exited,
    new Response(stop.stdout).text(),
    new Response(stop.stderr).text(),
  ]);
  return { code, output: out + err };
};

/** Start a sandbox and resolve once it is up, with what it printed, and the root and URL in it. */
const startSandbox = async (
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  command: readonly string[] = ["bun", SCRIPT],
): Promise<{
  sandbox: Bun.Subprocess<"ignore", "pipe", "pipe">;
  root: string;
  url: string;
  output: string;
}> => {
  const sandbox = Bun.spawn([...command, ...args], {
    cwd: REPO,
    env: { ...withoutPaneVariables(process.env), ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const decoder = new TextDecoder();
  for await (const chunk of sandbox.stdout) {
    output += decoder.decode(chunk, { stream: true });
    // The stop line is the last the sandbox prints once it is up, and it names the root.
    const root = /--stop (\S+)/.exec(output)?.[1];
    const url = /sandbox:server: (http:\S+)/.exec(output)?.[1];
    if (root !== undefined && url !== undefined) return { sandbox, root, url, output };
  }
  throw new Error(`the sandbox never came up:\n${output}\n${await new Response(sandbox.stderr).text()}`);
};

/** An agent starts a sandbox in the background and must be able to stop it without finding its
 * process by name or port: `--stop <root>` signals the pid the sandbox recorded, and the sandbox's
 * own cleanup then takes its server, its terminal host and its root. The shell that stops it need
 * not have the time zone or locale of the one that started it. */
test("a sandbox started in the background is stopped by --stop <root>, and cleans up", async () => {
  // Through `bun run`, as an agent starts it: the exit code it reports is the wrapper's.
  const { sandbox, root } = await startSandbox(["--empty"], { TZ: "Asia/Tokyo", LC_ALL: "en_US.UTF-8" }, [
    "bun",
    "run",
    "sandbox:server",
  ]);
  try {
    const stopped = await stopSandbox(root, { TZ: "America/New_York", LC_ALL: "de_DE.UTF-8" });
    expect(stopped).toEqual({ code: 0, output: expect.stringContaining("stopped the sandbox") });
    // `--stop` returns once the sandbox has exited, its cleanup done: and a sandbox asked to stop has not
    // failed.
    expect(await sandbox.exited).toBe(0);
    expect(existsSync(root)).toBe(false);

    // Nothing is recorded there any more, and nothing is signalled.
    const again = await stopSandbox(root);
    expect(again).toEqual({ code: 1, output: expect.stringContaining("no sandbox is recorded") });
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test("a sandbox does not power this computer off", async () => {
  const { sandbox, root } = await startSandbox(["--empty"]);
  try {
    const [program, words] =
      process.platform === "darwin"
        ? ["osascript", ["-e", 'tell application "System Events" to shut down']]
        : ["systemctl", ["poweroff"]];
    const environment = await Bun.file(join(root, "no-power", program as string)).text();
    // Never the real one, also when the stand-in is wrong: it is read here, and run with nothing to pass on to.
    expect(environment).toContain("does not power this computer off");
    const harmless = environment.replace(/^exec .*$/m, "exit 0");
    const ran = Bun.spawnSync(["sh", "-c", harmless, program as string, ...(words as string[])]);
    expect(ran.exitCode).toBe(1);
    expect(Bun.spawnSync(["sh", "-c", harmless, program as string, "--version"]).exitCode).toBe(0);
  } finally {
    await stopSandbox(root);
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test("what a sandbox sets up is its own, and not that of the Corvi you use", async () => {
  const mine = await testTempDir("own-data-");
  const { sandbox, root, url } = await startSandbox(["--empty"], { XDG_DATA_HOME: mine });
  try {
    const isReady = async (): Promise<unknown> =>
      ((await (await fetch(`${url}/api/voice`)).json()) as { ready: unknown }).ready;
    for (const [data, ready] of [
      [mine, false],
      [join(root, "data"), true],
    ] as const) {
      for (const file of ["whisper-stream", "model.bin"])
        await Bun.write(join(data, "corvi/voice", file), "");
      expect(await isReady()).toBe(ready);
    }
  } finally {
    await stopSandbox(root);
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test.each([
  ["Ctrl+C", "SIGINT", 130],
  ["closing its terminal", "SIGHUP", 129],
] as const)(
  "%s ends a sandbox as an interruption, and cleans up",
  async (_, signal, code) => {
    // The second one is in a group of its own, and hears of neither by itself.
    const { sandbox, root } = await startSandbox(["--far"]);
    const [recordedPid] = (await Bun.file(join(root, "sandbox.pid")).text()).split("\n");
    expect(Number(recordedPid)).toBe(sandbox.pid);
    sandbox.kill(signal);
    expect(await sandbox.exited).toBe(code);
    expect(existsSync(root)).toBe(false);
    expect(processesOf(root)).toEqual([]);
  },
  120_000,
);

test("SIGUSR2 starts the server again where it was, with its change and its terminals", async () => {
  const { sandbox, root, url } = await startSandbox(["--agents", "input"]);
  const windows = async (): Promise<unknown> =>
    (await fetch(`${url}/api/changes/sandbox/terminal/windows`)).json();
  const record = join(root, "state", "corvi", `corvi-app-${new URL(url).port}.json`);
  const before = { windows: await windows(), pid: (await Bun.file(record).json()).pid as number };
  // Also when it is asked again before the next one is up.
  for (const pause of [0, 5, 20, 60]) {
    sandbox.kill("SIGUSR2");
    await Bun.sleep(pause);
  }
  await waitFor("another server", async () => {
    const now = await Bun.file(record)
      .json()
      .catch(() => undefined);
    const answers = await fetch(`${url}/api/changes`).then(
      ({ ok }) => ok,
      () => false,
    );
    return now !== undefined && now.pid !== before.pid && pidAlive(now.pid) && answers;
  });
  expect(pidAlive(before.pid)).toBe(false);
  expect(await windows()).toMatchObject(
    (before.windows as readonly { readonly id: string }[]).map(({ id }) => ({ id })),
  );
  sandbox.kill("SIGTERM");
  expect(await sandbox.exited).toBe(0);
  expect(existsSync(root)).toBe(false);
}, 120_000);

test("--remote --json answers an address and a code a device can pair with, and keeps the other settings", async () => {
  const root = await testTempDir("sandbox-remote");
  await Bun.write(join(root, "config.json"), JSON.stringify({ notificationSound: false }));
  const sandbox = Bun.spawn(["bun", SCRIPT, "--root", root, "--empty", "--remote", "--json"], {
    cwd: REPO,
    env: withoutPaneVariables(process.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    // One line, once it is up.
    const { value } = await sandbox.stdout.getReader().read();
    const { url, remote, code } = JSON.parse(new TextDecoder().decode(value)) as Record<
      "url" | "remote" | "code",
      string
    >;
    expect((await fetch(`${remote}/api/changes`)).status).toBe(401);
    const redeemed = await fetch(`${remote}/api/devices/pairing-codes/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, name: "phone" }),
    });
    const { token } = (await redeemed.json()) as { token: string };
    const read = await fetch(`${remote}/api/changes`, { headers: { authorization: `Bearer ${token}` } });
    expect(read.status).toBe(200);
    const settings = (await (await fetch(`${url}/api/settings`)).json()) as {
      file: { notificationSound?: boolean };
    };
    expect(settings.file.notificationSound).toBe(false);
  } finally {
    await stopSandbox(root);
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

/** Everything that runs with `root` in its command line, and on Linux also in its environment, where a server has it. */
const processesOf = (root: string): readonly string[] =>
  Bun.spawnSync(["ps", "axeww", "-o", "pid=,command="])
    .stdout.toString()
    .split("\n")
    .filter((line) => line.includes(root));

/** What the first sandbox says of the workspace on the second. */
const farStatus = async (url: string): Promise<string | undefined> => {
  const answer = (await (await fetch(`${url}/api/remotes/availability`)).json()) as {
    availability: readonly { source: string; status: { _tag: string } }[];
  };
  return answer.availability.find(({ source }) => source === "far")?.status._tag;
};

const turned = (root: string, way: "away" | "back"): { code: number; output: string } => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["bun", SCRIPT, `--${way}`, root], { cwd: REPO });
  return { code: exitCode ?? -1, output: stdout.toString() + stderr.toString() };
};

test("--far starts a second sandbox that is a workspace of the first, goes away, comes back, and ends with it", async () => {
  const { sandbox, root, url } = await startSandbox(["--far", "--agents", "input"]);
  try {
    const titles = async (path: string): Promise<readonly string[]> =>
      ((await (await fetch(`${url}${path}`)).json()) as readonly { title: string }[]).map(
        ({ title }) => title,
      );
    expect(await titles("/api/changes")).toEqual(["A change to look at"]);
    expect(await titles("/remote/far/api/changes")).toEqual(["A change on the far server"]);
    expect(await farStatus(url)).toBe("available");
    if (process.platform === "linux") {
      // An older one has nothing itself that keeps it from powering this computer off.
      const pid = (await Bun.file(join(root, "far", "sandbox.pid")).text()).split("\n")[0];
      const environment = (await Bun.file(`/proc/${pid}/environ`).text()).split("\0");
      expect(environment.find((one) => one.startsWith("PATH="))).toStartWith(`PATH=${root}/no-power:`);
    }

    expect(turned(root, "away")).toEqual({ code: 0, output: expect.stringContaining("is away") });
    await waitFor("the far server to be missed", async () => (await farStatus(url)) === "unavailable");
    expect((await fetch(`${url}/remote/far/api/changes`)).status).toBe(502);
    // Many at once do not take each other's answer: each did it, or is told that another is at it.
    const ways = Array.from({ length: 8 }, (_, at) => (at % 2 === 0 ? "away" : "back"));
    const said = await Promise.all(
      ways.map(async (way) => {
        const asked = Bun.spawn(["bun", SCRIPT, `--${way}`, root], {
          cwd: REPO,
          stdout: "pipe",
          stderr: "pipe",
        });
        return (await new Response(asked.stdout).text()) + (await new Response(asked.stderr).text());
      }),
    );
    expect(
      said.filter(
        (one, at) =>
          !one.includes(`the second server is ${ways[at]}`) && !one.includes("being turned off or on"),
      ),
    ).toEqual([]);
    // Asked twice, it is so already.
    turned(root, "away");
    expect(turned(root, "away").code).toBe(0);
    expect(turned(root, "back")).toEqual({ code: 0, output: expect.stringContaining("is back") });
    await waitFor("the far server to be found again", async () => (await farStatus(url)) === "available");
    expect(await titles("/remote/far/api/changes")).toEqual(["A change on the far server"]);
    if (process.platform === "linux") {
      // `test:clean` finds both servers and their terminal hosts, if a test were to leave them.
      const roots = await testRoots();
      const ours = processesOf(root)
        .map((one) => one.trim().replace(/^\d+ /, ""))
        .filter((one) => /\/corvi .*serve |\/corvi-terminal-host --socket /.test(one));
      expect(ours.map((one) => runOf(one, roots))).toEqual(Array.from({ length: 4 }, () => testRun()));
    }

    // Its script is killed, and the server that this leaves is not in the way of the next one.
    const [script] = (await Bun.file(join(root, "far", "sandbox.pid")).text()).split("\n");
    process.kill(Number(script), "SIGKILL");
    await waitFor("the script to be gone", async () => !pidAlive(Number(script)));
    expect(turned(root, "back").code).toBe(0);
    await waitFor("the far server to be found again", async () => (await farStatus(url)) === "available");

    expect((await stopSandbox(root)).code).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(processesOf(root)).toEqual([]);
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 180_000);

test("a sandbox that is stopped while its second one is built leaves nothing of either", async () => {
  const sandbox = Bun.spawn(["bun", SCRIPT, "--far", "HEAD"], {
    cwd: REPO,
    env: withoutPaneVariables(process.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    const { value } = await sandbox.stdout.getReader().read();
    const root = /for a sandbox on (\S+)/.exec(new TextDecoder().decode(value))![1]!;
    await waitFor("the setup of the second one", async () =>
      existsSync(join(root, "far-checkout", "node_modules")),
    );
    expect(turned(root, "away")).toEqual({ code: 1, output: expect.stringContaining("still starting") });
    expect((await stopSandbox(root)).code).toBe(0);
    expect(await sandbox.exited).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(processesOf(root)).toEqual([]);
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 180_000);

test("--away and --back say so when there is no second sandbox", async () => {
  const { sandbox, root } = await startSandbox(["--empty"]);
  try {
    expect(turned(root, "away")).toEqual({
      code: 1,
      output: expect.stringContaining("has no second server"),
    });
    expect((await stopSandbox(root)).code).toBe(0);
    expect(turned(root, "back")).toEqual({
      code: 1,
      output: expect.stringContaining("no sandbox is recorded"),
    });
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test("--seed copies a folder's files into the default workspace before the server reads it", async () => {
  const from = await testTempDir("sandbox-seed");
  await Bun.write(join(from, "principles", "simple.principle.md"), "---\nsummary: S\ncontext: C\n---\n");
  const { sandbox, root } = await startSandbox(["--empty", "--seed", from]);
  try {
    expect(existsSync(join(root, "workspaces", "default", "principles", "simple.principle.md"))).toBe(true);
  } finally {
    await stopSandbox(root);
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
    await rm(from, { recursive: true, force: true });
  }
}, 120_000);

test("--seed fills a kept root whose default workspace is there but empty", async () => {
  const root = await testTempDir("sandbox-seed-empty");
  const from = await testTempDir("sandbox-seed-into-empty");
  await mkdir(join(root, "workspaces", "default"), { recursive: true });
  await Bun.write(join(from, "simple.principle.md"), "---\nsummary: S\ncontext: C\n---\n");
  const { sandbox } = await startSandbox(["--root", root, "--empty", "--seed", from]);
  try {
    expect(existsSync(join(root, "workspaces", "default", "simple.principle.md"))).toBe(true);
  } finally {
    await stopSandbox(root);
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
    await rm(root, { recursive: true, force: true });
    await rm(from, { recursive: true, force: true });
  }
}, 120_000);

test("--seed is refused for a kept root whose default workspace already has files", async () => {
  const root = await testTempDir("sandbox-seed-kept");
  const from = await testTempDir("sandbox-seed-from");
  await Bun.write(join(root, "workspaces", "default", "mine.principle.md"), "edited\n");
  await Bun.write(join(from, "mine.principle.md"), "seed\n");
  try {
    const refused = Bun.spawn(["bun", SCRIPT, "--root", root, "--seed", from], {
      cwd: REPO,
      stdout: "ignore",
      stderr: "pipe",
    });
    const [code, error] = await Promise.all([refused.exited, new Response(refused.stderr).text()]);
    expect(code).toBe(2);
    expect(error).toContain("--seed would overwrite");
    expect(await Bun.file(join(root, "workspaces", "default", "mine.principle.md")).text()).toBe("edited\n");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(from, { recursive: true, force: true });
  }
});

/** A live agent trial logs its agents in to a root once and starts that root again later. */
test("a kept --root starts again with its change and what was written to it", async () => {
  const root = await testTempDir("sandbox-kept");
  const title = "Renamed in the first run";
  const remotePort = async (url: string): Promise<number | undefined> => {
    const settings = (await (await fetch(`${url}/api/settings`)).json()) as {
      file: { remoteAccess?: { port?: number } };
    };
    return settings.file.remoteAccess?.port;
  };
  try {
    const first = await startSandbox(["--root", root, "--remote"]);
    const port = await remotePort(first.url);
    try {
      const renamed = await fetch(`${first.url}/api/changes/sandbox`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      expect(renamed.status).toBe(200);
      // Where claude keeps its login in a sandbox.
      await Bun.write(join(root, "claude", "kept"), "kept");
      expect((await stopSandbox(root)).code).toBe(0);
    } finally {
      if (pidAlive(first.sandbox.pid)) first.sandbox.kill("SIGINT");
      await first.sandbox.exited;
    }

    // `--empty` seeds nothing, and does not hide or deny the change the root has.
    const second = await startSandbox(["--root", root, "--empty"]);
    try {
      expect(second.output).toContain("change: sandbox (kept from an earlier run)");
      expect((await stopSandbox(root)).code).toBe(0);
    } finally {
      if (pidAlive(second.sandbox.pid)) second.sandbox.kill("SIGINT");
      await second.sandbox.exited;
    }

    const third = await startSandbox(["--root", root, "--remote"]);
    try {
      // A device that was paired finds it where it was. It is no port that the system gives to who asks for any, which
      // another program could have by now.
      expect(port).toBeWithin(20_000, 32_768);
      expect(await remotePort(third.url)).toBe(port);
      const change: unknown = await (await fetch(`${third.url}/api/changes/sandbox`)).json();
      expect(change).toMatchObject({ id: "sandbox", title });
      expect(await Bun.file(join(root, "claude", "kept")).text()).toBe("kept");
    } finally {
      if (pidAlive(third.sandbox.pid)) third.sandbox.kill("SIGINT");
      await third.sandbox.exited;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);

test("a kept --root whose seeding stopped after the repository's commit is seeded on the next start", async () => {
  const root = await testTempDir("sandbox-half-seeded");
  try {
    const repo = join(root, "repositories", "example");
    // What the seed commits, so that its own commit finds nothing to add.
    await Bun.write(join(repo, "README.md"), "example\n\nA repository for the sandbox's change.\n");
    for (const args of [
      ["init", "-q", "-b", "main"],
      ["add", "."],
      ["-c", "user.name=test", "-c", "user.email=test@corvi.test", "commit", "-q", "-m", "init"],
    ])
      expect(Bun.spawnSync(["git", ...args], { cwd: repo }).exitCode).toBe(0);

    const { sandbox, url } = await startSandbox(["--root", root]);
    try {
      expect((await fetch(`${url}/api/changes/sandbox`)).status).toBe(200);
    } finally {
      if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
      await sandbox.exited;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

test("--agents opens a window per state on the seeded change, in the order named, as its agent would report it", async () => {
  const { sandbox, url } = await startSandbox(["--agents", "working,done,input"]);
  try {
    const windows = (await (await fetch(`${url}/api/terminals`)).json()) as Record<string, unknown[]>;
    expect(windows["sandbox"]).toEqual([
      expect.objectContaining({
        icon: "agent",
        state: "ok",
        attention: false,
        label: "Add the login form",
        note: "Running the tests",
      }),
      expect.objectContaining({
        icon: "agent",
        state: "idle",
        attention: true,
        attentionReason: "done",
        label: "Fix the date parser",
        note: "The parser is fixed",
      }),
      expect.objectContaining({
        icon: "agent",
        state: "idle",
        attention: true,
        attentionReason: "input",
        label: "Update the dependencies",
        note: "May I run the installer?",
      }),
    ]);
  } finally {
    if (pidAlive(sandbox.pid)) sandbox.kill("SIGINT");
    await sandbox.exited;
  }
}, 120_000);

test.each([
  [["--agents"], "--agents needs a value"],
  [["--agents", "working,asleep"], 'not "asleep"'],
  [["--agents", ""], 'not ""'],
  [["--agents", "working", "--empty"], "--agents needs the seeded change"],
  [["--json", "--stop", "somewhere"], "unknown argument --stop"],
  [["--stop", "somewhere", "--json"], "--stop takes the root and nothing else"],
  [["--seed"], "--seed needs a value"],
  [["--far", "no-such-commit"], "not no-such-commit"],
  [["--far", "--root", "somewhere"], "--far needs a fresh root"],
  [["--away"], "--away needs the sandbox's root"],
  [["--back", "somewhere", "--json"], "--back takes the root and nothing else"],
  [["--seed", "no/such/folder"], "--seed takes a folder that is there"],
])("%j is refused before anything starts", async (args, reason) => {
  const refused = Bun.spawn(["bun", SCRIPT, ...args], { cwd: REPO, stdout: "ignore", stderr: "pipe" });
  const [code, error] = await Promise.all([refused.exited, new Response(refused.stderr).text()]);
  expect(code).toBe(2);
  expect(error).toContain(reason);
});

/** The start time as the script records it. */
const startedAt = (pid: number): string =>
  Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  })
    .stdout.toString()
    .trim();

test("--stop leaves a pid alone that is not a sandbox", async () => {
  const root = await testTempDir("sandbox-stop");
  // This test's own process: alive, started when the record says, and not scripts/sandbox-server.ts.
  await Bun.write(join(root, "sandbox.pid"), `${process.pid}\n${startedAt(process.pid)}\n`);
  try {
    const refused = await stopSandbox(root);
    expect(refused).toEqual({ code: 1, output: expect.stringContaining("is not a sandbox any more") });
    expect(refused.output).toContain("nothing was stopped");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** A sandbox that was killed leaves its record behind, and the system hands its pid out again —
 * possibly to another checkout's sandbox, whose command line names the same script. The record's
 * start time is what tells the two apart. */
test("--stop leaves a pid alone that another process took over, even one that names the script", async () => {
  const root = await testTempDir("sandbox-stale");
  const other = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)", "scripts/sandbox-server.ts"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    await Bun.write(join(root, "sandbox.pid"), `${other.pid}\nMon Jan  1 00:00:00 2001\n`);
    const refused = await stopSandbox(root);
    expect(refused).toEqual({ code: 1, output: expect.stringContaining("nothing was stopped") });
    expect(pidAlive(other.pid)).toBe(true);

    // A record without a start time proves nothing either.
    await Bun.write(join(root, "sandbox.pid"), `${other.pid}\n`);
    const unproven = await stopSandbox(root);
    expect(unproven).toEqual({ code: 1, output: expect.stringContaining("does not record a sandbox") });
    expect(pidAlive(other.pid)).toBe(true);
  } finally {
    other.kill();
    await other.exited;
    await rm(root, { recursive: true, force: true });
  }
});
