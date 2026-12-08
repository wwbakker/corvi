import { afterEach, beforeEach, expect, test } from "bun:test";
import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { runtimeCache } from "../src/capabilities/runtime.ts";
import { runtimeConfig, reloadConfigSync } from "../src/workspace/server/index.ts";
import azureDevops from "@corvi/azure-devops";
import {
  acceptedVersions,
  deploy,
  mainBuild,
  pipelineBranches,
  versionsFor,
  serviceDeployments,
  serviceList,
  type Run,
} from "@corvi/azure-devops/server";
import { deploySettingsOf } from "@corvi/azure-devops/deploySettings";
import {
  AZ_CONFIGURED,
  fakeShell,
  runWithShell,
  runWithShellEither,
  runWithShellWithTestClock,
  withRuntimeConfig,
  type FakeShell,
} from "./helpers.ts";
import {
  autoDeployedApp,
  comparedWithMain,
  type Deployed,
  type DeployTarget,
  type MainBuildResponse,
} from "@corvi/contracts/integrations/azure-devops";
import type { Az } from "@corvi/azure-devops/azure";

// `acceptedVersions` is pure and synchronous on purpose: the one thing that would otherwise need
// `az` — the expected duration — is computed by the caller and handed in, so every case here
// runs on plain arrays, no CLI in reach and nothing to mock.
// The last test answers through the live config, so the file and the cache are restored after
// every test: one file's answers must never leak into another's.
beforeEach(() => runtimeCache().clear());
afterEach(() => {
  runtimeConfig().extensionSettings = undefined;
  reloadConfigSync();
  runtimeCache().clear();
});
const az: Az = { key: "test", args: [], organization: "org", project: "proj" };
/** What the page read `example-service` from, with `az` configured as `AZ_CONFIGURED` says. */
const TARGET: DeployTarget = { organization: "https://dev.azure.com/org", project: "proj", pipelineId: 7 };

const run = (
  id: number,
  version: string,
  environment = "accept",
  status = "completed",
  result: string | null = "succeeded",
): Run => ({
  id,
  buildNumber: `run-${id}`,
  status,
  result,
  sourceBranch: "refs/heads/main",
  startTime: "2026-09-01T09:00:00Z",
  finishTime: status === "completed" ? "2026-09-01T09:10:00Z" : null,
  templateParameters: { environment, imageTag: version },
});

test("the extension declares the settings the settings page renders", () => {
  // Organisation and project are declared once and rendered at both scopes: the global level
  // and every workspace's overrides of it, along with the deployment conventions.
  expect(azureDevops.settings?.map((f) => f.key)).toEqual([
    "organization",
    "project",
    "pipeline",
    "versionParameter",
    "environmentParameter",
    "environments",
  ]);
});

test("*-app deploys are read from the deploy run's own parameters, newest first", () => {
  const runs = [run(1, "v1"), run(3, "v3"), run(2, "v2")];
  const entries = acceptedVersions(runs, az, deploySettingsOf(undefined), undefined, 5);
  expect(entries.map((e) => e.version)).toEqual(["v3", "v2", "v1"]);
  // Where it already is: the one environment this lookup ever sees is the one it filtered to.
  expect(entries[0]).toMatchObject({ deployedTo: ["accept"], running: false });
  expect(entries[0]!.url).toBe("org/proj/_build/results?buildId=3");
});

test("a version is listed once even when several runs produced it", () => {
  const entries = acceptedVersions(
    [run(2, "v1"), run(1, "v1")],
    az,
    deploySettingsOf(undefined),
    undefined,
    5,
  );
  expect(entries).toHaveLength(1);
  // The newest of the repeats wins, not the oldest.
  expect(entries[0]!.runId).toBe(2);
});

test("howMany caps the list, same as the build-scraped path", () => {
  const runs = [run(3, "v3"), run(2, "v2"), run(1, "v1")];
  expect(acceptedVersions(runs, az, deploySettingsOf(undefined), undefined, 2).map((e) => e.version)).toEqual(
    ["v3", "v2"],
  );
});

test("a run to another environment is not mistaken for an accept deploy", () => {
  const entries = acceptedVersions(
    [run(1, "v1", "production")],
    az,
    deploySettingsOf(undefined),
    undefined,
    5,
  );
  expect(entries).toEqual([]);
});

test("a run without a recognisable version is skipped, not shown as blank", () => {
  const nothingToGoOn: Run = {
    ...run(1, "unused"),
    templateParameters: { environment: "accept", a: "1", b: "2" },
  };
  expect(acceptedVersions([nothingToGoOn], az, deploySettingsOf(undefined), undefined, 5)).toEqual([]);
});

