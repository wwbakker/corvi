/**
 * Retakes the pictures of the manual (`docs/images/`): `bun run shot:manual`.
 *
 *   bun run shot:manual               # write docs/images
 *   bun run shot:manual --out <dir>   # write them somewhere else, to look at first
 *
 * It starts a sandbox of its own (`scripts/sandbox-server.ts`), gives it two ideas and one change
 * with example names, and captures four surfaces of the catalog. The pictures are copied only when
 * all four arrived: a failure names the surface and leaves the old ones as they were.
 *
 * What would make a picture about the machine it was taken on is left out: the GitHub and Azure
 * DevOps extensions, whose cards fail without a login, and the user's own shell prompt. The dates,
 * the commit and the sandbox's temp path still differ from run to run.
 *
 * It captures with `captureSurface` rather than by running `bun run shot`, whose words would also
 * match the surfaces' variants, and which clears `shots/live`.
 */
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Page } from "playwright";
import { testTempBase } from "@corvi/test-support/temp";
import { budget } from "@corvi/test-support/wait";
import { includedIntegrationNames } from "../../apps/server/src/integrations/included.ts";
import { cleanupOnce, installSignalCleanup } from "../run-lifecycle.ts";
import { captureSurface, reportFindings, takeActiveBrowser, type Finding } from "./screen-capture.ts";
import { SURFACES, type Surface, type SurfaceContext } from "./screen-catalog.ts";

const USAGE = "usage: bun run shot:manual [--out <dir>]\n  --out  default: docs/images";

const REPO = resolve(import.meta.dir, "..", "..");

/** The change the change pages are of. */
const CHANGE = "PROJ-1182";

/** The extensions that answer with an error on a machine without their login. */
const NEED_A_LOGIN: ReadonlySet<string> = new Set(["github", "azure-devops"]);

/** Each picture of the manual, and the catalog's surface it is of. */
const PICTURES: ReadonlyArray<{ readonly file: string; readonly surface: string }> = [
  { file: "home.png", surface: "overview" },
  { file: "change.png", surface: "change-dashboard" },
  { file: "terminal.png", surface: "change-terminal" },
  { file: "themes.png", surface: "settings-appearance" },
];

/** The surfaces that show the change's terminal. */
const WITH_A_TERMINAL: ReadonlySet<string> = new Set(["change-dashboard", "change-terminal"]);

/** Wait until the pane shows the shell's prompt, which the dashboard's own setup does not know of,
 * and stop the cursor's blinking, which would be in one picture and not in the next. */
const terminalAtRest = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => {
      type Shown = {
        readonly options: { cursorBlink?: boolean };
        readonly buffer: {
          readonly active: { getLine(y: number): { translateToString(): string } | undefined };
        };
      };
      const screen = document.querySelector(".terminal-screen[data-attached]") as
        (HTMLElement & { corviTerminal?: Shown }) | null;
      const term = screen?.corviTerminal;
      if (term?.buffer.active.getLine(0)?.translateToString().startsWith("$") !== true) return false;
      term.options.cursorBlink = false;
      return true;
    },
    undefined,
    { timeout: budget(30_000) },
  );
};

/** The catalog's surface by name, with its place in the catalog. */
const surfaceNamed = (name: string): { readonly surface: Surface; readonly index: number } => {
  const index = SURFACES.findIndex((surface) => surface.name === name);
  const surface = SURFACES[index];
  if (surface === undefined) throw new Error(`the screenshot catalog has no surface ${name}`);
  if (!WITH_A_TERMINAL.has(name)) return { surface, index };
  const setup = async (page: Page, context: SurfaceContext): Promise<void> => {
    await surface.setup?.(page, context);
    await terminalAtRest(page);
  };
  return { surface: { ...surface, setup }, index };
};

