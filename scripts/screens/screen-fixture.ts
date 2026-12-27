/**
 * What the pictures of `bun run screens` are of: a small instance with one change at work, one idea and
 * the files the configuration surfaces open, the same on every run.
 *
 * A git repository, its commit pinned (dates and identity) so the hash the change shows is the
 * same every time, and two changes created through the API whose dates are then fixed to the
 * instant the page's frozen clock is about. The prompts, harnesses and profiles are files written
 * beside that config before the server starts. Azure DevOps's page, the two dashboard cards
 * whose rows need a login and the overview card's server-computed facts row are answered on the
 * page (`stubFixtureServices`), so no picture is a report of this machine's CLI or its `gh`/`az`
 * — those answers belong to this walk, not to the capture, because a live walk must never
 * photograph stub data.
 *
 * An entry of the catalog (`screen-catalog.ts`) that opens a file needs it here: `bun run screens
 * --check` fails on one that is missing.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BrowserContext, Route } from "playwright";
import { createChange } from "../create-change.ts";
import { CHANGE, IDEA } from "./screen-catalog.ts";

/** The instant every relative time on the page is measured from: a settled Friday afternoon, so
 * `3h ago` and a progress bar's elapsed time read the same on every run. */
export const NOW = new Date("2026-11-20T12:00:00.000Z");

/** The dates the fixture's changes carry, written over the ones the API stamps at creation. */
const ACTIVE_CREATED = "2026-11-20T09:00:00.000Z";
const ACTIVE_STARTED = "2026-11-20T09:05:00.000Z";
const IDEA_CREATED = "2026-11-20T10:30:00.000Z";

/** The fixture's git identity and commit date: a commit's hash is in the change's title row and
 * in its roster of repositories, so a wall-clock timestamp would change the picture. */
const GIT_DATE = "2026-11-20T09:00:00 +0000";
const GIT_NAME = "Corvi fixture";
const GIT_EMAIL = "fixture@corvi.test";

/** Where a fixture is: its folder, and the paths in it the server is given. Absolute, because the server
 * refuses a relative root and the config file records these paths. */
export type Fixture = {
  readonly dir: string;
  readonly changes: string;
  readonly archive: string;
  readonly config: string;
};

export const fixtureIn = (dir: string): Fixture => ({
  dir,
  changes: join(dir, "changes"),
  archive: join(dir, "changes-archive"),
  config: join(dir, "config.json"),
});

/** What the fixture's project says it is about. */
const PROJECT_ABOUT = `# The interface

How the pages look and what they have in common.

- Every page is captured in every theme before a release.
- What was tried and dropped is in \`notes/\`.
`;

/** The services the Azure DevOps page draws, in the shapes its own routes answer with: the list,
 * then each row's environments and newest main build. One settled environment behind main's
 * newest build and one deploy in flight, so the picture has a table with rows, a progress bar and
 * a "New" label rather than an unconfigured hint. */
const AZURE_SERVICES = {
  services: [
    {
      name: "example-api",
      pipeline: { id: 1, name: "deploy-example-api" },
      build: { id: 2, name: "build-example-api" },
    },
    {
      name: "example-service",
      pipeline: { id: 3, name: "deploy-example-service" },
      build: { id: 4, name: "build-example-service" },
    },
  ],
  environments: ["accept", "production"],
};

const AZURE_DEPLOYMENTS: Record<string, unknown> = {
  "example-api": {
    environments: [
      {
        environment: "accept",
        version: "20261120.7",
        at: "2026-11-20T11:57:00.000Z",
        state: "pending",
        detail: "deploying 20261120.7",
        url: "https://dev.azure.com/example/proj/_build/results?buildId=9",
        expectedMs: 10 * 60_000,
      },
      {
        environment: "production",
        version: "20261119.3",
        at: "2026-11-19T15:20:00.000Z",
        state: "ok",
        detail: "a day ago",
      },
    ],
  },
  "example-service": {
    environments: [
      {
        environment: "accept",
        version: "20261120.6",
        at: "2026-11-20T08:10:00.000Z",
        state: "ok",
        detail: "3h ago",
        url: "https://dev.azure.com/example/proj/_build/results?buildId=7",
      },
      {
        environment: "production",
        version: "20261120.6",
        at: "2026-11-20T07:40:00.000Z",
        state: "ok",
        detail: "4h ago",
      },
    ],
  },
};