test("a still-deploying run shows its real version and a progress bar, not a placeholder", () => {
  const deploying = run(4, "v4", "accept", "inProgress", null);
  const entries = acceptedVersions(
    [deploying, run(3, "v3")],
    az,
    deploySettingsOf(undefined),
    12 * 60_000,
    5,
  );
  const found = entries.find((e) => e.version === "v4");
  expect(found).toMatchObject({
    running: true,
    startedAt: "2026-09-01T09:00:00Z",
    expectedMs: 12 * 60_000,
  });
  // Finished entries do not carry the expected duration of somebody else's run.
  expect(entries.find((e) => e.version === "v3")).toMatchObject({
    running: false,
    expectedMs: undefined,
  });
});

test("the *-app suffix is the whole rule, and it is shared with the page that hides the button", () => {
  expect(autoDeployedApp("example-app")).toBe(true);
  expect(autoDeployedApp("example-legacy-app")).toBe(true);
  expect(autoDeployedApp("example-service")).toBe(false);
});

test("versions for a service whose deploy pipeline is gone since the page listed it are refused", async () => {
  // Offering nothing would read as "never built"; the page's row is out of date, and says so.
  const shell = deployShell();
  const refused = await runWithShellEither(
    shell,
    versionsFor("example-gone-app", false, { ...TARGET, pipelineId: 11 }),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toBe(
    "the deploy pipeline is gone now, not the 11 this page showed — reload the page",
  );
});

/** One command's scripted answer: stdout, or a result that can also fail. */
type Scripted = string | Partial<{ code: number; stdout: string; stderr: string }>;

/**
 * What a deploy of `example-service` takes for granted: `az` configured, the project's pipelines,
 * no deploy runs yet (so the version parameter is the configured one), and a queued run. The extra
 * answers a test needs — a run holding a version, a failing branch listing — come from `extra`.
 */
const deployShell = (extra: (line: string) => Scripted | undefined = (): undefined => undefined): FakeShell =>
  fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return AZ_CONFIGURED;
    if (line.startsWith("az pipelines list")) {
      return JSON.stringify([
        { id: 7, name: "deploy-example-service", path: "\\example-service" },
        { id: 8, name: "build-example-service", path: "\\example-service" },
      ]);
    }
    if (line.startsWith("az pipelines runs list")) return "[]";
    if (line.startsWith("az pipelines run")) return JSON.stringify({ id: 42 });
    return extra(line);
  });

const deployCommand = (calls: { cmd: readonly string[] }[]): string | undefined =>
  calls.map((c) => c.cmd.join(" ")).find((line) => line.startsWith("az pipelines run "));

test("a deploy runs the pipeline's default branch unless one is named", async () => {
  const plain = deployShell();
  await runWithShell(plain, deploy("example-service", "v1", "accept", undefined, TARGET));
  // No `--branch` at all, not `--branch` with an empty value: az would look for a branch called "".
  expect(deployCommand(plain.calls)).not.toContain("--branch");
  expect(deployCommand(plain.calls)).toContain("--parameters dockerTag=v1 environment=accept");

  const named = deployShell();
  await runWithShell(named, deploy("example-service", "v1", "accept", "SBS-1527-try-upload", TARGET));
  expect(deployCommand(named.calls)).toContain("--branch SBS-1527-try-upload");
  // The parameters are the same run either way: the branch chooses which YAML deploys them.
  expect(deployCommand(named.calls)).toContain("--parameters dockerTag=v1 environment=accept");
});

test("a blank pipeline version is the default, not a branch called nothing", async () => {
  const shell = deployShell();
  await runWithShell(shell, deploy("example-service", "v1", "accept", "   ", TARGET));
  expect(deployCommand(shell.calls)).not.toContain("--branch");
});

test("the promotion gate refuses before it reaches az, whatever the pipeline version", async () => {
  const shell = deployShell();
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v9", "production", "SBS-1527-try-upload", TARGET),
  );
  expect(refused._tag).toBe("Failure");
  // Nothing was started: the gate is about what accept holds, and accept holds nothing here.
  expect(deployCommand(shell.calls)).toBeUndefined();
});

/** A deploy shell whose deploy runs are whatever `deployed.runs` holds when asked. */
const promotionShell = (deployed: { runs: Scripted }): FakeShell =>
  fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return AZ_CONFIGURED;
    if (line.startsWith("az pipelines list")) {
      return JSON.stringify([{ id: 7, name: "deploy-example-service", path: "\\example-service" }]);
    }
    if (line.startsWith("az pipelines runs list")) return deployed.runs;
    if (line.startsWith("az pipelines run ")) return JSON.stringify({ id: 42 });
    return undefined;
  });

