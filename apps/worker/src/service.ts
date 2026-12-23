/** Keeping `corvi-worker start` running: a service of the user's own service manager, which starts it at
 * login and again when it fails. Written, started and removed here, so nobody writes a unit by hand. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { servingStateDir } from "@corvi/workers/node/remote";

const PROGRAM = fileURLToPath(new URL("../bin/corvi-worker", import.meta.url));

/** One state directory is one service: a second one, of a test or a sandbox, never replaces the user's. */
const suffix = (stateDir: string): string =>
  stateDir === join(homedir(), ".local", "state", "corvi-worker")
    ? ""
    : `-${createHash("sha256").update(stateDir).digest("hex").slice(0, 8)}`;

/** What the program is started with: a service gets nothing of the shell's. */
type Environment = Readonly<Record<string, string>>;

type Unit = {
  readonly file: string;
  readonly text: string;
  /** Asked before anything is changed: whether this machine's service manager answers. */
  readonly check: readonly string[];
  readonly start: readonly (readonly string[])[];
  /** Ended and started, as it is written. */
  readonly restart: readonly string[];
  /** Off, for good; `running` also ends the program now. */
  readonly stop: (running: boolean) => readonly (readonly string[])[];
  /** Once the file is gone. */
  readonly forget: readonly (readonly string[])[];
};

const systemdQuoted = (text: string): string =>
  `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

const systemd = (stateDir: string, environment: Environment): Unit => {
  const name = `corvi-worker${suffix(stateDir)}.service`;
  const ctl = (...args: string[]): string[] => ["systemctl", "--user", ...args];
  return {
    file: join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", name),
    // `KillMode=process`: the sessions outlive the program, as they do a dropped connection.
    text: `[Unit]
Description=Corvi: run sessions for another machine

[Service]
${Object.entries(environment)
  .map(([name, value]) => `Environment=${systemdQuoted(`${name}=${value}`)}`)
  .join("\n")}
ExecStart=${[PROGRAM, "start", "--service", "--state", stateDir]
      .map((word) => systemdQuoted(word).replaceAll("$", "$$$$"))
      .join(" ")}
Restart=on-failure
RestartSec=5
KillMode=process

[Install]
WantedBy=default.target
`,
    check: ctl("show-environment"),
    start: [ctl("daemon-reload"), ctl("enable", name), ctl("restart", name)],
    restart: ctl("restart", name),
    stop: (running) => [ctl("disable", ...(running ? ["--now"] : []), name)],
    forget: [ctl("daemon-reload")],
  };
};

const xml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const launchd = (stateDir: string, environment: Environment): Unit => {
  const label = `dev.corvi.worker${suffix(stateDir)}`;
  const file = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const domain = `gui/${process.getuid?.() ?? 0}`;
  const log = join(stateDir, "service.log");
  return {
    file,
    // `AbandonProcessGroup` is systemd's `KillMode=process`.
    text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>EnvironmentVariables</key><dict>${Object.entries(environment)
    .map(([name, value]) => `<key>${name}</key><string>${xml(value)}</string>`)
    .join("")}</dict>
  <key>ProgramArguments</key>
  <array>
${[PROGRAM, "start", "--service", "--state", stateDir].map((word) => `    <string>${xml(word)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`,
    check: ["launchctl", "print", domain],
    start: [["launchctl", "bootstrap", domain, file]],
    restart: ["launchctl", "kickstart", "-k", `${domain}/${label}`],
    stop: (running) => (running ? [["launchctl", "bootout", `${domain}/${label}`]] : []),
    forget: [],
  };
};

const unitOf = (stateDir: string): Unit =>
  (process.platform === "darwin" ? launchd : systemd)(stateDir, {
    PATH: process.env.PATH ?? "",
    ...(process.env.XDG_STATE_HOME === undefined ? {} : { XDG_STATE_HOME: process.env.XDG_STATE_HOME }),
  });

const failureOf = ([program = "", ...args]: readonly string[]): string | undefined => {
  const ran = spawnSync(program, args, { encoding: "utf8" });
  if (ran.status === 0) return undefined;
  return ran.error?.message ?? (ran.stderr.trim() || `${program} ended with ${ran.status}`);
};

/** Why this machine cannot keep the program running, asked before it is paired. */
export const cannotKeepRunning = (stateDir: string = servingStateDir()): string | undefined => {
  const why = failureOf(unitOf(stateDir).check);
  return why === undefined ? undefined : `the service manager of ${hostname()} does not answer: ${why}`;
};

/** launchd takes a service away in its own time, and refuses to start it again until it has. */
const START_TRIES = process.platform === "darwin" ? 10 : 1;

/** Start the program now and at every login. Answers what went wrong. */
export const installService = async (stateDir: string): Promise<string | undefined> => {
  const unit = unitOf(stateDir);
  // One that runs already is on the pairing from before. It may not be there at all.
  for (const command of unit.stop(true)) failureOf(command);
  mkdirSync(dirname(unit.file), { recursive: true });
  writeFileSync(unit.file, unit.text);
  for (const command of unit.start) {
    let why = failureOf(command);
    for (let tries = 1; why !== undefined && tries < START_TRIES; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      why = failureOf(command);
    }
    if (why !== undefined) return `${command.join(" ")}: ${why}`;
  }
  return undefined;
};

/** Start the service again, as it was installed: its program changed. Answers what went wrong. */
export const restartService = (stateDir: string): string | undefined => failureOf(unitOf(stateDir).restart);

/** Not at a login any more, and unless this is the program itself, not now either. */
export const removeService = (stateDir: string, options: { readonly running: boolean }): void => {
  const unit = unitOf(stateDir);
  for (const command of unit.stop(options.running)) failureOf(command);
  rmSync(unit.file, { force: true });
  for (const command of unit.forget) failureOf(command);
};
