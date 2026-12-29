/** Azure DevOps through an `az` that answers what the test says: a change's pipelines, and what is
 * deployed where. */
import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { pidAlive } from "@corvi/test-support/temp";
import { waitFor } from "@corvi/test-support/wait";
import type { Answer } from "../src/api.ts";
import { scripted, standIn } from "../src/programs.ts";
import { git, repositoryWithRemote } from "../src/repositories.ts";
import { suite } from "../src/suite.ts";

const ORGANIZATION = "https://dev.azure.com/acme";
const corvi = suite("suite-azure", {
  config: {
    extensions: ["azure-devops", "github"],
    extensionSettings: { "azure-devops": { organization: ORGANIZATION, project: "Shop" } },
  },
});
const { api } = corvi;
const az = scripted(() => corvi.root(), "az");
const gh = scripted(() => corvi.root(), "gh");

const DEPLOY = { id: 7, name: "deploy-web", path: "\\" };
const BUILD = { id: 3, name: "build-web", path: "\\" };
const TARGET = { organization: ORGANIZATION, project: "Shop", pipelineId: DEPLOY.id };
const query = new URLSearchParams({ ...TARGET, pipelineId: String(DEPLOY.id) }).toString();

const run = (
  id: number,
  version: string,
  environment: string,
  result: string | null = "succeeded",
): object => ({
  id,
  buildNumber: `run-${id}`,
  status: result === null ? "inProgress" : "completed",
  result,
  sourceBranch: "refs/heads/main",
  startTime: "2026-09-01T09:00:00Z",
  finishTime: result === null ? null : "2026-09-01T09:10:00Z",
  definition: { id: DEPLOY.id, name: DEPLOY.name },
  templateParameters: { environment, dockerTag: version },
});
const deployed = (...runs: object[]): Promise<void> =>
  az.answers("pipelines runs list --pipeline-ids 7", { out: runs });
const started = async (): Promise<string[]> =>
  (await az.calls()).filter((call) => call.startsWith("pipelines run --id"));

beforeAll(async () => {
  await az.answers("pipelines list", { out: [DEPLOY, BUILD] });
  await az.answers("pipelines show --id 7", {
    out: { id: 7, repository: { name: "acme/deploy", defaultBranch: "refs/heads/main" } },
  });
  await az.answers("pipelines show --id 3", {
    out: { id: 3, repository: { name: "acme/web", defaultBranch: "refs/heads/main" } },
  });
  await az.answers("pipelines runs list", { out: [] });
  await az.answers("devops invoke", { out: { value: [], logs: [] } });
  await az.answers("pipelines run --id 7", { out: { id: 99 } });
  await gh.answers("api repos/acme/deploy/branches", { out: "main\nnew-way\n" });
  await gh.answers("pr list", { out: [] });
});

test("the services are the pipelines that deploy, with the environments in order", async () => {
  const answer = (await api.get("/api/ext/azure-devops/services?refresh=1")).body;
  expect(answer.services).toEqual([
    { name: "web", pipeline: { id: 7, name: "deploy-web" }, build: { id: 3, name: "build-web" } },
  ]);
  expect(answer.environments).toEqual(["accept", "production"]);
  expect(answer.target).toEqual({ organization: ORGANIZATION, project: "Shop" });
});

test("each environment has what was deployed to it last", async () => {
  await deployed(run(3, "v3", "accept", null), run(2, "v2", "accept"), run(1, "v1", "production"));
  const answer = (await api.get(`/api/ext/azure-devops/services/web/deployments?refresh=1&${query}`)).body;
  const by = Object.fromEntries(
    answer.environments.map((one: { environment: string }) => [one.environment, one]),
  );
  expect(by.accept).toMatchObject({ version: "v3", state: "pending" });
  expect(by.production).toMatchObject({ version: "v1", state: "ok" });
  expect((await api.get("/api/ext/azure-devops/services/web/deployments")).status).toBe(400);
});

test("production gets only what acceptance holds, whatever was read before", async () => {
  await deployed(run(2, "v2", "accept"), run(1, "v1", "production"));
  const deploy = (body: object): Promise<Answer> =>
    api.post("/api/ext/azure-devops/services/web/deploy", { target: TARGET, ...body });
  expect((await deploy({ version: "v1", environment: "production" })).status).toBe(400);
  expect((await deploy({ version: "v2", environment: "elsewhere" })).status).toBe(400);
  expect((await deploy({ version: "v2" })).status).toBe(400);
  // The page was read from another pipeline than there is now.
  const other = { ...TARGET, pipelineId: 8 };
  expect((await deploy({ version: "v2", environment: "production", target: other })).status).toBe(409);
  // Acceptance has something else by now, and the version that is asked for failed there.
  await deployed(run(4, "v2", "accept", "failed"), run(2, "v2", "accept"));
  expect((await deploy({ version: "v2", environment: "production" })).status).toBe(400);
  await az.answers("pipelines runs list --pipeline-ids 7", { err: "login expired", code: 1 });
  expect((await deploy({ version: "v2", environment: "production" })).status).toBe(400);
  expect(await started()).toEqual([]);

  await deployed(run(2, "v2", "accept"));
  const done = await deploy({ version: "v2", environment: "production", branch: "new-way" });
  expect(done.body.runId).toBe(99);
  expect(await started()).toHaveLength(1);
  const [call = ""] = await started();
  expect(call).toContain("--branch new-way --parameters dockerTag=v2 environment=production");
  expect(call).toContain(`--organization ${ORGANIZATION} --project Shop`);
});

