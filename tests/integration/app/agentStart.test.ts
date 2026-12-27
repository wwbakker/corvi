/**
 * The routes that start an agent, on their success path, against a real isolated server: a change
 * created with `startAgent`, an entry converted with `startAgent`, and the orchestrator's start.
 * Each opens a real harness window through the terminal host, which is what the in-process route
 * tests cannot do; they cover the refusals.
 *
 * The harness is a fake `pi` on the server's PATH (`pi` is the built-in default user harness, and
 * needs no global reporter link, so the orchestrator's check lets it through). It writes where it
 * runs and the arguments it was given to a file named after its directory, the change's, and then
 * waits, so its window stays open until the host is stopped.
 *
 * The sample repository carries an `onCreate` script that runs until its test lets it end, and keeps its
 * window open, so each new change already has a window when the agent's opens, which is only then. That is what makes the agent's intent visible: a
 * change's only window is always the active one, whatever opened it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { budget, poll } from "@corvi/test-support/wait";

import {
  checkoutsOf,
  commitIn,
  gitRepo,
  runSh,
  startTestServer,
  stopTestServer,
  testTempDir,
} from "../helpers.ts";

let tmp = "";
let repo = "";
let logDir = "";
let url = "";
let server: Awaited<ReturnType<typeof startTestServer>>["server"] | undefined;

beforeAll(async () => {
  tmp = await testTempDir("agent-start");
  repo = await gitRepo(tmp, "sample-repo");
  // Opened in the background before the agent, in every new worktree of the repository.
  await mkdir(join(repo, ".corvi", "scripts"), { recursive: true });
  await writeFile(
    join(repo, ".corvi", "scripts", "hold.script.md"),
    `---\nlabel: Hold a window\ntarget: new\nkeepOpen: true\nonCreate: true\n---\nwhile [ ! -e ${join(tmp, "set-up")}-{id} ]; do sleep 0.1; done\n`,
  );
  await runSh(["git", "add", "."], repo);
  await commitIn(repo, "a script that holds a window");
  logDir = join(tmp, "fake-pi-runs");
  await mkdir(logDir, { recursive: true });
  const fakeBin = join(tmp, "bin");
  await mkdir(fakeBin, { recursive: true });
  const fakePi = join(fakeBin, "pi");
  await writeFile(
    fakePi,
    `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > "$FAKE_PI_LOG/$(basename "$PWD")"\nexec sleep 600\n`,
  );
  await chmod(fakePi, 0o755);
  ({ server, url } = await startTestServer(tmp, {
    env: { PATH: `${fakeBin}:${process.env.PATH ?? ""}`, FAKE_PI_LOG: logDir },
  }));
}, 120_000);

afterAll(async () => {
  await stopTestServer(server, tmp);
  await rm(tmp, { recursive: true, force: true });
}, 60_000);

const post = (path: string, body: unknown): Promise<Response> =>
  fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) });

const patch = (path: string, body: unknown): Promise<Response> =>
  fetch(`${url}${path}`, { method: "PATCH", body: JSON.stringify(body) });

type WindowView = { readonly harness?: string; readonly agent: boolean; readonly active: boolean };

/** The change's windows, as the page reads them. */
const windowsOf = async (changeId: string): Promise<readonly WindowView[]> => {
  const response = await fetch(`${url}/api/changes/${encodeURIComponent(changeId)}/terminal/windows`);
  expect(response.status).toBe(200);
  return (await response.json()) as readonly WindowView[];
};

/** What the fake `pi` started in `changeId` was given: its directory, then its arguments. */
const fakePiRun = async (changeId: string): Promise<readonly string[]> => {
  const file = join(logDir, basename(changeId));
  // The window's pty starts after the route answers: the fake writes once it runs.
  const text = await poll(
    () => readFile(file, "utf8").catch(() => ""),
    (read) => read.length > 0,
    budget(30_000),
  );
  return text.split("\n").filter((line) => line.length > 0);
};

const stepOf = async (changeId: string): Promise<string> => {
  const response = await fetch(`${url}/api/changes/${encodeURIComponent(changeId)}/workflow/guide?part=step`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { readonly text: string }).text;
};

const agentWaitsIn = async (changeId: string): Promise<boolean | undefined> =>
  (
    (await (await fetch(`${url}/api/changes/${encodeURIComponent(changeId)}/workflow`)).json()) as {
      readonly agentWaits?: boolean;
    }
  ).agentWaits;

/** While the change's setup runs there is no agent, its step says so and the machine is not quiet; then
 * setup ends. */
const letSetupEnd = async (changeId: string): Promise<void> => {
  expect((await windowsOf(changeId)).map((window) => window.agent)).toEqual([false]);
  expect(await stepOf(changeId)).toContain('"Hold a window" is running in window');
  const power = (await (await fetch(`${url}/api/power`)).json()) as {
    readonly agents: readonly { readonly working: boolean }[];
  };
  expect(power.agents.filter((agent) => agent.working)).not.toHaveLength(0);
  expect(await agentWaitsIn(changeId)).toBe(true);
  await writeFile(join(tmp, `set-up-${changeId}`), "");
};

/** One harness window was opened in the change beside the script's, taking the active tab or not
 * as `intent` says, and the harness in it was started in the change's directory on the workflow's
 * prompt for this change. */
