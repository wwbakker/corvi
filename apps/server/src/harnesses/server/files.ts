/** The Harness profiles page's file operations and the regeneration a save triggers.
 *
 * Files are the source of truth, like actions and subagent profiles: saving writes the file,
 * deleting removes it, and a file that does not parse is listed with its reasons. After a save the
 * harness environments the change currently uses are regenerated in place, so the next `pi` start
 * in an existing shell already has the new file; a launch regenerates again regardless.
 */
import { lstat } from "node:fs/promises";
import { Effect, Result } from "effect";

import { resolveHarnessProfileByKey } from "@corvi/agents/harness-profile-discovery";
import { generatedEnvironmentDir, harnessProfileScopeRoot } from "@corvi/agents/environment-generation";
import { builtinHarnessProfilesDir, generateEnvironment, listInstances } from "@corvi/agents/node";
import { parseHarnessProfileFile } from "@corvi/agents/harness-profile";
import { harnessProfileKeyOf } from "@corvi/contracts/harness-profiles";
import type {
  HarnessProfileFileDto,
  HarnessProfileFilesResponseDto,
  HarnessProfileRepositoryFilesResponseDto,
} from "@corvi/contracts/harness-profiles";
import type { BadRequestError } from "@corvi/contracts/errors";
import type {
  ProfileFileDto,
  ProfileFileRefDto,
  ProfileFileWriteDto,
  ProfileFilesResponseDto,
  ProfileRepositoryFileRefDto,
  ProfileRepositoryFileWriteDto,
  ProfileRepositoryFilesResponseDto,
} from "@corvi/contracts/profile-files";
import type { Change } from "@corvi/changes/record";
import { stateDir } from "@corvi/configuration/node";
import { changeDir, listChanges } from "../../change/server/index.ts";
import { subagentHarnessProfileLaunch } from "./env.ts";
import { makeMarkdownFiles } from "../../capabilities/markdownFiles.ts";
import {
  harnessProfileDiscoveryFor,
  harnessProfileRootsFor,
  selectedHarnessProfileKey,
} from "./selection.ts";

/** A listed harness with the discovery key a selector stores. */
const withKey = (file: ProfileFileDto): HarnessProfileFileDto => ({
  ...file,
  key: harnessProfileKeyOf(
    file.scope,
    file.scope === "workspace" ? file.workspace : file.repository,
    file.id,
  ),
});

/** The store's listings as this page answers them: every file with its key. */
const keyedPage = (page: ProfileFilesResponseDto): HarnessProfileFilesResponseDto => ({
  ...page,
  files: page.files.map(withKey),
});

const keyedRepositories = (
  page: ProfileRepositoryFilesResponseDto,
): HarnessProfileRepositoryFilesResponseDto => ({
  repositories: page.repositories.map((block) => ({ ...block, files: block.files.map(withKey) })),
});

const files = makeMarkdownFiles({
  dirName: "harnesses",
  builtinDir: builtinHarnessProfilesDir,
  parse: (text) => {
    const parsed = parseHarnessProfileFile(text);
    return Result.isSuccess(parsed)
      ? { label: parsed.success.label, ...(parsed.success.enabled === false ? { enabled: false } : {}) }
      : { problems: parsed.failure.reasons };
  },
  unreadable: "problem",
  empty: "list",
  repositoryRoots: (change) => Effect.map(harnessProfileRootsFor(change), (roots) => roots.repositories),
});

/** The discovery key a saved file changes, so the environments that depend on it regenerate. */
const affectedKey = (scope: "global" | "workspace" | "repository", id: string, origin?: string): string =>
  harnessProfileKeyOf(scope, origin, id);

/** Regenerate the user/subagent environments of every active change whose selection reaches one
 * of the saved files. Best-effort: a save must not fail because another change's environment
 * could not be written; the next launch tries again. */
