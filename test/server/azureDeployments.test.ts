import { afterEach, beforeEach, expect, test } from "bun:test";
import { runtimeCache } from "../../apps/server/src/capabilities/runtime.ts";
import { runtimeConfig, reloadConfigSync } from "../../apps/server/src/workspace/server/index.ts";
import azureDevops from "@corvi/azure-devops";
import { acceptedVersions, deploy, pipelineBranches, type Run } from "@corvi/azure-devops/server";
import { deploySettingsOf } from "@corvi/azure-devops/deploySettings";
import {
  AZ_CONFIGURED,
  fakeShell,
  runVersionsFor,
  runWithShell,
  runWithShellEither,
  type FakeShell,
} from "../helpers.ts";
import { autoDeployedApp } from "@corvi/contracts/integrations/azure-devops";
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

test("an *-app service with no deploy pipeline at all returns nothing to offer, not an error", async () => {
  // No CLI in reach makes this the same call the dashboard makes for a service nobody has heard
  // of: `deployPipelineName` will not match a real pipeline whatever `az` says, so this stays a
  // behavioural check rather than one that depends on the local machine's Azure DevOps login.
  await expect(runVersionsFor("definitely-not-a-real-service-app", false)).resolves.toEqual([]);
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
  await runWithShell(plain, deploy("example-service", "v1", "accept", undefined));
  // No `--branch` at all, not `--branch` with an empty value: az would look for a branch called "".
  expect(deployCommand(plain.calls)).not.toContain("--branch");
  expect(deployCommand(plain.calls)).toContain("--parameters dockerTag=v1 environment=accept");

  const named = deployShell();
  await runWithShell(named, deploy("example-service", "v1", "accept", "SBS-1527-try-upload"));
  expect(deployCommand(named.calls)).toContain("--branch SBS-1527-try-upload");
  // The parameters are the same run either way: the branch chooses which YAML deploys them.
  expect(deployCommand(named.calls)).toContain("--parameters dockerTag=v1 environment=accept");
});

test("a blank pipeline version is the default, not a branch called nothing", async () => {
  const shell = deployShell();
  await runWithShell(shell, deploy("example-service", "v1", "accept", "   "));
  expect(deployCommand(shell.calls)).not.toContain("--branch");
});

test("the promotion gate refuses before it reaches az, whatever the pipeline version", async () => {
  const shell = deployShell();
  const refused = await runWithShellEither(
    shell,
    deploy("example-service", "v9", "production", "SBS-1527-try-upload"),
  );
  expect(refused._tag).toBe("Failure");
  // Nothing was started: the gate is about what accept holds, and accept holds nothing here.
  expect(deployCommand(shell.calls)).toBeUndefined();
});

test("the branches offered are the ones of the repository the definition is defined in", async () => {
  const shell = deployShell((line) => {
    if (line.startsWith("az pipelines show --id 7")) {
      return JSON.stringify({
        repository: { name: "acme/self-billing-deploy", defaultBranch: "refs/heads/main" },
      });
    }
    if (line.startsWith("gh api repos/acme/self-billing-deploy/branches")) {
      return "main\nrelease/1\n";
    }
    return undefined;
  });
  // The default arrives without `refs/heads/`: it is shown beside the choice, not passed to az.
  await expect(runWithShell(shell, pipelineBranches("example-service"))).resolves.toEqual({
    default: "main",
    branches: ["main", "release/1"],
  });
});

test("a branch listing this gh cannot see says why, and offers nothing", async () => {
  const shell = deployShell((line) => {
    if (line.startsWith("az pipelines show --id 7")) {
      return JSON.stringify({
        repository: { name: "acme/self-billing-deploy", defaultBranch: "refs/heads/main" },
      });
    }
    if (line.startsWith("gh api repos/acme/self-billing-deploy/branches")) {
      return { code: 1, stderr: "HTTP 404: Not Found\n" };
    }
    return undefined;
  });
  // The answer is still the default, so the dialog can say which branch an empty choice means.
  await expect(runWithShell(shell, pipelineBranches("example-service"))).resolves.toEqual({
    default: "main",
    branches: [],
    error: "HTTP 404: Not Found",
  });
});

test("a service with no deploy pipeline has no branches to offer, and asks nobody", async () => {
  const shell = deployShell();
  await expect(runWithShell(shell, pipelineBranches("example-legacy"))).resolves.toEqual({ branches: [] });
  expect(shell.calls.some((c) => c.cmd.join(" ").startsWith("az pipelines show"))).toBe(false);
  expect(shell.calls.some((c) => c.cmd.join(" ").startsWith("gh api"))).toBe(false);
});