test("the promotion gate decides on what accept holds now, not on what the page cached", async () => {
  const deployed: { runs: Scripted } = { runs: JSON.stringify([run(1, "v1")]) };
  const shell = promotionShell(deployed);
  // The page has read accept holding v1, and cached it.
  await runWithShell(shell, serviceDeployments("example-service", false, TARGET));
  // Since then somebody deployed v2 to accept.
  deployed.runs = JSON.stringify([run(2, "v2"), run(1, "v1")]);
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v1", "production", undefined, TARGET),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toContain("v1 is not on accept (v2 is");
  expect(deployCommand(shell.calls)).toBeUndefined();
});

test("a deploy whose runs cannot be read now is refused, whatever the cache holds", async () => {
  const deployed: { runs: Scripted } = { runs: JSON.stringify([run(1, "v1")]) };
  const shell = promotionShell(deployed);
  await runWithShell(shell, serviceDeployments("example-service", false, TARGET));
  deployed.runs = { code: 1, stderr: "ERROR: please run az login" };
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v1", "production", undefined, TARGET),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toBe(
    "example-service: could not read what deploy-example-service deployed where, so nothing was deployed — az pipelines runs list failed: ERROR: please run az login",
  );
  expect(deployCommand(shell.calls)).toBeUndefined();
});

test("a row whose runs cannot be read says so, once, rather than showing never deployed", async () => {
  const deployed: { runs: Scripted } = { runs: { code: 1, stderr: "ERROR: please run az login" } };
  const shell = promotionShell(deployed);
  const cold = await runWithShellEither(shell, serviceDeployments("example-service", true, TARGET));
  expect(Result.isFailure(cold) && cold.failure.message).toBe(
    "az pipelines runs list failed: ERROR: please run az login",
  );
  // One CLI call for the live read, not a second one to fill an empty cache with the same failure.
  expect(shell.calls.filter((c) => c.cmd.join(" ").startsWith("az pipelines runs list"))).toHaveLength(1);
});

test("a live row read that fails keeps showing what the cache held", async () => {
  const deployed: { runs: Scripted } = { runs: JSON.stringify([run(1, "v1")]) };
  const shell = promotionShell(deployed);
  await runWithShell(shell, serviceDeployments("example-service", false, TARGET));
  deployed.runs = { code: 1, stderr: "ERROR: please run az login" };
  const row = await runWithShell(shell, serviceDeployments("example-service", true, TARGET));
  expect(row.environments.map((e) => [e.environment, e.version])).toEqual([
    ["accept", "v1"],
    ["production", undefined],
  ]);
});

/** `az` configured as `cli.configured` says when asked, with `example-service`'s deploy pipeline
 * listed as `pipeline.id`. */
const targetShell = (cli: { configured: string }, pipeline: { id: number }): FakeShell =>
  fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return cli.configured;
    if (line.startsWith("az pipelines list")) {
      return JSON.stringify([{ id: pipeline.id, name: "deploy-example-service", path: "\\example-service" }]);
    }
    if (line.startsWith("az pipelines runs list")) return "[]";
    if (line.startsWith("az pipelines run ")) return JSON.stringify({ id: 42 });
    return undefined;
  });

test("a deploy is refused when az devops configure now names another project than the page showed", async () => {
  const cli = { configured: AZ_CONFIGURED };
  const shell = targetShell(cli, { id: 7 });
  const page = await runWithShell(shell, serviceList(false));
  expect(page.target).toEqual({ organization: "https://dev.azure.com/org", project: "proj" });
  cli.configured = "organization = https://dev.azure.com/org\nproject = other\n";
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v1", "accept", undefined, { ...page.target!, pipelineId: 7 }),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toBe(
    "Azure DevOps is now https://dev.azure.com/org other, not the https://dev.azure.com/org proj this page showed — reload the page",
  );
  expect(deployCommand(shell.calls)).toBeUndefined();
});