const expectAgentStarted = async (changeId: string, intent: "activate" | "background"): Promise<void> => {
  const run = await fakePiRun(changeId);
  expect(run[0]).toEndWith(join("changes", changeId));
  // The prompt comes after `--` on the harness's command line: the "workflow" prompt's text,
  // rendered for this change.
  const separator = run.indexOf("--");
  expect(separator).toBeGreaterThan(0);
  const prompt = run.slice(separator + 1).join("\n");
  expect(prompt).toContain("workflow");
  expect(prompt).toContain(changeId);
  const windows = await windowsOf(changeId);
  expect(windows).toHaveLength(2);
  // Every window of the change carries its harness profile; the agent's is the one marked an agent.
  const agents = windows.filter((window) => window.agent);
  expect(agents).toHaveLength(1);
  expect(agents[0]?.harness).toBe("builtin:pi");
  expect(agents[0]?.active).toBe(intent === "activate");
  // Exactly one window is active: the agent's, or the script's it left in front.
  expect(windows.filter((window) => window.active)).toHaveLength(1);
};

type Project = { readonly id: string; readonly path: string; readonly revision: string };

/** A project about the sample repository. */
const newProject = async (title: string): Promise<Project> => {
  const created = await post("/api/projects", { title, repositories: [repo] });
  expect(created.status).toBe(201);
  return (await created.json()) as Project;
};

/** A feedback entry about the sample repository, marked for pickup on the feature workflow. */
const markedEntry = async (description: string): Promise<string> => {
  const created = await post("/api/feedback", { description, repositories: checkoutsOf([repo]) });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { readonly id: string };
  const marked = await patch(`/api/feedback/${id}`, { pickup: { workflow: "feature" } });
  expect(marked.status).toBe(200);
  return id;
};

test("a change created with startAgent reports its agent started, and the agent runs in a window of its own", async () => {
  const response = await post("/api/changes", {
    id: "AGENT-CREATE",
    state: "Ideation",
    checkouts: checkoutsOf([repo]),
    workflow: "feature",
    startAgent: true,
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { readonly provision: readonly unknown[] };
  expect(body.provision).toContainEqual({ integration: "agent", ok: true });
  expect(body.provision).not.toContainEqual(expect.objectContaining({ ok: false }));
  await letSetupEnd("AGENT-CREATE");
  await expectAgentStarted("AGENT-CREATE", "activate");
  // Setup that ended well is nothing to say.
  expect(await stepOf("AGENT-CREATE")).not.toContain("worktrees");
  expect(await agentWaitsIn("AGENT-CREATE")).toBeUndefined();
}, 120_000);

test("an entry converted with startAgent reports its agent started in the new change", async () => {
  const entry = await markedEntry("Converted by hand, with an agent");
  const response = await post(`/api/feedback/${entry}/convert`, { startAgent: true });
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    readonly changeId: string;
    readonly agentStarted?: boolean;
    readonly agentProblem?: string;
    readonly workflowProblem?: string;
  };
  expect(body.workflowProblem).toBeUndefined();
  expect(body.agentProblem).toBeUndefined();
  expect(body.agentStarted).toBe(true);
  await letSetupEnd(body.changeId);
  await expectAgentStarted(body.changeId, "activate");
}, 120_000);

test("the orchestrator's start turns a marked entry into a change with its agent running behind the window in front", async () => {
  const project = await newProject("Picks up");
  const entry = await markedEntry("Picked up by the orchestrator");
  const response = await post(`/api/orchestrator/start?project=${project.id}`, { entry });
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    readonly changeId: string;
    readonly entryId: string;
    readonly started: boolean;
    readonly problem?: string;
  };
  expect(body).toEqual({ changeId: body.changeId, entryId: entry, started: true });
  // It holds its slot while it waits.
  const status = (await (await fetch(`${url}/api/orchestrator/status?project=${project.id}`)).json()) as {
    readonly changes: readonly { readonly changeId: string; readonly state: string }[];
  };
  expect(status.changes.find((one) => one.changeId === body.changeId)?.state).toBe("working");
  await letSetupEnd(body.changeId);
  // Started for the user, not by them: the script's window keeps the active tab.
  await expectAgentStarted(body.changeId, "background");
}, 120_000);

test("an orchestrator runs in its project's folder, one at a time, and keeps the project out of the archive", async () => {
  const project = await newProject("Orchestrated");
  const pane = `/api/orchestrator/pane?project=${project.id}`;
  const started = await post(pane, {});
  expect(started.status).toBe(201);
  const first = (await started.json()) as { readonly running: boolean; readonly sessionId: string };
  expect(first.running).toBe(true);
  // Without a prompt: the user sends it.
  expect((await fakePiRun(project.id))[0]).toBe(project.path);
  expect(await (await post(pane, {})).json()).toMatchObject({ sessionId: first.sessionId });
  // It is not one of the project's own tabs.
  const windows = await fetch(`${url}/api/projects/${project.id}/terminal/windows`);
  expect(await windows.json()).toEqual([]);

  const archive = (): Promise<Response> =>
    patch(`/api/projects/${project.id}`, { revision: project.revision, archived: true });
  const refused = await archive();
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { readonly error: string }).error).toContain("orchestrator is running");
  const stopped = await fetch(`${url}${pane}`, { method: "DELETE" });
  expect(await stopped.json()).toMatchObject({ running: false });
  expect((await archive()).status).toBe(200);
}, 60_000);
