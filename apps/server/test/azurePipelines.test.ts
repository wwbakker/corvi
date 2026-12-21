import { beforeEach, expect, test } from "bun:test";
import { Effect, Option, Result } from "effect";
import {
  activeRuns,
  buildUrl,
  expectedDuration,
  pipelineSource,
  refsFor,
  typicalDuration,
  versionInLines,
  versionOf,
  type Run,
} from "@corvi/azure-devops/pipelines";
import { pipelineItems, runState } from "@corvi/azure-devops/widget";
import { serviceList } from "@corvi/azure-devops/server";
import { azDefaults, azFor, type Az } from "@corvi/azure-devops/azure";
import type { Change } from "@corvi/changes/record";
import type { WidgetItemDto, WidgetStateDto } from "@corvi/contracts/api";
import { runtimeCache } from "../src/capabilities/runtime.ts";
import { runtimeConfig } from "../src/workspace/server/index.ts";
import type { ShellResult } from "@corvi/contracts/capabilities";
import {
  azureCheckoutAnswer,
  checkoutsOf,
  fakeShell,
  runWithShell,
  runWithShellAs,
  runWithShellEither,
  type FakeShell,
  testTempDir,
  withEnv,
  withRuntimeConfig,
} from "./helpers.ts";
/** Every effect below goes through the shared cache and the contract's capabilities, and every
 * test starts from a cold one so a key one test warmed cannot answer for another. */
beforeEach(() => {
  runtimeCache().clear();
});
const az = (key = "test"): Az => ({
  key,
  args: [],
  organization: "https://dev.azure.com/org",
  project: "proj",
});
const runRow = (
  id: number,
  status: string,
  result?: string | null,
  definitionId?: number,
  over: Partial<Run> = {},
): Run => ({
  id,
  buildNumber: String(id),
  status,
  result: result ?? null,
  sourceBranch: "refs/heads/PROJ-1-thing",
  ...(definitionId !== undefined ? { definition: { id: definitionId } } : {}),
  ...over,
});
/** A shell for the repository-scoped reads: `az` configured with a project, and a checkout
 * whose origin is on GitHub, so its pipelines are asked for by that repository's name. */
const repositoryShell = (answer: (line: string) => string | Partial<ShellResult> | undefined): FakeShell =>
  fakeShell((cmd) => {
    const line = cmd.join(" ");
    return azureCheckoutAnswer("acme/repo")(line) ?? answer(line);
  });