test("the reads a deploy is chosen from answer only for the target the page listed the service from", async () => {
  // The page and the dialog listed the service from one project; Azure DevOps now means another.
  // Its versions, deployments, main build and branches must not become choices for the first.
  const shell = buildShell({ versions: { 1: "20260901.1" }, mainRuns: [1], defaultBranch: "main" });
  const elsewhere: DeployTarget = { ...TARGET, project: "elsewhere" };
  const refusal =
    "Azure DevOps is now https://dev.azure.com/org proj, not the https://dev.azure.com/org elsewhere this page showed — reload the page";
  const refusedWith = async <A, E extends { message: string }, R>(
    read: Effect.Effect<A, E, R>,
  ): Promise<string | undefined> => {
    const result = await runWithShellEither(shell, read);
    return Result.isFailure(result) ? result.failure.message : undefined;
  };
  expect(await refusedWith(versionsFor("example-service", true, elsewhere))).toBe(refusal);
  expect(await refusedWith(serviceDeployments("example-service", true, elsewhere))).toBe(refusal);
  expect(await refusedWith(mainBuild("example-service", true, elsewhere))).toBe(refusal);
  expect(await refusedWith(pipelineBranches("example-service", elsewhere))).toBe(refusal);
  // Refused before anything about the other project's runs was read.
  expect(asked(shell, "az pipelines runs list")).toEqual([]);
});

test("a deploy is refused when the deploy pipeline is not the one the page showed", async () => {
  const shell = targetShell({ configured: AZ_CONFIGURED }, { id: 70 });
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v1", "accept", undefined, TARGET),
  );
  expect(Result.isFailure(refused) && refused.failure.message).toBe(
    "the deploy pipeline is deploy-example-service (70) now, not the 7 this page showed — reload the page",
  );
  expect(deployCommand(shell.calls)).toBeUndefined();
});

test("a deploy is refused when the organisation is left to an az devops configure that fails", () =>
  withRuntimeConfig({ extensionSettings: { "azure-devops": { project: "proj" } } }, async () => {
    const shell = targetShell({ configured: "" }, { id: 7 });
    const failing: FakeShell = {
      calls: shell.calls,
      run: (cmd, opts) =>
        cmd.join(" ") === "az devops configure -l"
          ? Effect.succeed({ code: 1, stdout: "", stderr: "ERROR: az is broken" })
          : shell.run(cmd, opts),
    };
    const refused = await runWithShellEither(
      failing,
      deploy("example-service", "v1", "accept", undefined, TARGET),
    );
    expect(Result.isFailure(refused) && refused.failure.message).toBe(
      "az devops configure failed: ERROR: az is broken",
    );
    expect(shell.calls.some((c) => c.cmd.join(" ").startsWith("az pipelines"))).toBe(false);
  }));

test("the branches offered are the ones of the repository the definition is defined in", async () => {
  const shell = deployShell((line) => {
    if (line.startsWith("az pipelines show --id 7")) {
      return JSON.stringify({
        id: 7,
        repository: { name: "acme/self-billing-deploy", defaultBranch: "refs/heads/main" },
      });
    }
    if (line.startsWith("gh api repos/acme/self-billing-deploy/branches")) {
      return "main\nrelease/1\n";
    }
    return undefined;
  });
  // The default arrives without `refs/heads/`: it is shown beside the choice, not passed to az.
  await expect(runWithShell(shell, pipelineBranches("example-service", TARGET))).resolves.toEqual({
    default: "main",
    branches: ["main", "release/1"],
  });
});

test("a branch listing this gh cannot see says why, and offers nothing", async () => {
  const shell = deployShell((line) => {
    if (line.startsWith("az pipelines show --id 7")) {
      return JSON.stringify({
        id: 7,
        repository: { name: "acme/self-billing-deploy", defaultBranch: "refs/heads/main" },
      });
    }
    if (line.startsWith("gh api repos/acme/self-billing-deploy/branches")) {
      return { code: 1, stderr: "HTTP 404: Not Found\n" };
    }
    return undefined;
  });
  // The answer is still the default, so the dialog can say which branch an empty choice means.
  await expect(runWithShell(shell, pipelineBranches("example-service", TARGET))).resolves.toEqual({
    default: "main",
    branches: [],
    error: "HTTP 404: Not Found",
  });
});

test("a service with no deploy pipeline has no branches to offer, and asks nobody", async () => {
  const shell = deployShell();
  await expect(runWithShell(shell, pipelineBranches("example-legacy", TARGET))).resolves.toEqual({
    branches: [],
  });
  expect(shell.calls.some((c) => c.cmd.join(" ").startsWith("az pipelines show"))).toBe(false);
  expect(shell.calls.some((c) => c.cmd.join(" ").startsWith("gh api"))).toBe(false);
});

// --- the deployments page's rows, and the "New" label ---------------------------------------

/** A build run as `az pipelines runs list` reports it, on a branch, naming its pipeline so its
 * version can be read from its logs. */
