/** A server for one test file: started before its tests, in a folder of its own, and ended after. */
import { afterAll, beforeAll } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { followServerUrl } from "@corvi/test-support/server";
import { testRun, testTempDir } from "@corvi/test-support/temp";
import { type Api, apiOf } from "./api.ts";
import { type EventStream, openEvents } from "./events.ts";
import { environment, isolate } from "./isolation.ts";
import { corvi, programsBeside } from "./under-test.ts";

export type RunningServer = {
  readonly url: string;
  readonly pid: number;
  /** What it wrote to its output so far. */
  readonly output: () => string;
  /** Ask it to stop, as the window does, and answer its exit code. */
  readonly stop: (signal?: NodeJS.Signals) => Promise<number>;
  /** How it ended when nobody asked it to, with the last of its output; nothing when it runs or was asked. */
  readonly endedByItself: () => Promise<string | undefined>;
};

/** How much of its output a server that ended by itself is quoted with. */
const LAST_OUTPUT = 4_000;

export const startServer = async (
  root: string,
  extra: Record<string, string> = {},
): Promise<RunningServer> => {
  await mkdir(join(root, "home"), { recursive: true });
  await isolate(root);
  let output = "";
  const process_ = Bun.spawn([corvi, "serve"], {
    // It names the run, for `scripts/clean-test.ts` to find one that was left.
    argv0: `${corvi} --corvi-test-run=${testRun()}`,
    cwd: root,
    env: environment(root, { ...(await programsBeside(root)), ...extra }),
    stdout: "pipe",
    stderr: "pipe",
  });
  const complaints = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of process_.stderr) output += decoder.decode(chunk, { stream: true });
  })().catch(() => undefined);
  const hasEnded = (): boolean => process_.exitCode !== null || process_.signalCode !== null;
  let isAsked = false;
  const url = await followServerUrl(process_, {
    forward: (text) => {
      output += text;
    },
    timeoutMs: 60_000,
  }).catch((error: unknown) => {
    process_.kill("SIGKILL");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output}`);
  });
  return {
    url,
    pid: process_.pid,
    output: () => output,
    stop: async (signal = "SIGTERM") => {
      if (!hasEnded()) isAsked = true;
      process_.kill(signal);
      return process_.exited;
    },
    endedByItself: async () => {
      if (isAsked || !hasEnded()) return undefined;
      // A trap in Blood is told there. A program that it left can hold the pipe open.
      await Promise.race([complaints, Bun.sleep(1_000)]);
      const how = process_.signalCode ?? `exit code ${process_.exitCode}`;
      return `the server ended by itself (${how}), after it said:\n${output.slice(-LAST_OUTPUT)}`;
    },
  };
};

/** Stops the servers of a test file, and tells of those that had ended by themselves: a test that waits for such a server
 * only says that it waited too long. */
export const stopper = (): {
  readonly stop: (server: RunningServer | undefined) => Promise<void>;
  /** Fails when there was one. For the end of `afterAll`, once all is cleaned up. */
  readonly tell: () => void;
} => {
  const endings: string[] = [];
  return {
    stop: async (server) => {
      const ending = await server?.endedByItself();
      if (ending !== undefined) endings.push(ending);
      await server?.stop();
    },
    tell: () => {
      if (endings.length > 0) throw new Error(endings.join("\n\n"));
    },
  };
};

/** End the terminal host of the server in `root`, which outlives a server by design. The host says in a
 * file beside its socket, in this folder, which process it is, so no other host is touched. */
export const stopHost = async (root: string): Promise<void> => {
  const owner = join(root, "state", "corvi", "host.sock.owner.json");
  if (!existsSync(owner)) return;
  const { pid } = JSON.parse(await readFile(owner, "utf8")) as { pid: number };
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // It ended by itself.
  }
};

export type Suite = {
  readonly root: () => string;
  readonly server: () => RunningServer;
  readonly api: Api;
  readonly events: () => Promise<EventStream>;
  /** Stop the server and start it again on the same folder. */
  readonly restart: () => Promise<void>;
  readonly file: (...path: string[]) => Promise<string>;
  readonly json: (...path: string[]) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  readonly write: (path: string, content: string | object) => Promise<string>;
};

export type SuiteOptions = {
  /** What `config.json` holds. */
  readonly config?: object;
  readonly env?: Record<string, string>;
  /** Called with the folder before the server starts. */
  readonly before?: (root: string) => Promise<void>;
};

const writeUnder = async (root: string, path: string, content: string | object): Promise<string> => {
  const full = join(root, path);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  return full;
};

export const suite = (label: string, options: SuiteOptions = {}): Suite => {
  let root: string | undefined;
  let server: RunningServer | undefined;
  const streams: EventStream[] = [];
  const servers = stopper();
  const rootNow = (): string => {
    if (root === undefined) throw new Error("the suite has not started");
    return root;
  };
  const serverNow = (): RunningServer => {
    if (server === undefined) throw new Error("the server has not started");
    return server;
  };
  beforeAll(async () => {
    root = await realpath(await testTempDir(label));
    await writeUnder(root, "config.json", options.config ?? {});
    await options.before?.(root);
    server = await startServer(root, options.env);
  }, 60_000);
  afterAll(async () => {
    for (const stream of streams) stream.close();
    await servers.stop(server);
    if (root !== undefined) {
      await stopHost(root);
      await rm(root, { recursive: true, force: true });
    }
    servers.tell();
  }, 60_000);
  return {
    root: rootNow,
    server: serverNow,
    api: apiOf(() => serverNow().url),
    events: async () => {
      const stream = await openEvents(serverNow().url);
      streams.push(stream);
      return stream;
    },
    restart: async () => {
      await servers.stop(serverNow());
      server = await startServer(rootNow(), options.env);
    },
    file: (...path) => readFile(join(rootNow(), ...path), "utf8"),
    json: async (...path) => JSON.parse(await readFile(join(rootNow(), ...path), "utf8")),
    write: (path, content) => writeUnder(rootNow(), path, content),
  };
};