const exists = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise(() => lstat(path)).pipe(
    Effect.map(() => true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** Regenerate every environment the change currently has state for — the selected ones, dialog
 * windows on any harness, and pinned subagents' own overlay directories — plus any whose chain
 * reaches a saved file. Best-effort: a save must not fail because another environment could not be
 * written; the next launch tries again. */
const regenerateAffected = (keys: readonly string[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    const affected = new Set(keys);
    const changes = yield* listChanges();
    for (const change of changes) {
      if (change.completedAt !== undefined) continue;
      const discovery = yield* harnessProfileDiscoveryFor(change);
      const roots = yield* Effect.map(harnessProfileRootsFor(change), (found) => found.bases);
      const selected = new Set([
        selectedHarnessProfileKey(change, "user"),
        selectedHarnessProfileKey(change, "subagents"),
      ]);
      for (const found of discovery.profiles) {
        const resolved = resolveHarnessProfileByKey(discovery, found.key);
        if (Result.isFailure(resolved)) continue;
        const harness = resolved.success;
        // Only pi has a generated directory: the other harnesses get their settings at launch.
        if (harness.harness !== "pi") continue;
        const dir = generatedEnvironmentDir(stateDir(), change.id, harness);
        const chainAffected = harness.chain.some((link) => affected.has(link.key));
        if (!selected.has(harness.key) && !chainAffected && !(yield* exists(dir))) continue;
        const scopeBase = harnessProfileScopeRoot(harness, roots);
        yield* generateEnvironment({
          stateDir: stateDir(),
          changeId: change.id,
          harnessProfile: harness,
          ...(scopeBase === undefined ? {} : { scopeBase }),
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              console.error(`could not regenerate harness "${harness.key}": ${error.message}`),
            ),
          ),
        );
      }
      // A subagent's environment is its pinned harness plus the profile's current overlay, in its
      // own directory; a save must reach those too.
      const records = yield* listInstances(changeDir(change));
      for (const record of records) {
        // A pinned subagent only depends on its harness's chain. A legacy record has no key: its
        // launch resolves the profile's harness (or the fallback chain), so regenerate it rather
        // than leave it stale.
        if (record.harnessProfileKey !== undefined) {
          const pinned = resolveHarnessProfileByKey(discovery, record.harnessProfileKey);
          if (Result.isFailure(pinned) || !pinned.success.chain.some((link) => affected.has(link.key))) {
            continue;
          }
        }
        yield* subagentHarnessProfileLaunch(change, record).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              console.error(`could not regenerate subagent "${record.id}": ${error.message}`),
            ),
          ),
        );
      }
    }
  });

/** What the page lists: the shipped profiles, the global ones, and each workspace's own. */
export const harnessProfileFiles = (): Effect.Effect<HarnessProfileFilesResponseDto> =>
  Effect.map(files.list(), keyedPage);

/** Write one harness profile file, refusing anything that is not a profile. */
export const writeHarnessProfileFile = (
  body: ProfileFileWriteDto,
): Effect.Effect<HarnessProfileFilesResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    const page = yield* files.write(body.scope, body.workspace, body.id, body.text);
    yield* regenerateAffected([affectedKey(body.scope, body.id, body.workspace)]);
    return keyedPage(page);
  });

/** Delete one harness profile file. Deleting a shadowing copy brings the shipped one back. */
export const deleteHarnessProfileFile = (
  ref: ProfileFileRefDto,
): Effect.Effect<HarnessProfileFilesResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    const page = yield* files.remove(ref.scope, ref.workspace, ref.id);
    yield* regenerateAffected([affectedKey(ref.scope, ref.id, ref.workspace)]);
    return keyedPage(page);
  });

/** The change's repository harness-profile files, one block per checkout. */
export const repositoryHarnessProfileFiles = (
  change: Change,
): Effect.Effect<HarnessProfileRepositoryFilesResponseDto> =>
  Effect.map(files.listRepositories(change), keyedRepositories);

export const writeRepositoryHarnessProfileFile = (
  change: Change,
  body: ProfileRepositoryFileWriteDto,
): Effect.Effect<HarnessProfileRepositoryFilesResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    const page = yield* files.writeRepository(change, body.repository, body.id, body.text);
    yield* regenerateAffected([affectedKey("repository", body.id, body.repository)]);
    return keyedRepositories(page);
  });

export const deleteRepositoryHarnessProfileFile = (
  change: Change,
  ref: ProfileRepositoryFileRefDto,
): Effect.Effect<HarnessProfileRepositoryFilesResponseDto, BadRequestError> =>
  Effect.gen(function* () {
    const page = yield* files.removeRepository(change, ref.repository, ref.id);
    yield* regenerateAffected([affectedKey("repository", ref.id, ref.repository)]);
    return keyedRepositories(page);
  });