const buildRun = (id: number, branch = "main"): Record<string, unknown> => ({
  id,
  buildNumber: `b${id}`,
  status: "completed",
  result: "succeeded",
  sourceBranch: `refs/heads/${branch}`,
  startTime: "2026-09-01T09:00:00Z",
  finishTime: "2026-09-01T09:10:00Z",
  definition: { id: 8 },
});

/**
 * `example-service`'s build pipeline (8) on `trunk`, its default branch, with the versions its
 * runs printed in `versions` by run id. `mainRuns` is what the succeeded-on-trunk question answers,
 * `recentRuns` the any-branch one.
 */
const buildShell = (options: {
  versions: Record<number, string>;
  mainRuns: number[];
  recentRuns?: number[];
  defaultBranch?: string;
  /** What the deploy pipeline's runs gave accept; the default is a dated version. */
  accept?: string;
}): FakeShell =>
  fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return AZ_CONFIGURED;
    if (line.startsWith("az pipelines list")) {
      return JSON.stringify([
        { id: 7, name: "deploy-example-service", path: "\\example-service" },
        { id: 8, name: "build-example-service", path: "\\example-service" },
        { id: 9, name: "deploy-example-app", path: "\\example-app" },
      ]);
    }
    if (line.startsWith("az pipelines show --id 8")) {
      return JSON.stringify({
        id: 8,
        repository: {
          name: "acme/example-service",
          ...(options.defaultBranch === undefined
            ? {}
            : { defaultBranch: `refs/heads/${options.defaultBranch}` }),
        },
      });
    }
    if (line.startsWith("az pipelines runs list --pipeline-ids 8 --branch")) {
      return JSON.stringify(options.mainRuns.map((id) => buildRun(id, options.defaultBranch)));
    }
    if (line.startsWith("az pipelines runs list --pipeline-ids 8 --top 50")) {
      return JSON.stringify((options.recentRuns ?? []).map((id) => buildRun(id, "feature")));
    }
    if (line.startsWith("az pipelines runs list --pipeline-ids 7 --top 50")) {
      return JSON.stringify([
        run(3, options.accept ?? "20260901.1"),
        run(4, "20260902.1", "production", "inProgress", null),
      ]);
    }
    if (line.includes("--area pipelines --resource logs")) return JSON.stringify({ logs: [{ id: 1 }] });
    if (line.includes("--area build --resource logs")) {
      const runId = Number(/buildId=(\d+)/.exec(line)?.[1]);
      const version = options.versions[runId];
      return JSON.stringify({
        value: version === undefined ? ["nothing here"] : [`Version is: '${version}'`],
      });
    }
    return undefined;
  });

const asked = (shell: FakeShell, prefix: string): string[] =>
  shell.calls.map((c) => c.cmd.join(" ")).filter((line) => line.startsWith(prefix));

test("the services list is rows and columns, and reads no runs", async () => {
  const shell = buildShell({ versions: {}, mainRuns: [] });
  await expect(runWithShell(shell, serviceList(false))).resolves.toEqual({
    services: [
      { name: "example-app", pipeline: { id: 9, name: "deploy-example-app" } },
      {
        name: "example-service",
        pipeline: { id: 7, name: "deploy-example-service" },
        build: { id: 8, name: "build-example-service" },
      },
    ],
    environments: ["accept", "production"],
    target: { organization: "https://dev.azure.com/org", project: "proj" },
  });
  expect(asked(shell, "az pipelines runs list")).toEqual([]);
});

// --- a pipeline list az could not read ----------------------------------------------------------

/** What `az` prints, with a non-zero exit, when its login has expired. */
const LOGGED_OUT: Scripted = {
  code: 1,
  stderr: "ERROR: Before you can run Azure DevOps commands, you need to run the login command.\n",
};

const ONE_PIPELINE = JSON.stringify([{ id: 7, name: "deploy-example-service", path: "\\example-service" }]);

/** `az pipelines list` answering whatever `listing.answer` holds when it is asked. */
const listShell = (listing: { answer: Scripted }): FakeShell =>
  fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return AZ_CONFIGURED;
    if (line.startsWith("az pipelines list")) return listing.answer;
    return undefined;
  });

test("a pipeline list az could not read says what az said, and is not kept as an empty project", async () => {
  const listing: { answer: Scripted } = { answer: LOGGED_OUT };
  const shell = listShell(listing);
  await expect(runWithShell(shell, serviceList(false))).resolves.toEqual({
    services: [],
    environments: ["accept", "production"],
    error:
      "az pipelines list failed: ERROR: Before you can run Azure DevOps commands, you need to run the login command.",
  });
  // Logged in again: the next read asks az rather than serving the failure from the cache.
  listing.answer = ONE_PIPELINE;
  expect((await runWithShell(shell, serviceList(false))).services.map((s) => s.name)).toEqual([
    "example-service",
  ]);
});

