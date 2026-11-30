/**
 * Server child-process lifecycle owned by the Electron window: port selection, readiness probes,
 * login-shell launch (`ELECTRON_RUN_AS_NODE=1`), pid-file tracking, and graceful termination.
 */
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ID, env, stateDir } from "@corvi/configuration/node";

const isMac = process.platform === "darwin";
const isLinux = process.platform === "linux";

export const logPath = (): string =>
  isMac ? join(homedir(), "Library", "Logs", `${ID}.log`) : join(stateDir(), "log");

export const pidFile = (port: number): string => join(stateDir(), `${ID}-app-${port}.pid`);

const logLine = (fd: number, message: string): void => {
  try {
    writeSync(fd, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // a log that cannot be written is never a reason to fail the launch
  }
};

const shq = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

export const pickFreePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => (port > 0 ? resolvePort(port) : reject(new Error("no free port"))));
    });
  });

export const answers = async (url: string): Promise<boolean> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const response = await fetch(url, { method: "HEAD", signal: controller.signal });
    return response.status > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

const isOurPid = (pid: number): boolean => {
  if (isLinux) {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("apps/server/src/server.ts");
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sleep = (ms: number): Promise<void> => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const signalGroup = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
};

export interface OwnedServer {
  readonly isRunning: () => boolean;
  readonly start: (port: number, checkout: string, packaged: boolean) => void;
  readonly stop: (port: number) => Promise<void>;
  readonly waitUntilReady: (url: string) => Promise<boolean>;
}

export const createOwnedServer = (): OwnedServer => {
  let serverPid: number | null = null;

  return {
    isRunning: () => serverPid !== null,
    start: (port, checkout, packaged) => {
      mkdirSync(stateDir(), { recursive: true });
      const log = openSync(logPath(), "a");
      const loginShell = process.env.SHELL || (isMac ? "/bin/zsh" : "/bin/bash");
      const bundle = isMac && packaged ? resolve(process.execPath, "../../..") : undefined;
      const run =
        `exec env ${env("PORT")}='${port}' NODE_ENV=production ELECTRON_RUN_AS_NODE=1 ` +
        `${env("APP_KIND")}='app' ` +
        (bundle === undefined ? "" : `${env("APP_BUNDLE")}=${shq(bundle)} `) +
        `${shq(process.execPath)} apps/server/src/server.ts`;
      const child = spawn(loginShell, ["-ilc", run], {
        cwd: checkout,
        stdio: ["ignore", log, log],
        detached: true,
      });
      serverPid = child.pid ?? null;
      if (isLinux && serverPid !== null) writeFileSync(pidFile(port), String(serverPid));
      logLine(log, `starting the server on port ${port} (pid ${serverPid ?? "unknown"})`);
      child.on("close", (code, signal) =>
        logLine(log, `the server process closed (code ${code ?? "none"}, signal ${signal ?? "none"})`),
      );
    },
    stop: async (port) => {
      const pid = serverPid;
      if (pid === null) return;
      serverPid = null;
      if (isLinux) {
        try {
          unlinkSync(pidFile(port));
        } catch {
          // no pid-file, nothing to remove
        }
      }
      if (!isOurPid(pid)) return;
      signalGroup(pid, "SIGTERM");
      for (let i = 0; i < 20 && alive(pid); i++) await sleep(250);
      if (alive(pid)) signalGroup(pid, "SIGKILL");
    },
    waitUntilReady: async (url) => {
      for (let i = 0; i < 100; i++) {
        if (await answers(url)) return true;
        await sleep(100);
      }
      return false;
    },
  };
};
