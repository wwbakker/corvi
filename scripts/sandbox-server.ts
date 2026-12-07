/**
 * A Corvi server that shares nothing with the one you use, for looking at a UI change:
 * `bun run sandbox:server`.
 *
 *   bun run sandbox:server                 # a fresh root, a seeded change, an OS-picked port
 *   bun run sandbox:server --port 4100     # a fixed port
 *   bun run sandbox:server --empty         # a brand-new install: no change, no repository
 *   bun run sandbox:server --root ~/sb     # a root you keep (never removed)
 *   bun run sandbox:server --keep          # keep the fresh root after Ctrl+C
 *
 * What it does: makes a root (a fresh `sandbox-XXXXXX` under the test temp base, or `--root`),
 * builds this checkout's page bundle into it (`CORVI_WEB_DIST`, so the shared `apps/web/dist` is
 * not touched), and starts `apps/server/src/server.ts` with every path it writes pointed into the
 * root — the same list the server tests use (`serverEnv`, `@corvi/test-support/server`). Unless
 * `--empty`, it seeds one change out of Ideation over a scratch repository, so the change pages of
 * `bun run shot` have something to show. Then it prints the URL and the command to capture it,
 * and stays in the foreground, passing the server's output through, until Ctrl+C: the server and
 * its terminal host are stopped and the fresh root is removed.
 *
 * The root is not named with the reserved `corvi-` prefix: `bun run test:clean` sweeps those as
 * test runs, and a sandbox someone is looking at is not a leftover.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serverEnv } from "@corvi/test-support/server";
import { testTempBase } from "@corvi/test-support/temp";
import { HostClient } from "@corvi/terminals/node/host-client";
import { cleanupOnce, installSignalCleanup } from "./run-lifecycle.ts";

const USAGE =
  "usage: bun run sandbox:server [--port <n>] [--root <dir>] [--empty] [--keep]\n" +
  "  --port   default: one the OS picks\n" +
  "  --root   default: a fresh directory, removed on exit unless --keep\n" +
  "  --empty  no seeded change (a brand-new install)";

/** The change the seed creates: what `bun run shot`'s change pages show. */
const SEEDED = "sandbox";

type Args = {
  readonly port: string;
  readonly root?: string;
  readonly empty: boolean;
  readonly keep: boolean;
};

const parseArgs = (argv: readonly string[]): Args | { readonly error: string } => {
  let port = "0";
  let root: string | undefined;
  let empty = false;
  let keep = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--empty") empty = true;
    else if (argument === "--keep") keep = true;
    else if (argument === "--port" || argument === "--root") {
      const value = argv[++index];
      if (value === undefined || value.startsWith("--")) return { error: `${argument} needs a value` };
      if (argument === "--port") {
        if (!/^\d+$/.test(value) || Number(value) > 65_535)
          return { error: `--port takes a port, not ${value}` };
        port = value;
      } else root = resolve(value);
    } else return { error: `unknown argument ${argument}` };
  }
  return { port, empty, keep, ...(root === undefined ? {} : { root }) };
};