test("the dialog has the versions and the branches a deploy can be run from", async () => {
  const branches = (await api.get(`/api/ext/azure-devops/services/web/pipeline-branches?${query}`)).body;
  expect(branches).toEqual({ branches: ["main", "new-way"], default: "main" });
  expect((await api.get(`/api/ext/azure-devops/services/web/versions?refresh=1&${query}`)).status).toBe(200);
  expect((await api.get(`/api/ext/azure-devops/services/web/main-build?${query}`)).status).toBe(200);
});

test("a change's card has the pipelines that build its repository, on its branch", async () => {
  const shop = await repositoryWithRemote(corvi.root(), "web");
  await az.answers("devops invoke --area build --resource definitions", {
    out: { value: [BUILD] },
  });
  await az.answers("pipelines runs list --branch refs/heads/AZ-1", {
    out: [
      {
        ...run(50, "x", "accept", "failed"),
        definition: { id: 3, name: "build-web" },
        sourceBranch: "refs/heads/AZ-1",
      },
    ],
  });
  await api.post("/api/changes", {
    id: "AZ-1",
    checkouts: [{ path: shop, location: "new", branch: { kind: "change" } }],
  });
  await git(join(corvi.root(), "changes", "AZ-1", "web"), "push", "--quiet", "-u", "origin", "AZ-1");
  const items = await api.get(`/api/changes/AZ-1/cards/azure-devops/items?path=${encodeURIComponent(shop)}`);
  expect(items.text).toContain("build-web");
  expect(items.text).toContain("run-50");
});

test("an az that fails is told, and is not an empty project", async () => {
  await az.answers("pipelines list", { err: "ERROR: Please run 'az login'", code: 1 });
  const answer = (await api.get("/api/ext/azure-devops/services?refresh=1")).body;
  expect(answer.error).toContain("az login");
});

test("az does not go looking for an extension that is not installed", async () => {
  await standIn(corvi.root(), "az", `echo "looks: $AZURE_EXTENSION_USE_DYNAMIC_INSTALL" >&2; exit 1`);
  const answer = (await api.get("/api/ext/azure-devops/services?refresh=1")).body;
  expect(answer.error).toContain("looks: no");
});

test("a server that stops does not wait for what az only reads", async () => {
  const read = "devops-was-asked";
  await standIn(corvi.root(), "az", `echo $$ > "${corvi.root()}/${read}"; sleep 30 & wait; echo '[]'`);
  const asked = api.get("/api/ext/azure-devops/services?refresh=1").catch(() => undefined);
  await waitFor("the question", async () => existsSync(join(corvi.root(), read)));
  const pid = Number(await corvi.file(read));
  const began = performance.now();
  expect(await corvi.server().stop()).toBe(0);
  expect(performance.now() - began).toBeLessThan(3_000);
  expect(pidAlive(pid)).toBe(false);
  await asked;
  await corvi.restart();
}, 30_000);

test("a server that stops waits for what az changes", async () => {
  await az.answers("pipelines list", { out: [DEPLOY, BUILD] });
  await az.answers("pipelines run --id 7", { out: { id: 99 } });
  await deployed(run(2, "v2", "accept"));
  const bin = join(corvi.root(), "bin");
  await rename(join(bin, "az"), join(bin, "az-that-answers"));
  const slow = `case "$*" in "pipelines run --id"*) echo > "${corvi.root()}/began"; sleep 1; echo > "${corvi.root()}/ended";; esac`;
  await standIn(corvi.root(), "az", `${slow}\nexec "${bin}/az-that-answers" "$@"`);
  const deploy = api
    .post("/api/ext/azure-devops/services/web/deploy", {
      target: TARGET,
      version: "v2",
      environment: "production",
    })
    .catch(() => undefined);
  await waitFor("the deploy", async () => existsSync(join(corvi.root(), "began")));
  expect(await corvi.server().stop()).toBe(0);
  expect(existsSync(join(corvi.root(), "ended"))).toBe(true);
  await deploy;
  await corvi.restart();
}, 30_000);
