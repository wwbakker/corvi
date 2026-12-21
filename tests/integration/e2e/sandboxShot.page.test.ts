import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { browserAvailable } from "@corvi/test-support/browser";
import { withoutPaneVariables } from "@corvi/test-support/isolation";
import { testTempDir } from "@corvi/test-support/temp";

/**
 * An agent's look at a UI change, scripted: start a sandbox (`--json`), shoot it, stop it. Among the
 * shots is the terminal, the one surface only a running instance has, which the catalog's own check
 * (`screenCatalog.page.test.ts`) cannot show; the sandbox's change has no window until it is shot.
 */

const REPO = join(import.meta.dir, "..", "..", "..");
const usable = await browserAvailable();

const run = async (
  command: readonly string[],
  options: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> } = {},
): Promise<{ code: number; output: string }> => {
  const child = Bun.spawn([...command], {
    cwd: options.cwd ?? REPO,
    env: { ...withoutPaneVariables(process.env), ...options.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output: `${out}\n${err}` };
};

let sandbox: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
let stdout: Promise<string> | undefined;
let stderr: Promise<string> | undefined;
let ready: { readonly url: string; readonly root: string } | undefined;
/** Where the shots go: `shots/live` is under the folder the walk is started from. */
let cwd: string | undefined;

beforeAll(async () => {
  if (!usable) return;
  cwd = await testTempDir("sandbox-shot");
  sandbox = Bun.spawn(["bun", "run", "sandbox:server", "--json"], {
    cwd: REPO,
    env: withoutPaneVariables(process.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  stderr = new Response(sandbox.stderr).text();
  // Read to its end, for what stdout held in all; the first line is what says the sandbox is up.
  const { promise: line, resolve: up, reject: never } = Promise.withResolvers<string>();
  const { stdout: output } = sandbox;
  stdout = (async (): Promise<string> => {
    let seen = "";
    const decoder = new TextDecoder();
    for await (const chunk of output) {
      seen += decoder.decode(chunk, { stream: true });
      if (seen.includes("\n")) up(seen.slice(0, seen.indexOf("\n")));
    }
    never(new Error(`the sandbox ended before it was up:\n${await stderr}`));
    return seen;
  })();
  ready = JSON.parse(await line) as { url: string; root: string };
}, 120_000);

afterAll(async () => {
  if (sandbox !== undefined && sandbox.exitCode === null) {
    if (ready !== undefined) await run(["bun", "run", "sandbox:server", "--stop", ready.root]);
    else sandbox.kill("SIGINT");
    await sandbox.exited;
  }
  if (cwd !== undefined) await rm(cwd, { recursive: true, force: true });
}, 60_000);

const shoot = (...words: readonly string[]): Promise<{ code: number; output: string }> =>
  run(["bun", join(REPO, "scripts", "screens", "shot.ts"), ...words], {
    cwd: cwd!,
    env: { CORVI_URL: ready!.url },
  });

test.skipIf(!usable)(
  "shot takes surfaces of a plain sandbox, its terminal included, of the page these sources make",
  async () => {
    const shot = await shoot("change-terminal", "settings-appearance");
    expect(shot).toEqual({ code: 0, output: expect.stringContaining("2 of 2 surfaces written") });
    expect(shot.output).not.toContain("stale-bundle");

    // The change has the window that shot opened now: the next one uses it.
    const windows = async (): Promise<number> => {
      const listed = (await (await fetch(`${ready!.url}/api/terminals`)).json()) as Record<string, unknown[]>;
      return listed["sandbox"]?.length ?? 0;
    };
    expect(await windows()).toBe(1);
    const again = await shoot("change-terminal");
    expect(again).toEqual({ code: 0, output: expect.stringContaining("1 of 1 surfaces written") });
    expect(await windows()).toBe(1);
  },
  120_000,
);

test.skipIf(!usable)(
  "shot says when the instance serves another bundle, still takes the picture, and a rebuild settles it",
  async () => {
    const dist = join(ready!.root, "web-dist");
    await appendFile(join(dist, "app.js"), "\n// the page as it was before an edit\n");
    const stale = await shoot("settings-appearance");
    expect(stale).toEqual({ code: 0, output: expect.stringContaining("1 of 1 surfaces written") });
    expect(stale.output).toContain("note   the instance: stale-bundle");
    expect(stale.output).toContain("serves another page bundle than these sources make");

    // The command the sandbox prints, with no restart.
    expect((await run(["bun", "run", "build:web", "--out", dist])).code).toBe(0);
    const fresh = await shoot("settings-appearance");
    expect(fresh.code).toBe(0);
    expect(fresh.output).not.toContain("stale-bundle");

    // The development build `build:web --watch` serves is these sources' page too.
    const { buildWeb } = await import("@corvi/web/build");
    await buildWeb({ outDir: dist, development: true });
    const development = await shoot("settings-appearance");
    expect(development.code).toBe(0);
    expect(development.output).not.toContain("stale-bundle");
  },
  180_000,
);

test.skipIf(!usable)(
  "--json leaves stdout to the one line with the URL and root, and --stop ends the sandbox with 0",
  async () => {
    const { url, root } = ready!;
    expect((await fetch(`${url}/api/changes/sandbox`)).status).toBe(200);
    expect((await run(["bun", "run", "sandbox:server", "--stop", root])).code).toBe(0);
    expect(await sandbox!.exited).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(await stdout!).toBe(`${JSON.stringify({ url, root })}\n`);
    // What a person reads is still said, beside it.
    expect(await stderr!).toContain(`rebuild: bun run build:web --out ${join(root, "web-dist")}`);
  },
  60_000,
);