const AZURE_MAIN_BUILDS: Record<string, unknown> = {
  "example-api": {
    newest: { runId: 8, version: "20261120.7", branch: "main", finishedAt: "2026-11-20T11:50:00.000Z" },
    known: [],
  },
  "example-service": {
    newest: { runId: 6, version: "20261120.6", branch: "main", finishedAt: "2026-11-20T08:00:00.000Z" },
    known: [],
  },
};

/** The dashboard's GitHub rows for one repository: a pull request that is green, answered on the
 * page because the card's own read needs `gh` and a login this machine may not have. */
const GITHUB_CARD = {
  items: [
    {
      label: "example-api",
      state: "ok",
      children: [
        {
          label: "#128 Add the media queries",
          detail: "approved · checks 14/14",
          state: "ok",
          url: "https://github.com/example/example-api/pull/128",
          children: [
            { label: "build", detail: "2m10s", state: "ok" },
            { label: "test (linux)", detail: "5m02s", state: "ok" },
            { label: "test (macos)", detail: "4m48s", state: "ok" },
          ],
        },
      ],
    },
  ],
};

/** The dashboard's Azure DevOps rows for one repository, for the same reason: the card reads
 * pipelines through `az`. */
const AZURE_CARD = {
  items: [
    {
      label: "example-api",
      state: "ok",
      children: [
        {
          label: "build-example-api",
          detail: "20261120.7 · 4m 12s",
          state: "ok",
          url: "https://dev.azure.com/example/proj/_build/results?buildId=8",
        },
        {
          label: "deploy-example-api",
          detail: "20261120.7 · 1m 40s",
          state: "ok",
          url: "https://dev.azure.com/example/proj/_build/results?buildId=9",
        },
      ],
    },
  ],
};

/** The overview card's facts row. Its content is computed server-side from this machine's `gh`
 * and `az` (`apps/server/src/dashboard/server/summary.ts`), so without this the row would be a
 * report of the machine and the moment rather than of the branch — the difference a comparison
 * must not show. The fixture answers it like the two dashboard cards: fixed text, both passes. */
const CHANGE_SUMMARY = {
  facts: [
    { id: "terminals", label: "terminals idle", state: "none" },
    { id: "github", label: "1 pull request · checks green", state: "ok" },
    { id: "azure-devops", label: "2 pipelines · 1 deploying", state: "ok" },
  ],
  state: "ok",
};

/** The fixture's answers to the reads that need a login or a tool this machine may not have:
 * Azure DevOps's deployments table, the dashboard's two cards and the overview card's facts row
 * (whose contributors run `gh` and `az` server-side). They are this walk's, given to the capture
 * as its `stub` — a live walk passes nothing, so `bun run shot` shows the instance's own answers
 * rather than these. */
export const stubFixtureServices = async (context: BrowserContext): Promise<void> => {
  const answer =
    (json: unknown) =>
    (route: Route): Promise<void> =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
  await context.route("**/api/ext/azure-devops/services*", answer(AZURE_SERVICES));
  // One row's reads, by the service the path names.
  const perService =
    (answers: Record<string, unknown>) =>
    (route: Route): Promise<void> =>
      answer(answers[/\/services\/([^/]+)\//.exec(new URL(route.request().url()).pathname)?.[1] ?? ""])(
        route,
      );
  await context.route("**/api/ext/azure-devops/services/*/deployments*", perService(AZURE_DEPLOYMENTS));
  await context.route("**/api/ext/azure-devops/services/*/main-build*", perService(AZURE_MAIN_BUILDS));
  await context.route("**/api/changes/*/cards/github/items*", answer(GITHUB_CARD));
  await context.route("**/api/changes/*/cards/azure-devops/items*", answer(AZURE_CARD));
  await context.route("**/api/changes/*/summary*", answer(CHANGE_SUMMARY));
};

/** A file the fixture writes before the server reads it, with its directory made on the way. */
const writeFixtureFile = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};

/** One git command in the fixture, with the identity and the dates pinned: the same tree and the
 * same commit every run, so the hash the page shows does not move. */