test("a pipeline list az answered with something unreadable is an error, not an empty project", async () => {
  const listing: { answer: Scripted } = { answer: "<html>Sign in to your account</html>" };
  const shell = listShell(listing);
  expect((await runWithShell(shell, serviceList(false))).error).toBe(
    "az pipelines list answered something unreadable: <html>Sign in to your account</html>",
  );
  // Not kept either: the next read asks again.
  listing.answer = ONE_PIPELINE;
  expect((await runWithShell(shell, serviceList(false))).services).toHaveLength(1);
});

test("a page that cannot name its organisation says so once, and lists no rows to fail one by one", async () => {
  const shell = fakeShell((cmd): Scripted | undefined => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return "project = proj\n";
    if (line.startsWith("az pipelines list")) return ONE_PIPELINE;
    return undefined;
  });
  await expect(runWithShell(shell, serviceList(false))).resolves.toEqual({
    services: [],
    environments: ["accept", "production"],
    error: "no Azure DevOps organisation configured — run `az devops configure`",
  });
});

test("a project az lists no pipelines for says so, by name", async () => {
  const shell = listShell({ answer: "[]" });
  expect((await runWithShell(shell, serviceList(false))).error).toBe("no pipelines in proj");
});

test("a live list read that fails says so, rather than serving the cached list", async () => {
  const listing: { answer: Scripted } = { answer: ONE_PIPELINE };
  const shell = listShell(listing);
  await runWithShell(shell, serviceList(false));
  listing.answer = LOGGED_OUT;
  // A poll is served the list the cache holds; the page opening or its Refresh asks az now.
  expect((await runWithShell(shell, serviceList(false))).services).toHaveLength(1);
  expect(await runWithShell(shell, serviceList(true))).toMatchObject({
    services: [],
    error: expect.stringContaining("az pipelines list failed"),
  });
  // The failed live read left the good list in the cache.
  expect((await runWithShell(shell, serviceList(false))).services).toHaveLength(1);
});

test("a live list read replaces the cached list", async () => {
  const listing: { answer: Scripted } = { answer: "[]" };
  const shell = listShell(listing);
  await runWithShell(shell, serviceList(false));
  listing.answer = ONE_PIPELINE;
  expect((await runWithShell(shell, serviceList(true))).services).toHaveLength(1);
  expect((await runWithShell(shell, serviceList(false))).services).toHaveLength(1);
});

test("a background refresh of the pipeline list that fails keeps the last good list", async () => {
  const listing: { answer: Scripted } = { answer: ONE_PIPELINE };
  const shell = listShell(listing);
  const names = await runWithShellWithTestClock(
    shell,
    Effect.gen(function* () {
      yield* serviceList(false);
      listing.answer = LOGGED_OUT;
      // Past the list's lifetime: this read is served the cached list and refreshes behind it.
      yield* TestClock.adjust("6 minutes");
      const stale = yield* serviceList(false);
      yield* Effect.yieldNow;
      const afterFailedRefresh = yield* serviceList(false);
      return [stale, afterFailedRefresh].map((answer) => answer.services.map((s) => s.name));
    }),
  );
  expect(names).toEqual([["example-service"], ["example-service"]]);
  expect(shell.calls.filter((c) => c.cmd.join(" ").startsWith("az pipelines list"))).toHaveLength(2);
});

test("one row's deployments are its environments, in column order", async () => {
  const shell = buildShell({ versions: {}, mainRuns: [] });
  const row = await runWithShell(shell, serviceDeployments("example-service", false, TARGET));
  expect(row.environments.map((e) => [e.environment, e.state, e.version])).toEqual([
    ["accept", "ok", "20260901.1"],
    ["production", "pending", "20260902.1"],
  ]);
});

test("a row for a service without a deploy pipeline is not found, not empty", async () => {
  const shell = buildShell({ versions: {}, mainRuns: [] });
  const refused = await runWithShellEither(shell, serviceDeployments("example-legacy", false, TARGET));
  expect(Result.isFailure(refused) && refused.failure._tag).toBe("NotFoundError");
});

