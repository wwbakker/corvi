/** The harness profiles a selector may offer without resolving a generated environment per entry:
 * built-ins, one workspace's files, and the harness profile files of the repositories a
 * wizard has chosen. Keys come from the same discovery the launch uses, so an offered key always
 * resolves. */
import { currentAvailabilityInputs, withAvailability } from "./availability.ts";
import { basename, isAbsolute } from "node:path";
import { Effect, Result } from "effect";

import {
  describeHarnessProfileError,
  resolveHarnessProfileByKey,
} from "@corvi/agents/harness-profile-discovery";
import { identityOf, typeOf } from "@corvi/contracts/config-files";
import { makeNodeShell } from "@corvi/shell/node";
import { childEnv } from "../../capabilities/env.ts";
import type {
  HarnessProfileChoicesResponseDto,
  HarnessProfileListResponseDto,
  HarnessProfileSummaryDto,
} from "@corvi/contracts/harness-profiles";
import { workspaceConfigSources } from "../../capabilities/configFiles.ts";
import { workspaceById, workspaces, type Workspace } from "../../workspace/server/index.ts";
import { discoverHarnessProfilesIn, listedHarnessProfiles, workspaceSelection } from "./selection.ts";

export type HarnessProfileChoicesQuery = {
  readonly workspace?: string;
  /** Source repository paths a wizard has chosen; their `.corvi/` harness profiles are included. */
  readonly repositories: readonly string[];
  /** The subset whose checkout will be a fresh worktree. Those are filtered to files tracked in
   * the source repository; an in-place checkout resolves untracked files at launch, so it is not
   * filtered. */
  readonly trackedRepositories?: readonly string[];
};

const trackedShell = makeNodeShell({
  timeoutSeconds: () => 10,
  parallel: 2,
  environment: (base, extra) => childEnv(base, extra),
});

/** The harness-profile file ids tracked in the source repository: a fresh worktree carries committed
 * files, so a committed harness stays selectable and an untracked one cannot be promised. */
const trackedIds = (path: string): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    const result = yield* trackedShell
      .run(["git", "ls-files", "--", ".corvi"], { cwd: path })
      .pipe(Effect.catch(() => Effect.succeed({ code: 1, stdout: "", stderr: "" })));
    return result.code === 0
      ? result.stdout
          .split("\n")
          .map((line) => line.trim().replace(/^\.corvi\//, ""))
          .filter((relative) => typeOf(relative) === "harness")
          .flatMap((relative) => identityOf(relative) ?? [])
      : [];
  });

export const harnessProfileChoices = (
  query: HarnessProfileChoicesQuery,
): Effect.Effect<HarnessProfileChoicesResponseDto> =>
  Effect.map(choicesAndSelection(query), ({ selection: _defaults, ...choices }) => choices);

/** What a project's panes choose from: the workspace's profiles, and its default. */
export const workspaceHarnessProfiles = (
  workspace: Workspace,
): Effect.Effect<HarnessProfileListResponseDto> =>
  choicesAndSelection({ workspace: workspace.id, repositories: [] });

const choicesAndSelection = (
  query: HarnessProfileChoicesQuery,
): Effect.Effect<HarnessProfileListResponseDto> =>
  Effect.gen(function* () {
    // The wizard may name source checkouts; every one is absolute and addressed by its basename,
    // the same name launch discovery uses for the checkout.
    const repositories = query.repositories
      .filter((path) => isAbsolute(path) && path.trim() !== "")
      .map((path) => ({ name: basename(path), path }));
    const workspace = workspaces().find((one) => one.id === query.workspace);
    const discovery = yield* discoverHarnessProfilesIn(
      workspaceConfigSources(
        { id: query.workspace ?? "", name: workspace?.name ?? query.workspace ?? "" },
        yield* Effect.forEach(repositories, (repository) =>
          Effect.map(
            (query.trackedRepositories ?? []).includes(repository.path)
              ? trackedIds(repository.path)
              : Effect.void,
            (include) => ({ ...repository, ...(include === undefined ? {} : { include }) }),
          ),
        ),
        { workspace: query.workspace !== undefined },
      ),
    );
    const profiles: HarnessProfileSummaryDto[] = listedHarnessProfiles(discovery).map(({ found, hidden }) => {
      const resolved = resolveHarnessProfileByKey(discovery, found.key);
      const base: HarnessProfileSummaryDto = {
        key: found.key,
        id: found.id,
        source: found.source,
        ...(found.sourceLabel === undefined ? {} : { sourceLabel: found.sourceLabel }),
        label: found.harnessProfile.label,
        ...(found.harnessProfile.enabled ? {} : { enabled: false as const }),
        ...(hidden ? { hidden: true as const } : {}),
        ...(found.harnessProfile.harness === undefined ? {} : { harness: found.harnessProfile.harness }),
      };
      // The program a selector cares about is the chain's: a file based on another inherits it.
      return Result.isSuccess(resolved)
        ? {
            ...base,
            harness: resolved.success.harness,
            ...(resolved.success.fields.model === undefined ? {} : { model: resolved.success.fields.model }),
            ...(resolved.success.fields.effort === undefined
              ? {}
              : { effort: resolved.success.fields.effort }),
          }
        : { ...base, problem: describeHarnessProfileError(resolved.failure) };
    });
    const availability = currentAvailabilityInputs(workspace);
    return {
      harnessProfiles: profiles.map((profile) => withAvailability(profile, availability)),
      skipped: discovery.skipped.map((file) => ({ key: file.key, reasons: [...file.reasons] })),
      selection: workspaceSelection(workspace ?? workspaceById(undefined), discovery),
    };
  });