const git = async (args: readonly string[], cwd?: string): Promise<void> => {
  const code = await Bun.spawn(
    ["git", "-c", `user.name=${GIT_NAME}`, "-c", `user.email=${GIT_EMAIL}`, ...args],
    {
      ...(cwd === undefined ? {} : { cwd }),
      env: { ...process.env, GIT_AUTHOR_DATE: GIT_DATE, GIT_COMMITTER_DATE: GIT_DATE },
      stdout: "ignore",
      stderr: "ignore",
    },
  ).exited;
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed with ${code}`);
};

/** The plan text the change's page shows: a document, so the editor is the thing on screen rather
 * than its placeholder. */
const PLAN = `# Screenshot every page

The stylesheet is shared by every surface, and nothing in the suite says which of them moved when
it changes.

## What it does

- one list of surfaces, written down
- a capture with a frozen clock and a fixture
- a comparison of two revisions, read as pictures

## What it is not

A merge gate, and not a baseline: a person reads the gallery and decides.
`;

/** The fixture: a repository with one commit and a GitHub-looking origin, the workspace's prompts,
 * harnesses and profiles, a directory no change owns, and the two changes the pages are about. */
export const makeFixture = async (fixture: Fixture, url: string): Promise<void> => {
  const repo = join(fixture.dir, "example-api");
  await git(["init", "-b", "main", repo]);
  await writeFixtureFile(join(repo, "README.md"), "example-api\n");
  await writeFixtureFile(join(repo, "src", "server.ts"), "export const start = (): string => 'listening';\n");
  await git(["add", "."], repo);
  await git(["commit", "-m", "init"], repo);

  // The default workspace's files the Configuration view lists, by their types' names. Each is the
  // smallest file that parses, so an editor has something to open.
  const configDir = join(dirname(fixture.config), "workspaces", "default");
  await writeFixtureFile(
    join(configDir, "prompts", "sharpen-plan.prompt.md"),
    "---\nlabel: Sharpen the plan\ntarget: agent\nstart: pi\n---\n" +
      "Read {plan} for {id} and ask the three questions that would change it most.\n",
  );
  await writeFixtureFile(
    join(configDir, "prompts", "summarise-changes.prompt.md"),
    "---\nlabel: Summarise the local changes\ntarget: active\n---\n" +
      "Say in a paragraph what changed in {id}, and what it is for.\n",
  );
  await writeFixtureFile(
    join(configDir, "harnesses", "review.harness.md"),
    "---\nlabel: Review pane\nharness: pi\neffort: high\n---\n" +
      "Read the change's plan before you answer, and name the file you are talking about.\n",
  );
  await writeFixtureFile(
    join(configDir, "harnesses", "quick.harness.md"),
    "---\nlabel: Quick answers\nharness: pi\n---\nShort answers, no preamble.\n",
  );
  await writeFixtureFile(
    join(configDir, "subagents", "reviewer.subagent.md"),
    "---\nlabel: Reviewer\nharness: pi\neffort: high\n---\nReview {plan} for {id}: correctness first, then tests.\n",
  );
  await writeFixtureFile(
    join(configDir, "workflow-templates", "daily.workflow.yaml"),
    "label: Daily\nsteps:\n  - { id: plan, step: plan }\n  - { id: implement, step: implement }\nedges:\n  - { from: plan, to: implement }\n",
  );
  await writeFixtureFile(
    join(configDir, "principles", "simplicity.principle.md"),
    "---\nsummary: Simpler systems are easier to change.\npriority: 1\ncontext: A small team.\n---\nOne clean way in place of four.\n",
  );
  await writeFixtureFile(
    join(configDir, "principles", "decisions", "plain-files.decision.md"),
    "---\nsummary: Everything is a file you can read.\nfrom:\n  - id: simplicity\n    because: A file needs no tool to inspect.\ncontext: One machine, one user.\n---\nNo database to look after.\n",
  );
  await writeFixtureFile(
    join(configDir, "subagents", "explorer.subagent.md"),
    "---\nlabel: Explorer\nharness: pi\n---\nFind where {title} is implemented, and say which files matter.\n",
  );

  // A directory in the changes root that no change owns: what the Leftovers page exists for.
  await writeFixtureFile(join(fixture.changes, "example-api-2f4c", "target", "build.log"), "built\n");
  await writeFixtureFile(join(fixture.changes, "example-api-2f4c", "notes.txt"), "a scratch note\n");

  // A project the change belongs to, about the same repository.
  const made = await fetch(`${url}/api/projects`, {
    method: "POST",
    body: JSON.stringify({ title: "The interface", repositories: [repo], about: PROJECT_ABOUT }),
  });
  if (!made.ok) throw new Error(`creating the project failed: ${made.status} ${await made.text()}`);
  const { id: project, path: projectFolder } = (await made.json()) as { id: string; path: string };
  // Turned off: when one runs next is another day in every capture, and this one never starts anything.
  await writeFixtureFile(
    join(projectFolder, "update-dependencies.schedule.md"),
    "---\ntitle: Update dependencies\ncron: 0 9 * * 1\nenabled: false\n---\nUpdate every dependency.\n",
  );

  await createChange(url, {
    id: CHANGE,
    project,
    title: "Screenshot every page",
    branch: `${CHANGE}-x`,
    checkouts: [{ path: repo, location: "new", branch: { kind: "change" } }],
    // The built-in workflow, so the Workflow tab, the step button and the sidebar badge have
    // something to show.
    workflow: "feature",
  });
  await createChange(url, { id: IDEA, title: "A visual check for the whole interface", state: "Ideation" });

  // A GitHub-looking origin, added once the change exists: provisioning would otherwise reach for
  // the network to fetch it, and the fixture has to work offline. The worktrees share it.
  await git(["remote", "add", "origin", "git@github.com:example/example-api.git"], repo);

  // One uncommitted edit in the change's worktree, so its local-changes pane shows a file, a
  // diff and a commit button rather than a clean tree.
  await writeFixtureFile(
    join(fixture.changes, CHANGE, "example-api", "README.md"),
    "example-api\n\nThe screenshot fixture changed this file to have something to review.\n",
  );

  // The plan is a document the change carries, written through its own route.
  const plan = await fetch(`${url}/api/changes/${encodeURIComponent(CHANGE)}/plan`, {
    method: "PUT",
    body: JSON.stringify({ text: PLAN }),
  });
  if (!plan.ok) throw new Error(`writing the plan failed: ${plan.status} ${await plan.text()}`);

  // The change's agent asks through Corvi: its workflow says so, and two questions are there to
  // answer: one still open, one the user answered in their own words.
  const changePath = `${url}/api/changes/${encodeURIComponent(CHANGE)}`;
  const send = async (what: string, path: string, method: string, body: unknown): Promise<void> => {
    const response = await fetch(`${changePath}${path}`, { method, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${what} failed: ${response.status} ${await response.text()}`);
  };
  const workflow = (await (await fetch(`${changePath}/workflow`)).json()) as { text: string };
  await send("setting the workflow's questions", "/workflow", "PUT", {
    text: `questions: corvi\n${workflow.text}`,
  });
  await send("asking the questions", "/questions", "POST", {
    questions: [
      {
        question: "Which surfaces should the capture walk cover first?",
        header: "Scope",
        options: [
          {
            label: "Every page",
            description: "The whole catalog on each run: slower, and nothing is missed.",
            recommended: true,
          },
          { label: "Changed pages only", description: "Faster, but a shared stylesheet can slip through." },
        ],
      },
      {
        question: "Where should the pictures be written?",
        header: "Output",
        options: [
          { label: "shots/screens", description: "Beside the fixture, ignored by git.", recommended: true },
          { label: "The system temp directory", description: "Gone after a reboot." },
        ],
      },
    ],
  });
  await send("answering a question", "/questions/answers", "POST", {
    answers: [{ id: 2, kind: "text", text: "shots/screens, with one directory per theme" }],
  });

  // The API stamps creation with the wall clock; the page renders ages against a frozen one, so
  // the record is given the dates the pictures are about.
  const redate = async (id: string, createdAt: string, startedAt?: string): Promise<void> => {
    const path = join(fixture.changes, id, "change.json");
    const record = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    record["createdAt"] = createdAt;
    if (startedAt !== undefined) record["startedAt"] = startedAt;
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  };
  await redate(CHANGE, ACTIVE_CREATED, ACTIVE_STARTED);
  await redate(IDEA, IDEA_CREATED);
};