test("the main build is the newest succeeded one on the build pipeline's own default branch", async () => {
  const shell = buildShell({
    versions: { 21: "20260903.2", 20: "20260903.1" },
    mainRuns: [21, 20],
    defaultBranch: "trunk",
  });
  const answer = await runWithShell(shell, mainBuild("example-service", false, TARGET));
  expect(answer).toEqual({
    newest: {
      runId: 21,
      version: "20260903.2",
      branch: "trunk",
      finishedAt: "2026-09-01T09:10:00Z",
      url: "https://dev.azure.com/org/proj/_build/results?buildId=21",
    },
    // A version whose order is in the version itself needs no other build's logs.
    known: [],
  });
  // Asked of Azure by branch and outcome, rather than filtered out of a window of recent runs.
  // And nothing else of the build pipeline: what the environments hold is dated too.
  expect(asked(shell, "az pipelines runs list --pipeline-ids 8")).toEqual([
    expect.stringContaining(
      "--pipeline-ids 8 --branch refs/heads/trunk --status completed --result succeeded --top 3",
    ),
  ]);
});

test("a main build that printed no version gives way to the one before it", async () => {
  const shell = buildShell({ versions: { 20: "20260903.1" }, mainRuns: [21, 20], defaultBranch: "main" });
  const answer = await runWithShell(shell, mainBuild("example-service", false, TARGET));
  expect(answer.newest).toMatchObject({ runId: 20, version: "20260903.1" });
});

test("the main build's logs are read newest first, and no further than the first version", async () => {
  const shell = buildShell({
    versions: { 22: "20260903.3", 21: "20260903.2", 20: "20260903.1" },
    mainRuns: [20, 22, 21],
    defaultBranch: "main",
  });
  expect((await runWithShell(shell, mainBuild("example-service", false, TARGET))).newest?.runId).toBe(22);
  const logReads = shell.calls.map((c) => c.cmd.join(" ")).filter((line) => line.includes("--resource logs"));
  expect(logReads.every((line) => line.includes("runId=22") || line.includes("buildId=22"))).toBe(true);
});

test("an environment holding a version main's cannot be ordered against brings the recent builds along", async () => {
  // Main's version is dated, accept's is not: only the runs that built them can order the two.
  const shell = buildShell({
    versions: { 30: "20260903.2", 28: "release-a" },
    mainRuns: [30],
    recentRuns: [28],
    defaultBranch: "main",
    accept: "release-a",
  });
  const answer = await runWithShell(shell, mainBuild("example-service", false, TARGET));
  expect(answer.known).toEqual([{ runId: 28, version: "release-a" }]);
  expect(newerOnMain(holding("release-a"), answer)).toBe(true);
});

test("an unordered main version brings the recent builds' versions along", async () => {
  const shell = buildShell({
    versions: { 30: "release-b", 28: "release-a", 29: "feature-x" },
    mainRuns: [30],
    recentRuns: [29, 28],
    defaultBranch: "main",
  });
  const answer = await runWithShell(shell, mainBuild("example-service", false, TARGET));
  expect(answer.newest).toMatchObject({ runId: 30, version: "release-b" });
  expect(answer.known).toEqual([
    { runId: 29, version: "feature-x" },
    { runId: 28, version: "release-a" },
  ]);
});

test("no default branch, no build pipeline or an *-app service has no main build, and asks no runs", async () => {
  for (const [service, defaultBranch, pipelineId] of [
    ["example-service", undefined, 7],
    ["example-app", "main", 9],
  ] as const) {
    const shell = buildShell({ versions: { 1: "20260901.1" }, mainRuns: [1], defaultBranch });
    await expect(runWithShell(shell, mainBuild(service, false, { ...TARGET, pipelineId }))).resolves.toEqual({
      known: [],
    });
    expect(asked(shell, "az pipelines runs list")).toEqual([]);
  }
});

test("the main build is read from the cache until the page asks live", async () => {
  const options = { versions: { 20: "20260903.1", 21: "20260903.2" }, mainRuns: [20], defaultBranch: "main" };
  const shell = buildShell(options);
  expect((await runWithShell(shell, mainBuild("example-service", false, TARGET))).newest?.runId).toBe(20);
  options.mainRuns = [21, 20];
  expect((await runWithShell(shell, mainBuild("example-service", false, TARGET))).newest?.runId).toBe(20);
  expect((await runWithShell(shell, mainBuild("example-service", true, TARGET))).newest?.runId).toBe(21);
  expect(asked(shell, "az pipelines runs list --pipeline-ids 8 --branch")).toHaveLength(2);
});

/** The "New" label: the one outcome of the comparison that shows. */
const newerOnMain = (deployed: Deployed, main: MainBuildResponse): boolean =>
  comparedWithMain(deployed, main) === "behind";