const git = async (cwd: string, args: readonly string[]): Promise<void> => {
  const identity = ["-c", "user.name=Corvi manual", "-c", "user.email=manual@corvi.test"];
  const run = Bun.spawn(["git", ...identity, ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr.trim()}`);
};

/** What the sandbox finds in its root when it starts: the extensions that need no login, and a shell
 * with a plain prompt. Answers the shell's path. */
const prepareRoot = async (root: string): Promise<string> => {
  const extensions = [...includedIntegrationNames].filter((name) => !NEED_A_LOGIN.has(name));
  await writeFile(join(root, "config.json"), `${JSON.stringify({ extensions }, null, 2)}\n`);
  const shell = join(root, "plain-shell");
  await writeFile(
    shell,
    "#!/bin/sh\nunset PROMPT_COMMAND\nexport PS1='$ ' BASH_SILENCE_DEPRECATION_WARNING=1\nexec bash --norc\n",
    { mode: 0o755 },
  );
  return shell;
};

type Sandbox = Bun.Subprocess<"ignore", "pipe", "inherit">;

/** Where the sandbox listens, from the one line it prints on stdout once it is up. */
const urlOf = async (sandbox: Sandbox): Promise<string> => {
  const line = (await new Response(sandbox.stdout.pipeThrough(firstLine())).text()).trim();
  if (line === "") throw new Error("the sandbox ended before it was up");
  return (JSON.parse(line) as { readonly url: string }).url;
};

/** Passes a stream's first line on and then ends. */
const firstLine = (): TransformStream<Uint8Array, Uint8Array> =>
  new TransformStream({
    transform: (chunk, controller) => {
      const end = chunk.indexOf(10);
      controller.enqueue(end === -1 ? chunk : chunk.subarray(0, end));
      if (end !== -1) controller.terminate();
    },
  });

/** Two ideas and one change at work, with notes and a terminal window, over the API the app uses. */
const makeContent = async (url: string, root: string): Promise<void> => {
  const send = async (method: "POST" | "PUT", path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${method} ${path} failed: ${response.status} ${await response.text()}`);
    return response.json();
  };
  const create = async (body: { readonly id: string; readonly [key: string]: unknown }): Promise<void> => {
    const answer = (await send("POST", "/api/changes", body)) as {
      readonly provision?: readonly { integration: string; ok: boolean; error?: string }[];
    };
    const failed = answer.provision?.find((step) => !step.ok);
    if (failed !== undefined)
      throw new Error(`provisioning ${body.id} failed in ${failed.integration}: ${failed.error ?? ""}`);
  };

  const repository = join(root, "repositories", "example-api");
  await mkdir(repository, { recursive: true });
  await writeFile(join(repository, "README.md"), "example-api\n");
  await git(repository, ["init", "-q", "-b", "main"]);
  await git(repository, ["add", "."]);
  await git(repository, ["commit", "-q", "-m", "init"]);

  await create({ id: "PROJ-1179", title: "Worktree copy for IDE state", state: "Ideation" });
  await create({ id: "PROJ-1191", title: "Review threads in the navigation", state: "Ideation" });
  await create({
    id: CHANGE,
    title: "Terminal clipboard on Linux",
    branch: CHANGE,
    checkouts: [{ path: repository, location: "new", branch: { kind: "change" } }],
    workflow: "feature",
  });
  await send("PUT", `/api/ext/notes/changes/${CHANGE}/notes`, {
    text: "Middle-click paste is the last mile.\n\nCheck OSC 52 before the pane.\n",
  });
  await send("POST", `/api/changes/${CHANGE}/terminal/windows`, { action: "new", directory: "change" });
};

/** Where `--out` says the pictures go, or undefined when the command line is not understood. */
const outOf = (argv: readonly string[]): string | undefined => {
  if (argv.length === 0) return join(REPO, "docs", "images");
  const [flag, value] = argv;
  return flag === "--out" && argv.length === 2 && value !== undefined && value !== ""
    ? resolve(value)
    : undefined;
};

const main = async (): Promise<void> => {
  const out = outOf(process.argv.slice(2));
  if (out === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  // Not the reserved `corvi-` prefix, like a sandbox's own root; the settings picture shows the path.
  const root = await mkdtemp(join(testTempBase(), "sandbox-"));
  let sandbox: Sandbox | undefined;
  let interrupted = false;
  const cleanUp = cleanupOnce(async (): Promise<void> => {
    await takeActiveBrowser()
      ?.close()
      .catch(() => undefined);
    if (sandbox !== undefined) {
      sandbox.kill("SIGTERM");
      await sandbox.exited;
    }
    await rm(root, { recursive: true, force: true });
  });
  installSignalCleanup(cleanUp, () => {
    interrupted = true;
  });

  try {
    const shell = await prepareRoot(root);
    sandbox = Bun.spawn(["bun", "scripts/sandbox-server.ts", "--empty", "--json", "--root", root], {
      cwd: REPO,
      env: { ...process.env, SHELL: shell },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    const url = await urlOf(sandbox);
    await makeContent(url, root);

    const taken = join(root, "pictures");
    await mkdir(taken);
    const now = new Date();
    const findings: Finding[] = [];
    const captured: { readonly file: string; readonly path: string }[] = [];
    for (const { file, surface: name } of PICTURES) {
      if (interrupted) return;
      const { surface, index } = surfaceNamed(name);
      const capture = await captureSurface(surface, index, {
        pass: "after",
        out: taken,
        origin: url,
        serverUrl: url,
        change: CHANGE,
        now,
        headed: false,
      });
      findings.push(...capture.findings);
      if (capture.path !== undefined) captured.push({ file, path: capture.path });
    }
    if (interrupted) return;
    reportFindings(findings);
    if (captured.length < PICTURES.length || findings.some((finding) => finding.fatal)) {
      console.error(`shot:manual: not every picture could be taken; ${out} is as it was`);
      process.exitCode = 1;
      return;
    }
    await mkdir(out, { recursive: true });
    for (const { file, path } of captured) {
      await copyFile(path, join(out, file));
      console.log(`  ${join(out, file)}`);
    }
  } finally {
    await cleanUp();
  }
};

await main().catch((error: unknown) => {
  console.error(`shot:manual: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