const change: Change = {
  id: "PROJ-1",
  branch: "PROJ-1-thing",
  checkouts: checkoutsOf(["/repos/repo"]),
  createdAt: "2026-01-01T00:00:00Z",
};
test("runState reads a queued or running build as pending and every other completion as a problem", () => {
  expect(runState(runRow(1, "inProgress"))).toBe("pending");
  expect(runState(runRow(1, "notStarted"))).toBe("pending");
  expect(runState(runRow(1, "completed", "succeeded"))).toBe("ok");
  expect(runState(runRow(1, "completed", "partiallySucceeded"))).toBe("warn");
  expect(runState(runRow(1, "completed", "canceled"))).toBe("warn");
  // A completed run with no result, and any result Azure does not name, are failures.
  expect(runState(runRow(1, "completed"))).toBe("error");
  expect(runState(runRow(1, "completed", "failed"))).toBe("error");
  expect(runState(runRow(1, "completed", null))).toBe("error");
});
test("refsFor adds the pull request merge ref only once a pull request exists", () => {
  expect(refsFor("PROJ-1-thing")).toEqual(["refs/heads/PROJ-1-thing"]);
  expect(refsFor("PROJ-1-thing", 42)).toEqual(["refs/pull/42/merge", "refs/heads/PROJ-1-thing"]);
  // Pull request zero is not a pull request.
  expect(refsFor("PROJ-1-thing", 0)).toEqual(["refs/heads/PROJ-1-thing"]);
});
test("typicalDuration takes the median of the successful runs and ignores everything else", () => {
  const finished = (id: number, start: string, finish: string): Run =>
    runRow(id, "completed", "succeeded", undefined, { startTime: start, finishTime: finish });
  expect(typicalDuration([])).toBeUndefined();
  // No times at all, and a zero-length run, contribute nothing.
  expect(typicalDuration([runRow(1, "inProgress")])).toBeUndefined();
  expect(typicalDuration([finished(1, "2026-01-01T10:00:00Z", "2026-01-01T10:00:00Z")])).toBeUndefined();
  // A finish before the start is not a duration.
  expect(typicalDuration([finished(1, "2026-01-01T10:00:00Z", "2026-01-01T09:00:00Z")])).toBeUndefined();
  // An even count: the two middle values, 10m and 20m, average to 15m. A run still in flight is
  // not one of them.
  expect(
    typicalDuration([
      finished(1, "2026-01-01T10:00:00Z", "2026-01-01T10:10:00Z"), // 10m
      finished(2, "2026-01-01T09:00:00Z", "2026-01-01T09:20:00Z"), // 20m
      runRow(3, "inProgress"), // still running, no contribution
    ]),
  ).toBe(15 * 60_000);
  // An odd count: the middle value itself, not an average of anything.
  expect(
    typicalDuration([
      finished(1, "2026-01-01T08:00:00Z", "2026-01-01T08:10:00Z"), // 10m
      finished(2, "2026-01-01T09:00:00Z", "2026-01-01T09:20:00Z"), // 20m
      finished(3, "2026-01-01T10:00:00Z", "2026-01-01T10:30:00Z"), // 30m
    ]),
  ).toBe(20 * 60_000);
  // Only a midpoint can land between two whole milliseconds — the durations themselves are
  // milliseconds — so this is the one path that rounds: 1000 and 1001 midpoint to 1000.5.
  const ms = (id: number, duration: number): Run =>
    finished(
      id,
      "2026-01-01T10:00:00.000Z",
      new Date(Date.parse("2026-01-01T10:00:00.000Z") + duration).toISOString(),
    );
  expect(typicalDuration([ms(1, 1000), ms(2, 1000), ms(3, 1002)])).toBe(1000);
  expect(typicalDuration([ms(1, 1000), ms(2, 1002)])).toBe(1001);
  expect(typicalDuration([ms(1, 1000), ms(2, 1001)])).toBe(1001);
});
test("typicalDuration counts only successful runs", () => {
  const finished = (id: number, result: string | null, mins: number): Run =>
    runRow(id, "completed", result, undefined, {
      startTime: "2026-01-01T10:00:00Z",
      finishTime: new Date(Date.parse("2026-01-01T10:00:00Z") + mins * 60_000).toISOString(),
    });
  // The rule is the clean one: successful runs only. A failed or canceled run stops early and
  // would read as a fast pipeline; a partially-succeeded run does finish, but the bar should say
  // how long the pipeline takes when it works, not how long it takes on average including the
  // times it did not.
  expect(
    typicalDuration([
      finished(1, "succeeded", 10),
      finished(2, "failed", 1),
      finished(3, "canceled", 1),
      finished(4, "partiallySucceeded", 2),
    ]),
  ).toBe(10 * 60_000);
  // A pipeline that has never succeeded has no honest estimate rather than an optimistic one.
  expect(typicalDuration([finished(1, "failed", 1), finished(2, "canceled", 2)])).toBeUndefined();
  // One slow outlier among five ordinary runs: a mean would say 12m, the median says 10m.
  expect(
    typicalDuration([
      finished(1, "succeeded", 10),
      finished(2, "succeeded", 10),
      finished(3, "succeeded", 10),
      finished(4, "succeeded", 10),
      finished(5, "succeeded", 20),
    ]),
  ).toBe(10 * 60_000);
});
test("versionInLines reads the version out of the line a pipeline prints it on", () => {
  expect(versionInLines(["Version is: '20260818.4'"])).toBe("20260818.4");
  // The image reference is deliberately loose: docker prints the full reference before the tag.
  expect(versionInLines(["pushing manifest for my.registry.io/team/app:20260818.12"])).toBe("20260818.12");
  expect(versionInLines(["Built and pushed image as registry/app:20260818.4"])).toBe("20260818.4");
  expect(versionInLines(["nothing to see", "still nothing"])).toBeUndefined();
  // A line of repeated prefixes is answered at once, not after polynomial backtracking.
  const started = performance.now();
  expect(versionInLines(["Built and pushed image as ".repeat(20_000)])).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(1000);
  // Line order wins, not pattern order: the first line with any version answers.
  expect(versionInLines(["pushing manifest for app:20260818.9", "Version is: '20260818.1'"])).toBe(
    "20260818.9",
  );
  // The first pattern that matches wins within one line, regardless of where it sits in it.
  expect(versionInLines(["Built and pushed image as app:20260818.1 Version is: '20260818.2'"])).toBe(
    "20260818.2",
  );
});
test("buildUrl needs both the organisation and the project, and encodes the project", () => {
  expect(
    buildUrl(7, {
      key: "k",
      args: [],
      organization: "https://dev.azure.com/org",
      project: "My Project",
    }),
  ).toBe("https://dev.azure.com/org/My%20Project/_build/results?buildId=7");
  // Half an address is no address.
  expect(buildUrl(7, { key: "k", args: [], organization: "https://dev.azure.com/org" })).toBeUndefined();
  expect(buildUrl(7, { key: "k", args: [], project: "proj" })).toBeUndefined();
});
test("azDefaults reads az devops configure, and reads it once", async () => {
  const shell = fakeShell({
    "az devops configure -l": [
      "organization = https://dev.azure.com/fresh",
      "project = FreshProj",
      "unrelated = ignored",
    ].join("\n"),
  });
  // Nothing configured anywhere beats what the CLI itself holds: no bag on the shared config,
  // no legacy flat field in the file it was loaded from, no environment override. The config is
  // pointed at an empty file and swapped for the duration; the env and the bag are restored
  // exactly.
  const { rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { reloadConfigSync } = await import("../src/workspace/server/index.ts");
  const empty = await testTempDir("az-empty");
  try {
    return await withEnv(
      {
        CORVI_CONFIG: join(empty, "runtimeConfig().json"),
        CORVI_AZURE_ORG: undefined,
        CORVI_AZURE_PROJECT: undefined,
      },
      () =>
        withRuntimeConfig({ extensionSettings: undefined }, async () => {
          await Bun.write(join(empty, "runtimeConfig().json"), "{}");
          reloadConfigSync();
          const first = await runWithShell(shell, azDefaults());
          expect(first).toEqual({
            organization: "https://dev.azure.com/fresh",
            project: "FreshProj",
          });
          // The shared cache answers the second ask: the CLI runs once no matter how many
          // workspaces fall back to it.
          const calls = shell.calls.length;
          const second = await runWithShell(shell, azDefaults());
          expect(second).toEqual(first);
          expect(shell.calls.length).toBe(calls);
        }),
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
    reloadConfigSync();
  }
});
/** Run `body` with nothing configuring Azure DevOps but the CLI: no environment override, no
 * settings bag, and a config file without legacy fields. */
const withOnlyTheCli = async <A>(body: () => Promise<A>): Promise<A> => {
  const { rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { reloadConfigSync } = await import("../src/workspace/server/index.ts");
  const empty = await testTempDir("az-only-cli");
  try {
    return await withEnv(
      {
        CORVI_CONFIG: join(empty, "config.json"),
        CORVI_AZURE_ORG: undefined,
        CORVI_AZURE_PROJECT: undefined,
      },
      () =>
        withRuntimeConfig({ extensionSettings: undefined }, async () => {
          await Bun.write(join(empty, "config.json"), "{}");
          reloadConfigSync();
          return body();
        }),
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
    reloadConfigSync();
  }
};
test("an az devops configure that fails is said, rather than read as nothing configured", () =>
  withOnlyTheCli(async () => {
    const shell = fakeShell({ "az devops configure -l": { code: 1, stderr: "ERROR: az is broken\nmore" } });
    const result = await runWithShell(shell, azFor({ id: "own" }));
    expect(result.project).toBeUndefined();
    expect(result.unresolved).toBe("az devops configure failed: ERROR: az is broken");
    await expect(runWithShell(shell, serviceList(false))).resolves.toMatchObject({
      error: "az devops configure failed: ERROR: az is broken",
    });
  }));
test("az devops configure is read to the end of the line, and a blank value is none", () =>
  withOnlyTheCli(async () => {
    const shell = fakeShell({
      "az devops configure -l": "[defaults]\nproject = Client Portal\norganization =\n",
    });
    expect(await runWithShell(shell, azDefaults())).toEqual({ project: "Client Portal" });
  }));
test("each workspace reads az devops configure in its own environment", () =>
  withOnlyTheCli(async () => {
    const shell = fakeShell({
      "az devops configure -l": "organization = https://dev.azure.com/org\nproject = proj\n",
    });
    await runWithShellAs({ id: "first", name: "First" }, shell, azDefaults());
    await runWithShellAs({ id: "second", name: "Second" }, shell, azDefaults());
    await runWithShellAs({ id: "first", name: "First" }, shell, azDefaults());
    // Once per workspace: a workspace's `env` can point az at another AZURE_CONFIG_DIR.
    expect(shell.calls.filter((c) => c.cmd.join(" ") === "az devops configure -l")).toHaveLength(2);
  }));
test("a workspace that names its organisation and project does not ask az for defaults", async () => {
  const shell = fakeShell();
  await runWithShell(
    shell,
    azFor({
      id: "named",
      settings: {
        extensionSettings: { "azure-devops": { organization: "https://dev.azure.com/x", project: "p" } },
      },
    }),
  );
  expect(shell.calls).toEqual([]);
});
test("azFor names the workspace's own Azure DevOps when it has one", async () => {
  const workspace = {
    id: "client",
    name: "Client",
    settings: {
      extensionSettings: {
        "azure-devops": {
          organization: "https://dev.azure.com/client",
          project: "ClientProj",
        },
      },
    },
  };
  const result = await runWithShell(fakeShell(), azFor(workspace));
  expect(result).toMatchObject({
    // The organisation and project are part of the cache's namespace: a settings save that names
    // another project cannot have a read still in flight file its answer under the new one.
    key: "client@https://dev.azure.com/client/ClientProj",
    organization: "https://dev.azure.com/client",
    project: "ClientProj",
  });
  // The organisation and project are passed explicitly, in that order, so a second client is
  // possible with one `az` login.
  expect(result.args).toEqual(["--organization", "https://dev.azure.com/client", "--project", "ClientProj"]);
});
test("azFor falls back to what az devops configure holds", async () => {
  const fallback = await runWithShell(fakeShell(), azDefaults());
  const workspace = { id: "own", name: "Own" };
  const result = await runWithShell(fakeShell(), azFor(workspace));
  expect(result.organization).toBe(fallback.organization);
  expect(result.project).toBe(fallback.project);
  // Only the values that exist are passed on a command line.
  expect(result.args).toEqual([
    ...(fallback.organization ? ["--organization", fallback.organization] : []),
    ...(fallback.project ? ["--project", fallback.project] : []),
  ]);
});
test("expectedDuration estimates from the completed runs az reports for a pipeline", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.startsWith("az pipelines runs list --pipeline-ids 501")) {
      return JSON.stringify([
        runRow(1, "completed", "succeeded", 501, {
          startTime: "2026-01-01T10:00:00Z",
          finishTime: "2026-01-01T10:10:00Z",
        }),
        runRow(2, "completed", "succeeded", 501, {
          startTime: "2026-01-01T09:00:00Z",
          finishTime: "2026-01-01T09:20:00Z",
        }),
        // Azure answers `--status completed` with failures too; they are not how long it takes.
        runRow(3, "completed", "failed", 501, {
          startTime: "2026-01-01T08:00:00Z",
          finishTime: "2026-01-01T08:00:20Z",
        }),
      ]);
    }
    return undefined;
  });
  expect(await runWithShell(shell, expectedDuration(az(), 501))).toBe(15 * 60_000);
});
test("a pipeline whose recent runs all failed has no estimate either", async () => {
  // Azure answers `--status completed` with failures, canceled and partially-succeeded runs too;
  // the bar reads this caller, so its answer has to be "unknown" rather than a fast guess.
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    return line.startsWith("az pipelines runs list --pipeline-ids 505")
      ? JSON.stringify([
          runRow(1, "completed", "failed", 505, {
            startTime: "2026-01-01T10:00:00Z",
            finishTime: "2026-01-01T10:00:20Z",
          }),
          runRow(2, "completed", "canceled", 505, {
            startTime: "2026-01-01T09:00:00Z",
            finishTime: "2026-01-01T09:00:10Z",
          }),
        ])
      : undefined;
  });
  expect(await runWithShell(shell, expectedDuration(az(), 505))).toBeUndefined();
});
test("a failed or unreadable duration query has no estimate, not an error", async () => {
  const failed = fakeShell((cmd) =>
    cmd.join(" ").startsWith("az pipelines runs list --pipeline-ids 502")
      ? { code: 1, stderr: "azure is down" }
      : undefined,
  );
  expect(await runWithShell(failed, expectedDuration(az(), 502))).toBeUndefined();
  const garbage = fakeShell((cmd) =>
    cmd.join(" ").startsWith("az pipelines runs list --pipeline-ids 503") ? "not json" : undefined,
  );
  expect(await runWithShell(garbage, expectedDuration(az(), 503))).toBeUndefined();
});
test("a failed duration query is not kept: the next ask tries az again", async () => {
  const answer = { runs: { code: 1, stderr: "azure is down" } as string | Partial<ShellResult> };
  const shell = fakeShell((cmd) =>
    cmd.join(" ").startsWith("az pipelines runs list --pipeline-ids 507") ? answer.runs : undefined,
  );
  expect(await runWithShell(shell, expectedDuration(az(), 507))).toBeUndefined();
  answer.runs = JSON.stringify([
    runRow(1, "completed", "succeeded", 507, {
      startTime: "2026-01-01T10:00:00Z",
      finishTime: "2026-01-01T10:05:00Z",
    }),
  ]);
  expect(await runWithShell(shell, expectedDuration(az(), 507))).toBe(5 * 60_000);
});
test("a failed pipeline show says why, and is not kept", async () => {
  const answer = {
    show: { code: 1, stderr: "ERROR: login expired\nextra" } as string | Partial<ShellResult>,
  };
  const shell = fakeShell((cmd) =>
    cmd.join(" ").startsWith("az pipelines show --id 61") ? answer.show : undefined,
  );
  expect(await runWithShell(shell, pipelineSource(az(), 61))).toEqual({
    error: "az pipelines show failed: ERROR: login expired",
  });
  answer.show = JSON.stringify({
    id: 61,
    repository: { name: "acme/deploy", defaultBranch: "refs/heads/main" },
  });
  expect(await runWithShell(shell, pipelineSource(az(), 61))).toEqual({
    repository: "acme/deploy",
    defaultBranch: "main",
  });
});
test("a pipeline show answer that is not a definition is not kept as one without a repository", async () => {
  const answer = { show: JSON.stringify({ message: "not a pipeline" }) };
  const shell = fakeShell((cmd) =>
    cmd.join(" ").startsWith("az pipelines show --id 62") ? answer.show : undefined,
  );
  expect(await runWithShell(shell, pipelineSource(az(), 62))).toEqual({
    error: expect.stringContaining("az pipelines show answered something unreadable"),
  });
  answer.show = JSON.stringify({ id: 62, repository: { name: "acme/deploy" } });
  expect(await runWithShell(shell, pipelineSource(az(), 62))).toEqual({ repository: "acme/deploy" });
});
test("azDefaults does not keep a failed az devops configure", async () => {
  const shell = fakeShell({ "az devops configure -l": { code: 1, stderr: "az is broken" } });
  await runWithShell(shell, azDefaults());
  await runWithShell(shell, azDefaults());
  expect(shell.calls.filter((c) => c.cmd.join(" ") === "az devops configure -l")).toHaveLength(2);
});
test("expectedDuration asks az for as much history as CORVI_AZURE_HISTORY names", async () => {
  return withEnv({ CORVI_AZURE_HISTORY: "3" }, async () => {
    let seen = "";
    const shell = fakeShell((cmd) => {
      seen = cmd.join(" ");
      return JSON.stringify([]);
    });
    expect(await runWithShell(shell, expectedDuration(az(), 504))).toBeUndefined();
    expect(seen).toContain("--top 3");
    expect(seen).toContain("--status completed");
  });
});
test("versionOf asks nothing for a run that did not succeed", async () => {
  const shell = fakeShell();
  expect(await runWithShell(shell, versionOf(runRow(700001, "inProgress", null, 9), az()))).toBeUndefined();
  expect(
    await runWithShell(shell, versionOf(runRow(700002, "completed", "failed", 9), az())),
  ).toBeUndefined();
  expect(shell.calls).toEqual([]);
});
test("versionOf finds the version in the newest log that printed one, and remembers it", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) {
      return JSON.stringify({ logs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    }
    if (line.includes("--area build --resource logs")) {
      // Newest log first: only the middle one carries the version.
      return JSON.stringify({
        value: line.includes("logId=2") ? ["Version is: '20260818.7'"] : ["nothing here"],
      });
    }
    return undefined;
  });
  const run = runRow(700003, "completed", "succeeded", 77);
  expect(await runWithShell(shell, versionOf(run, az()))).toBe("20260818.7");
  // A finished run's logs never change, so the second lookup is answered from the cache.
  const calls = shell.calls.length;
  expect(await runWithShell(shell, versionOf(run, az()))).toBe("20260818.7");
  expect(shell.calls.length).toBe(calls);
});
test("versionOf reads a run's logs in its own organisation, and keeps the answer per organisation", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) return JSON.stringify({ logs: [{ id: 1 }] });
    if (line.includes("--area build --resource logs")) {
      const version = line.includes("--organization https://dev.azure.com/first")
        ? "20260818.1"
        : "20260818.2";
      return JSON.stringify({ value: [`Version is: '${version}'`] });
    }
    return undefined;
  });
  // The same run id in two organisations is two runs.
  const run = runRow(700011, "completed", "succeeded", 84);
  const first: Az = { ...az("first"), organization: "https://dev.azure.com/first" };
  const second: Az = { ...az("second"), organization: "https://dev.azure.com/second" };
  expect(await runWithShell(shell, versionOf(run, first))).toBe("20260818.1");
  expect(await runWithShell(shell, versionOf(run, second))).toBe("20260818.2");
});
test("versionOf does not keep a log answer of the wrong shape as a run that printed no version", async () => {
  const answer = { log: JSON.stringify({ message: "not a log" }) };
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) return JSON.stringify({ logs: [{ id: 1 }] });
    if (line.includes("--area build --resource logs")) return answer.log;
    return undefined;
  });
  const run = runRow(700012, "completed", "succeeded", 85);
  expect(await runWithShell(shell, versionOf(run, az()))).toBeUndefined();
  answer.log = JSON.stringify({ value: ["Version is: '20260818.3'"] });
  expect(await runWithShell(shell, versionOf(run, az()))).toBe("20260818.3");
});
test("versionOf finds nothing when no log printed a version", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) {
      return JSON.stringify({ logs: [{ id: 5 }] });
    }
    if (line.includes("--area build --resource logs")) {
      return JSON.stringify({ value: ["built without a version"] });
    }
    return undefined;
  });
  expect(
    await runWithShell(shell, versionOf(runRow(700004, "completed", "succeeded", 78), az())),
  ).toBeUndefined();
});
test("versionOf finds nothing when the log listing fails or the run names no pipeline", async () => {
  const failing = fakeShell((cmd) =>
    cmd.join(" ").includes("--area pipelines --resource logs") ? { code: 1, stderr: "no logs" } : undefined,
  );
  expect(
    await runWithShell(failing, versionOf(runRow(700005, "completed", "succeeded", 79), az())),
  ).toBeUndefined();
  const noPipeline = fakeShell();
  expect(
    await runWithShell(noPipeline, versionOf(runRow(700006, "completed", "succeeded"), az())),
  ).toBeUndefined();
  expect(noPipeline.calls).toEqual([]);
});
test("versionOf finds nothing when reading a log fails", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) {
      return JSON.stringify({ logs: [{ id: 1 }] });
    }
    if (line.includes("--area build --resource logs")) return { code: 1, stderr: "log gone" };
    return undefined;
  });
  expect(
    await runWithShell(shell, versionOf(runRow(700007, "completed", "succeeded", 80), az())),
  ).toBeUndefined();
});
test("versionOf does not keep a log az could not read as a run that printed no version", async () => {
  const answer = { log: { code: 1, stderr: "log gone" } as string | Partial<ShellResult> };
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) return JSON.stringify({ logs: [{ id: 1 }] });
    if (line.includes("--area build --resource logs")) return answer.log;
    return undefined;
  });
  const run = runRow(700008, "completed", "succeeded", 81);
  expect(await runWithShell(shell, versionOf(run, az()))).toBeUndefined();
  answer.log = JSON.stringify({ value: ["Version is: '20260818.9'"] });
  expect(await runWithShell(shell, versionOf(run, az()))).toBe("20260818.9");
});
test("versionOf takes a version found before any log failed, whatever older logs say", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs")) {
      return JSON.stringify({ logs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    }
    if (line.includes("--area build --resource logs")) {
      if (line.includes("logId=2")) return { code: 1, stderr: "log gone" };
      return JSON.stringify({ value: line.includes("logId=3") ? ["Version is: '20260818.6'"] : ["nothing"] });
    }
    return undefined;
  });
  expect(await runWithShell(shell, versionOf(runRow(700009, "completed", "succeeded", 82), az()))).toBe(
    "20260818.6",
  );
});
test("versionOf does not settle for an older log's version while a newer log could not be read", async () => {
  const answer = { newest: { code: 1, stderr: "log gone" } as string | Partial<ShellResult> };
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line.includes("--area pipelines --resource logs"))
      return JSON.stringify({ logs: [{ id: 1 }, { id: 2 }] });
    if (line.includes("--area build --resource logs")) {
      return line.includes("logId=2")
        ? answer.newest
        : JSON.stringify({ value: ["Version is: '20260818.1'"] });
    }
    return undefined;
  });
  const run = runRow(700010, "completed", "succeeded", 83);
  expect(await runWithShell(shell, versionOf(run, az()))).toBeUndefined();
  answer.newest = JSON.stringify({ value: ["Version is: '20260818.2'"] });
  expect(await runWithShell(shell, versionOf(run, az()))).toBe("20260818.2");
});
test("one ref's failed runs query does not leave the other ref's shared read unfinished", async () => {
  // The branch read is slow and the merge-ref read fails first: the failure must not interrupt
  // the branch read while it is filling the cache, or every later read of it waits forever.
  const failing = { merge: true };
  const shell: FakeShell = {
    calls: [],
    run: (cmd) => {
      const line = cmd.join(" ");
      const answer = (stdout: string): ShellResult => ({ code: 0, stdout, stderr: "" });
      const checkout = azureCheckoutAnswer("acme/repo")(line);
      if (checkout !== undefined) return Effect.succeed(answer(checkout));
      if (line.includes("--resource definitions")) {
        return Effect.succeed(
          answer(JSON.stringify({ value: [{ id: 403, name: "build-a", path: "\\repo" }] })),
        );
      }
      if (line.includes("--branch refs/pull/7/merge")) {
        // After the branch read has started, and before it has finished.
        return Effect.as(
          Effect.sleep("10 millis"),
          failing.merge ? { code: 1, stdout: "", stderr: "azure is down" } : answer(JSON.stringify([])),
        );
      }
      if (line.includes("--branch refs/heads/")) {
        return Effect.as(
          Effect.sleep("50 millis"),
          answer(JSON.stringify([runRow(420, "completed", "succeeded", 403)])),
        );
      }
      return Effect.succeed(answer(""));
    },
  };
  const failed = await runWithShell(shell, pipelineItems(change, "/repos/repo", 7));
  expect(failed.items[0]?.state).toBe("error");
  failing.merge = false;
  const recovered = await runWithShell(
    shell,
    Effect.timeoutOption(pipelineItems(change, "/repos/repo", 7), "2 seconds"),
  );
  expect(Option.getOrUndefined(recovered)?.items.map((item) => item.label)).toEqual(["build-a"]);
});
test("activeRuns counts only in-flight runs of this repository's pipelines", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({
        value: [
          { id: 11, name: "build-a", path: "\\repo" },
          { id: 12, name: "build-b", path: "\\repo" },
        ],
      });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return JSON.stringify([
        runRow(31, "inProgress", null, 11),
        runRow(30, "completed", "succeeded", 11),
        // Another service's pipeline, and a run that names no pipeline at all.
        runRow(29, "inProgress", null, 99),
        runRow(28, "inProgress"),
      ]);
    }
    return undefined;
  });
  expect(await runWithShell(shell, activeRuns(change, "/repos/repo"))).toBe(1);
});
test("activeRuns asks about the merge ref too once there is a pull request", async () => {
  const asked: string[] = [];
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 11, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      asked.push(line);
      return JSON.stringify([]);
    }
    return undefined;
  });
  expect(await runWithShell(shell, activeRuns(change, "/repos/repo", 7))).toBe(0);
  expect(asked.some((l) => l.includes("--branch refs/pull/7/merge"))).toBe(true);
  expect(asked.some((l) => l.includes("--branch refs/heads/PROJ-1-thing"))).toBe(true);
});
test("activeRuns fails when az cannot be read, rather than counting nothing as idle", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 11, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return { code: 1, stderr: "azure is down\nextra" };
    }
    return undefined;
  });
  const counted = await runWithShellEither(shell, activeRuns(change, "/repos/repo"));
  expect(Result.isFailure(counted) && counted.failure.message).toBe(
    "az pipelines runs list failed: azure is down",
  );
});
test("pipelineItems nests each pipeline's newest runs under it", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({
        value: [
          { id: 201, name: "build-a", path: "\\repo" },
          { id: 202, name: "build-b", path: "\\repo" },
          { id: 203, name: "build-c", path: "\\repo" },
        ],
      });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return JSON.stringify([
        runRow(406, "inProgress", null, 202, { startTime: "2026-01-01T10:00:00Z" }),
        runRow(405, "completed", "succeeded", 201),
        runRow(404, "completed", "failed", 201),
        runRow(403, "completed", "succeeded", 999), // not one of this repository's pipelines
      ]);
    }
    if (line.startsWith("az pipelines runs list --pipeline-ids 202")) {
      return JSON.stringify([
        runRow(1, "completed", "succeeded", 202, {
          startTime: "2026-01-01T09:00:00Z",
          finishTime: "2026-01-01T09:20:00Z",
        }),
      ]);
    }
    // Version log lookups (only made when a project is known) find nothing.
    if (line.includes("--area pipelines --resource logs")) return JSON.stringify({ logs: [] });
    if (line.includes("--area build --resource logs")) return JSON.stringify({ value: [] });
    return undefined;
  });
  const { items, count } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(count).toBe(3);
  expect(items.map((i) => i.label)).toEqual(["build-a", "build-b", "build-c"]);
  const [a, b, c] = items as [WidgetItemDto, WidgetItemDto, WidgetItemDto];
  // The newest run decides the pipeline's own dot; the older failure keeps its own.
  expect(a.state).toBe("ok");
  expect(a.detail).toBeUndefined();
  expect(a.children!.map((child) => child.label)).toEqual(["405", "404"]);
  expect(a.children!.map((child) => child.state)).toEqual(["ok", "error"] satisfies WidgetStateDto[]);
  expect(a.children![0]!.detail).toBe("succeeded");
  expect(a.children![1]!.detail).toBe("failed");
  // A running pipeline carries a progress bar and the estimate expectedDuration returned.
  expect(b.state).toBe("pending");
  expect(b.children![0]!.detail).toBe("inProgress");
  expect(b.children![0]!.progress).toEqual({
    startedAt: "2026-01-01T10:00:00Z",
    expectedMs: 20 * 60_000,
  });
  // A pipeline with nothing to show says so rather than looking like a green one.
  expect(c.state).toBe("none");
  expect(c.detail).toBe("no runs for this branch");
  expect(c.children).toEqual([]);
});
test("pipelineItems appends the version a successful build printed", async () => {
  const before = runtimeConfig().extensionSettings;
  // A project is what makes a version lookup worth attempting at all.
  runtimeConfig().extensionSettings = { "azure-devops": { project: "proj" } };
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 601, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return JSON.stringify([runRow(701, "completed", "succeeded", 601)]);
    }
    if (line.includes("--area pipelines --resource logs")) {
      return JSON.stringify({ logs: [{ id: 1 }] });
    }
    if (line.includes("--area build --resource logs")) {
      return JSON.stringify({ value: ["Version is: '20260818.5'"] });
    }
    return undefined;
  });
  try {
    const { items } = await runWithShell(
      shell,
      pipelineItems({ ...change, workspace: undefined }, "/repos/repo"),
    );
    expect(items[0]!.children![0]!.detail).toBe("succeeded · 20260818.5");
  } finally {
    runtimeConfig().extensionSettings = before;
  }
});
test("pipelineItems names the pull request when there is one and no runs", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 301, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list")) return JSON.stringify([]);
    return undefined;
  });
  const { items, count } = await runWithShell(shell, pipelineItems(change, "/repos/repo", 7));
  expect(count).toBe(0);
  expect(items[0]).toMatchObject({
    label: "build-a",
    detail: "no runs for this pull request or branch",
    state: "none",
  });
});
test("pipelineItems answers empty when it found no pipelines", async () => {
  const shell = repositoryShell((line) =>
    line.includes("--resource definitions") ? JSON.stringify({ value: [] }) : JSON.stringify([]),
  );
  const { items, count } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(count).toBe(0);
  expect(items).toEqual([]);
});
test("pipelineItems turns a failed runs query into one error row", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 401, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return { code: 1, stderr: "azure is down\nextra" };
    }
    return undefined;
  });
  const { items, count } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(count).toBe(0);
  expect(items).toEqual([
    { label: "pipelines", detail: "az pipelines runs list failed: azure is down", state: "error" },
  ]);
});
test("a failed runs query is not kept: the next read asks again and shows the runs", async () => {
  const answer = { runs: { code: 1, stderr: "azure is down" } as string | Partial<ShellResult> };
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      return JSON.stringify({ value: [{ id: 402, name: "build-a", path: "\\repo" }] });
    }
    if (line.startsWith("az pipelines runs list --branch")) return answer.runs;
    return undefined;
  });
  expect((await runWithShell(shell, pipelineItems(change, "/repos/repo"))).items[0]?.state).toBe("error");
  answer.runs = JSON.stringify([runRow(410, "completed", "succeeded", 402)]);
  const recovered = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(recovered.items.map((item) => item.label)).toEqual(["build-a"]);
});
test("pipelineItems says a pipeline listing az could not read, rather than that there are none", async () => {
  const answer = {
    definitions: { code: 1, stderr: "ERROR: login expired\nextra" } as string | Partial<ShellResult>,
  };
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) return answer.definitions;
    if (line.startsWith("az pipelines runs list")) return JSON.stringify([]);
    return undefined;
  });
  const failed = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(failed.items).toEqual([
    { label: "pipelines", detail: "az devops invoke failed: ERROR: login expired", state: "error" },
  ]);
  // Not kept: the next read asks again and finds the pipeline.
  answer.definitions = JSON.stringify({ value: [{ id: 901, name: "build-a", path: "\\repo" }] });
  const recovered = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(recovered.items.map((item) => item.label)).toEqual(["build-a"]);
});
test("pipelineItems finds a repository's pipelines by the repository they build, whatever folder they sit in", async () => {
  const shell = repositoryShell((line) => {
    if (line.includes("--resource definitions")) {
      // A library's pipeline kept in its sibling's folder: the folder does not name the repository.
      return line.includes("repositoryId=acme/repo")
        ? JSON.stringify({ value: [{ id: 801, name: "repo-build-and-publish", path: "\\sibling" }] })
        : JSON.stringify({ value: [] });
    }
    if (line.startsWith("az pipelines runs list --branch")) {
      return JSON.stringify([
        runRow(901, "completed", "failed", 801),
        // The sibling's pipeline, in the same folder, built on the same branch.
        runRow(902, "completed", "succeeded", 802),
      ]);
    }
    return undefined;
  });
  const { items } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(items.map((i) => [i.label, i.children!.map((c) => c.label)])).toEqual([
    ["repo-build-and-publish", ["901"]],
  ]);
  const asked = shell.calls.map((c) => c.cmd.join(" ")).find((l) => l.includes("--resource definitions"));
  expect(asked).toContain("--route-parameters project=proj");
  expect(asked).toContain("--query-parameters repositoryId=acme/repo repositoryType=GitHub");
  expect(asked).toContain("--organization https://dev.azure.com/org");
  // `az devops invoke` refuses --project; the project travels in the route.
  expect(asked).not.toContain("--project");
  expect(shell.calls.find((c) => c.cmd.join(" ") === "git remote get-url origin")?.cwd).toBe("/repos/repo");
});
test("pipelineItems has nothing for a repository that is not on GitHub", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line === "az devops configure -l") return "project = proj\n";
    if (line === "git remote get-url origin") return "https://dev.azure.com/acme/proj/_git/repo\n";
    return JSON.stringify([]);
  });
  const { items, count } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(items).toEqual([]);
  expect(count).toBe(0);
  expect(shell.calls.some((c) => c.cmd.join(" ").includes("--resource definitions"))).toBe(false);
});
test("pipelineItems has nothing when no Azure DevOps project is known", async () => {
  const shell = fakeShell((cmd) => {
    const line = cmd.join(" ");
    if (line === "git remote get-url origin") return "git@github.com:acme/repo.git\n";
    return JSON.stringify([]);
  });
  const { items } = await runWithShell(shell, pipelineItems(change, "/repos/repo"));
  expect(items).toEqual([]);
  expect(shell.calls.some((c) => c.cmd.join(" ").includes("--resource definitions"))).toBe(false);
});
test("expectedDuration asks the workspace's own Azure DevOps", async () => {
  const shell = fakeShell(() => JSON.stringify([]));
  const own: Az = { ...az(), args: ["--organization", "https://dev.azure.com/own", "--project", "own-proj"] };
  await runWithShell(shell, expectedDuration(own, 506));
  const asked = shell.calls.map((c) => c.cmd.join(" "))[0];
  expect(asked).toContain("--organization https://dev.azure.com/own --project own-proj");
});