/** An environment holding `version`, settled. */
const holding = (version: string | undefined, state: Deployed["state"] = "ok"): Deployed => ({
  environment: "accept",
  ...(version === undefined ? {} : { version }),
  state,
  detail: "",
});

const mainAt = (version: string, known: MainBuildResponse["known"] = [], runId = 50): MainBuildResponse => ({
  newest: { runId, version, branch: "main" },
  known,
});

test("New marks an environment behind the newest main build, in either dated format", () => {
  expect(newerOnMain(holding("20260901.3"), mainAt("20260901.4"))).toBe(true);
  expect(newerOnMain(holding("20260831.9"), mainAt("20260901.1"))).toBe(true);
  // The counter is a number, not text: 10 comes after 9.
  expect(newerOnMain(holding("20260901.9"), mainAt("20260901.10"))).toBe(true);
  expect(newerOnMain(holding("20261201_145352_119a132"), mainAt("20261201_150010_7f3e9c1"))).toBe(true);
  expect(newerOnMain(holding("20261130_235959_aaaaaaa"), mainAt("20261201_000000_bbbbbbb"))).toBe(true);
});

test("New does not mark an environment that holds main's build, or something newer", () => {
  expect(newerOnMain(holding("20260901.4"), mainAt("20260901.4"))).toBe(false);
  // A branch build newer than the newest main build is not behind it.
  expect(newerOnMain(holding("20260902.1"), mainAt("20260901.4"))).toBe(false);
  expect(newerOnMain(holding("20261201_150010_7f3e9c1"), mainAt("20261201_145352_119a132"))).toBe(false);
});

test("New is never a guess", () => {
  // Nothing deployed, nothing on main, two formats, the same moment twice, or a version nobody built.
  expect(newerOnMain(holding(undefined, "none"), mainAt("20260901.4"))).toBe(false);
  expect(newerOnMain(holding("20260901.3"), { known: [] })).toBe(false);
  expect(newerOnMain(holding("20260901.3"), mainAt("20261201_145352_119a132"))).toBe(false);
  // Two formats can still be ordered by the runs that built them.
  expect(
    newerOnMain(
      holding("20260901.3"),
      mainAt("20261201_145352_119a132", [{ runId: 10, version: "20260901.3" }]),
    ),
  ).toBe(true);
  expect(newerOnMain(holding("20261201_145352_aaaaaaa"), mainAt("20261201_145352_bbbbbbb"))).toBe(false);
  expect(newerOnMain(holding("release-a"), mainAt("release-b"))).toBe(false);
});

test("New places an unordered version by the run that built it", () => {
  const known = [
    { runId: 40, version: "release-a" },
    { runId: 60, version: "feature-x" },
  ];
  expect(newerOnMain(holding("release-a"), mainAt("release-b", known))).toBe(true);
  expect(newerOnMain(holding("feature-x"), mainAt("release-b", known))).toBe(false);
});

test("New compares against main's own run, even when a later branch build printed the same tag", () => {
  // Run 70 on a feature branch reused main's tag; the deployed run 60 is newer than main's 50.
  const known = [
    { runId: 70, version: "release-b" },
    { runId: 60, version: "feature-x" },
  ];
  expect(newerOnMain(holding("feature-x"), mainAt("release-b", known, 50))).toBe(false);
  // A deployed tag printed by runs on both sides of main's is not placed at all.
  const both = [
    { runId: 40, version: "shared" },
    { runId: 60, version: "shared" },
  ];
  expect(newerOnMain(holding("shared"), mainAt("release-b", both, 50))).toBe(false);
});

test("no label says why: up to date, ahead of main, not comparable, or nothing to compare", () => {
  expect(comparedWithMain(holding("20260901.4"), mainAt("20260901.4"))).toBe("current");
  expect(comparedWithMain(holding("20260902.1"), mainAt("20260901.4"))).toBe("ahead");
  expect(comparedWithMain(holding("release-a"), mainAt("release-b"))).toBe("unknown");
  expect(comparedWithMain(holding(undefined, "none"), mainAt("20260901.4"))).toBe("nothing");
  expect(comparedWithMain(holding("20260901.3"), { known: [] })).toBe("nothing");
});

test("New compares what a failed deploy left running, and what a deploying one brings", () => {
  // `Deployed.version` is already that version, so the state does not change the comparison.
  expect(newerOnMain(holding("20260901.3", "error"), mainAt("20260901.4"))).toBe(true);
  expect(newerOnMain(holding("20260901.4", "pending"), mainAt("20260901.4"))).toBe(false);
});
