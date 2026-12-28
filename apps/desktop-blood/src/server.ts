/** The Corvi server the window shows: the one that runs on this machine, or one started for the window. */
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Refusal } from "@corvi/blood/node/blood";
import { ID, env, pidAlive, stateDir } from "@corvi/configuration/node";
import { hostUnbuilt } from "@corvi/terminal-host/node/host-client";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

/** How long a server may take to answer, once it was asked something and once it was started. */
const ANSWER_MS = 1000;
const START_MS = 20_000;

const answers = async (url: string): Promise<boolean> =>
  fetch(url, { method: "HEAD", signal: AbortSignal.timeout(ANSWER_MS) }).then(
    () => true,
    () => false,
  );

interface Running {
  readonly url: string;
  readonly startedAt: string;
}

/** What a server wrote about itself, when its process is still there. */
const recordIn = (text: string): Running | undefined => {
  try {
    const { url, pid, startedAt } = JSON.parse(text) as Record<string, unknown>;
    if (typeof url !== "string" || typeof pid !== "number" || typeof startedAt !== "string") return undefined;
    return pidAlive(pid) ? { url, startedAt } : undefined;
  } catch {
    return undefined;
  }
};

/** Where a Corvi of this user listens, the one that started last first. */
export const runningCorvi = async (directory: string = stateDir()): Promise<string | undefined> => {
  const names = await readdir(directory).catch((): string[] => []);
  const files = names.filter((name) => name.startsWith(`${ID}-app-`) && name.endsWith(".json"));
  const texts = await Promise.all(
    files.map((name) => readFile(join(directory, name), "utf8").catch(() => "")),
  );
  const records = texts.flatMap((text) => recordIn(text) ?? []);
  records.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const { url } of records) if (await answers(url)) return url;
  return undefined;
};

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address !== null
          ? done(address.port)
          : fail(new Error("no free port")),
      );
    });
  });

/** Use a server of this checkout that ends with it. Its terminals go on, as those of the app do. */
const withOwn = async <T>(use: (url: string) => Promise<T>): Promise<T> => {
  const unbuilt = hostUnbuilt();
  if (unbuilt !== undefined) throw new Refusal(unbuilt);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn("node", ["apps/server/src/server.ts"], {
    cwd: CHECKOUT,
    env: { ...process.env, NODE_ENV: "production", [env("PORT")]: String(port), [env("APP_KIND")]: "app" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const ended = new Promise<void>((done) => {
    child.once("error", () => done());
    child.once("close", () => done());
  });
  let hasEnded = false;
  void ended.then(() => {
    hasEnded = true;
  });
  try {
    const deadline = Date.now() + START_MS;
    while (!(await answers(url))) {
      if (hasEnded) throw new Refusal("Corvi's server ended before it answered");
      if (Date.now() > deadline) throw new Refusal("Corvi's server does not answer");
      await sleep(50);
    }
    return await use(url);
  } finally {
    child.kill("SIGTERM");
    await ended;
  }
};

/** Use the Corvi that runs, or one of the window's own when none does. */
export const withCorvi = async <T>(use: (url: string) => Promise<T>): Promise<T> => {
  const running = await runningCorvi();
  return running === undefined ? withOwn(use) : use(running);
};

export interface Sandbox {
  readonly url: string;
  readonly change: string;
  /** A shell of that change with nothing running in it. */
  readonly pane: string;
}

/** Use a server for tests, which shares nothing with a Corvi that is used, and has one change with a shell. */
export const withSandbox = async <T>(use: (sandbox: Sandbox) => Promise<T>): Promise<T> => {
  const child = spawn("bun", ["scripts/sandbox-server.ts", "--agents", "input", "--json"], {
    cwd: CHECKOUT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise<void>((done) => child.once("close", () => done()));
  try {
    const lines = createInterface({ input: child.stdout });
    const line = await new Promise<string>((done, fail) => {
      lines.once("line", done);
      lines.once("close", () => fail(new Refusal("the sandbox server did not start")));
      child.once("error", fail);
    });
    const { url } = JSON.parse(line) as { readonly url: string };
    const all = (await (await fetch(`${url}/api/terminals`)).json()) as Record<
      string,
      readonly { readonly activePane: string }[]
    >;
    const [change, windows] = Object.entries(all)[0] ?? [];
    const pane = windows?.[0]?.activePane;
    if (change === undefined || pane === undefined) throw new Refusal("the sandbox server has no terminal");
    return await use({ url, change, pane });
  } finally {
    child.kill("SIGTERM");
    await ended;
  }
};