/** Run a command to completion, failing with its stderr. */
const run = async (
  cmd: readonly string[],
  cwd?: string,
  env?: Record<string, string | undefined>,
): Promise<void> => {
  const process_ = Bun.spawn([...cmd], {
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env }),
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([process_.exited, new Response(process_.stderr).text()]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed (${code}): ${stderr.trim()}`);
};

/** Pass the server's stdout through, and resolve with its URL once it says `corvi on <url>`
 * (apps/server/src/server.ts; the same line `waitForUrl` in apps/server/test/helpers.ts reads).
 * Not that helper: it stops reading once the line is found, which suits a test's short-lived
 * server, while a sandbox's stream must be read for the server's whole life — a pipe nobody reads
 * fills up, and a server writing to it then blocks. */
const followServer = (server: ReturnType<typeof Bun.spawn>): Promise<string> =>
  new Promise<string>((resolveUrl, reject) => {
    let seen = "";
    let found = false;
    void (async (): Promise<void> => {
      const decoder = new TextDecoder();
      for await (const chunk of server.stdout as ReadableStream<Uint8Array>) {
        const text = decoder.decode(chunk, { stream: true });
        process.stdout.write(text);
        if (found) continue;
        seen += text;
        const match = /corvi on (http:\/\/127\.0\.0\.1:\d+)\//.exec(seen);
        if (match?.[1] !== undefined) {
          found = true;
          resolveUrl(match[1]);
        }
      }
      if (!found) reject(new Error("the server exited before it said where it is listening"));
    })();
  });

/** One change out of Ideation over a scratch repository with one commit, created through the API
 * the way the app creates one. */
const seed = async (url: string, root: string): Promise<void> => {
  const repo = join(root, "repositories", "example");
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, "README.md"), "example\n\nA repository for the sandbox's change.\n");
  const identity = {
    ...process.env,
    GIT_AUTHOR_NAME: "Corvi sandbox",
    GIT_AUTHOR_EMAIL: "sandbox@corvi.test",
    GIT_COMMITTER_NAME: "Corvi sandbox",
    GIT_COMMITTER_EMAIL: "sandbox@corvi.test",
  };
  await run(["git", "init", "-q", "-b", "main"], repo, identity);
  await run(["git", "add", "."], repo, identity);
  await run(["git", "commit", "-q", "-m", "init"], repo, identity);
  const response = await fetch(`${url}/api/changes`, {
    method: "POST",
    body: JSON.stringify({
      id: SEEDED,
      title: "A change to look at",
      branch: SEEDED,
      checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
      workflow: "feature",
    }),
  });
  if (!response.ok) throw new Error(`seeding ${SEEDED} failed: ${response.status} ${await response.text()}`);
  // Created is not provisioned: a checkout that could not be made is reported in the answer.
  const answer = (await response.json()) as {
    provision?: { integration: string; ok: boolean; error?: string }[];
  };
  for (const step of answer.provision ?? []) {
    if (!step.ok)
      throw new Error(`provisioning ${SEEDED} failed in ${step.integration}: ${step.error ?? ""}`);
  }
};

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(`sandbox:server: ${args.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const owned = args.root === undefined;
  const root = args.root ?? (await mkdtemp(join(testTempBase(), "sandbox-")));
  await mkdir(root, { recursive: true });
  const socket = join(root, "state", "corvi", "host.sock");

  let server: ReturnType<typeof Bun.spawn> | undefined;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    if (server !== undefined) {
      server.kill();
      await server.exited.catch(() => undefined);
    }
    // The terminal host outlives its server by design; a sandbox's is its own (under the root).
    if (existsSync(socket)) {
      const client = await HostClient.connect(socket).catch(() => undefined);
      await client?.shutdown().catch(() => undefined);
      client?.close();
    }
    if (owned && !args.keep) await rm(root, { recursive: true, force: true });
    else console.log(`sandbox:server: kept ${root}`);
  });
  let stopping = false;
  installSignalCleanup(cleanUp, () => {
    stopping = true;
  });

  try {
    const dist = join(root, "web-dist");
    console.log(`sandbox:server: building the page bundle into ${dist}`);
    await run(["bun", "apps/web/src/node/build.ts", "--out", dist]);

    server = Bun.spawn(["node", "apps/server/src/server.ts"], {
      env: serverEnv(root, { CORVI_PORT: args.port, CORVI_WEB_DIST: dist }),
      stdout: "pipe",
      stderr: "inherit",
    });
    const exited = server.exited.then((code) => {
      throw new Error(`the server exited (${code}) before it was up`);
    });
    exited.catch(() => undefined);
    const url = await Promise.race([followServer(server), exited]);

    if (!args.empty) await seed(url, root);

    console.log(`
sandbox:server: ${url}
  root:    ${root}${owned && !args.keep ? " (removed on exit)" : ""}
  ${args.empty ? "no change seeded (--empty)" : `change: ${SEEDED} (feature workflow, out of Ideation)`}
  capture: CORVI_URL=${url} bun run shot [surface…] [--click <selector>]
  stop:    Ctrl+C`);

    const code = await server.exited;
    server = undefined;
    if (stopping) return;
    console.error(`sandbox:server: the server exited (${code})`);
    process.exitCode = code === 0 ? 0 : 1;
  } finally {
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`sandbox:server: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
