/** Terminal windows, their viewers, and stand-ins for the agents that run in them. */
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { waitFor } from "@corvi/test-support/wait";
import type { Answer, Api } from "./api.ts";
import { corviIn, type Ran } from "./cli.ts";
import { standIn } from "./programs.ts";
import { openSocket, type Socket } from "./sockets.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Window = { readonly id: string; readonly label: string; readonly [field: string]: any };
export type Frame = { readonly type: string; readonly [field: string]: any };
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A shell that behaves the same on every machine, whoever runs the suite. */
export const shellEnv = { SHELL: "/bin/sh" };

export type Viewer = Socket & {
  /** The text frames, read. */
  readonly frames: () => readonly Frame[];
  /** The bytes a terminal showed after the first frame, as text. */
  readonly output: () => string;
  /** Type into the terminal, as keys: a line ends with `\r`. */
  readonly type: (keys: string) => void;
  readonly resize: (cols: number, rows: number) => void;
  /** Wait until the last screen it was sent has this size, and says whether it leads. */
  readonly stands: (cols: number, rows: number, leads: boolean) => Promise<void>;
  /** Wait until the output, or the snapshot it began with, holds `text`. */
  readonly shows: (text: string) => Promise<void>;
};

/** Open the terminal of `owner` (`changes/CH-1`, `projects/<workspace>/<id>`), as the page does. */
export const view = async (
  url: string,
  owner: string,
  query: {
    readonly cols?: number;
    readonly rows?: number;
    readonly session?: string;
    /** Join without taking the lead from another viewer. */
    readonly follow?: boolean;
  } = {},
): Promise<Viewer> => {
  const search = new URLSearchParams({
    cols: String(query.cols ?? 80),
    rows: String(query.rows ?? 24),
    ...(query.session === undefined ? {} : { session: query.session }),
    ...(query.follow === true ? { follow: "1" } : {}),
  });
  const socket = await openSocket(url, `/api/${owner}/terminal/socket?${search}`);
  const frames = (): readonly Frame[] =>
    socket.received
      .filter((data): data is string => typeof data === "string")
      .map((data) => JSON.parse(data) as Frame);
  const output = (): string => {
    const decoder = new TextDecoder();
    return socket.received
      .filter((data): data is Uint8Array => typeof data !== "string")
      .map((data) => decoder.decode(data, { stream: true }))
      .join("");
  };
  await socket.until("the first frame", () => socket.received.length > 0);
  return {
    ...socket,
    frames,
    output,
    type: (keys) => socket.send(new TextEncoder().encode(keys)),
    resize: (cols, rows) => socket.send(JSON.stringify({ type: "resize", cols, rows })),
    stands: (cols, rows, leads) =>
      socket.until(`a screen of ${cols}x${rows}, ${leads ? "leading" : "following"}`, () => {
        const last = frames().findLast(({ type }) => type === "snapshot" || type === "reset");
        return last?.cols === cols && last.rows === rows && last.leads === leads;
      }),
    shows: (text) =>
      socket.until(`"${text}" in the terminal`, () =>
        ((frames()[0]?.data as string | undefined) ?? "").concat(output()).includes(text),
      ),
  };
};

export type Windows = {
  readonly list: () => Promise<readonly Window[]>;
  readonly act: (action: string, body?: object) => Promise<Answer>;
  /** Open a window and answer it: the one that is now active. */
  readonly open: (body?: object) => Promise<Window>;
  /** What a window shows, with up to `lines` of its scrollback, its lines joined. */
  readonly shown: (window: string, lines?: number) => Promise<string>;
};

/** The calls about the windows of one owner. */
export const windowsOf = (api: Api, owner: string): Windows => {
  const path = `/api/${owner}/terminal`;
  const list = async (): Promise<readonly Window[]> => (await api.get(`${path}/windows`)).body;
  return {
    list,
    act: (action, body = {}) => api.post(`${path}/windows`, { action, ...body }),
    open: async (body = {}) => {
      const answer = await api.post(`${path}/windows`, { action: "new", ...body });
      if (answer.status !== 200) throw new Error(`a new window answered ${answer.status}: ${answer.text}`);
      return (answer.body as Window[]).find((window) => window.active) as Window;
    },
    shown: async (window, lines = 0) => {
      const { body } = await api.get(`${path}/screen?window=${window}&lines=${lines}`);
      return [...(body.scrollback ?? []), ...(body.screen ?? [])].join("\n");
    },
  };
};

/** What one start of a stand-in agent was given. */
export type AgentRun = {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** Every byte that was typed into it since. */
  readonly typed: () => Promise<string>;
};

/** The harnesses' programs, by the harness that runs each. */
export const agentPrograms = {
  pi: "pi",
  claude: "claude",
  opencode: "opencode",
  antigravity: "agy",
} as const;

/** As Claude Code does: `--resume` of a session it does not have ends at once. */
const claudeSessions = (log: string): string => `for arg in "$@"; do
  case "$before" in
    --session-id) : > "${log}/session-$arg" ;;
    --resume)
      [ -e "${log}/session-$arg" ] || ls "$CLAUDE_CONFIG_DIR"/projects/*/"$arg".jsonl >/dev/null 2>&1 || exit 1 ;;
  esac
  before="$arg"
done`;

/** Put a stand-in for every harness's program first on the PATH, so that no real agent can start. It
 * notes what it was started with and what is typed into it, and runs until its window closes. Give it
 * to `suite` as (part of) `before`. */
export const standInAgents = async (root: string): Promise<void> => {
  const log = join(root, "agents");
  await mkdir(log, { recursive: true });
  for (const program of Object.values(agentPrograms))
    await standIn(
      root,
      program,
      [
        ...(program === "claude" ? [claudeSessions(log)] : []),
        `run="${log}/${program}-$CORVI_SESSION_ID"`,
        `printf '%s\\0' "$@" > "$run.args"`,
        `pwd > "$run.cwd"`,
        `: > "$run.typed"`,
        `stty raw -echo`,
        `env -0 > "$run.part" && mv "$run.part" "$run.env"`,
        `printf '${program} is ready\\r\\n'`,
        `exec cat >> "$run.typed"`,
      ].join("\n"),
    );
};

const nulSeparated = (text: string): string[] => text.split("\0").slice(0, -1);

/** The stand-in that runs in a window, once it has started. */
export const agentIn = async (root: string, program: string, window: string): Promise<AgentRun> => {
  const run = join(root, "agents", `${program}-${window}`);
  await waitFor(`${program} to start in ${window}`, () => Promise.resolve(existsSync(`${run}.env`)));
  const args = await readFile(`${run}.args`, "utf8");
  return {
    program,
    // Without an argument, printf writes one empty one.
    args: args === "\0" ? [] : nulSeparated(args),
    cwd: (await readFile(`${run}.cwd`, "utf8")).trim(),
    env: Object.fromEntries(
      nulSeparated(await readFile(`${run}.env`, "utf8")).map((entry) => {
        const at = entry.indexOf("=");
        return [entry.slice(0, at), entry.slice(at + 1)];
      }),
    ),
    typed: () => readFile(`${run}.typed`, "utf8"),
  };
};

/** Report a status as an agent's hooks do: `corvi status`, with the identity its pane gave it. */
export const reporterIn =
  (root: string, env: Readonly<Record<string, string>>) =>
  (...args: string[]): Promise<Ran> => {
    const { CORVI_SESSION_ID = "", CORVI_SESSION_INCARNATION = "" } = env;
    return corviIn(() => root)(["status", ...args], {
      env: { CORVI_SESSION_ID, CORVI_SESSION_INCARNATION },
    });
  };
