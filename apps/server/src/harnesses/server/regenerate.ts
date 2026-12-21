/** Regenerating the harness environments a configuration file reaches, after it is saved, moved
 * or deleted: the next `pi` start in an existing shell already has the new file; a launch
 * regenerates again regardless.
 */
import { lstat } from "node:fs/promises";
import { Effect, Result } from "effect";

import { resolveHarnessProfileByKey } from "@corvi/agents/harness-profile-discovery";
import { generatedEnvironmentDir, harnessProfileScopeRoot } from "@corvi/agents/environment-generation";
import { listInstances } from "@corvi/agents/node";
import { implementationOf } from "./implementation.ts";
import { stateDir } from "@corvi/configuration/node";
import type { ScopedSource } from "@corvi/markdown/scoped";
import { changeDir, listChanges } from "../../change/server/index.ts";
import { corviSkillsFor, subagentHarnessProfileLaunch } from "./env.ts";
import {
  harnessProfileDiscoveryFor,
  harnessProfileRootsFor,
  selectedHarnessProfileKey,
} from "./selection.ts";

/** Regenerate the user/subagent environments of every active change whose selection reaches one
 * of the saved files. Best-effort: a save must not fail because another change's environment
 * could not be written; the next launch tries again. */
const exists = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise(() => lstat(path)).pipe(
    Effect.map(() => true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** A harness profile a move gave a new identity: shells started before it still point at the
 * directory of its old one, so that directory is written from the moved file too, until they
 * restart (a launch uses the new one). */
export type MovedHarnessProfile = {
  readonly from: { readonly source: ScopedSource; readonly origin?: string; readonly id: string };
  readonly to: string;
};

/** Regenerate every environment the change currently has state for — the selected ones, dialog
 * windows on any harness, and pinned subagents' own overlay directories — plus any whose chain
 * reaches a saved file. Best-effort: a save must not fail because another environment could not be
 * written; the next launch tries again. */
export const regenerateAffected = (
  keys: readonly string[] | "all",
  moved: readonly MovedHarnessProfile[] = [],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    // A folder moved or deleted may have held any profile: everything is affected.
    const all = keys === "all";
    const affected = new Set(all ? [] : keys);
    const reaches = (key: string): boolean => all || affected.has(key);
    const changes = yield* listChanges();
    for (const change of changes) {
      if (change.completedAt !== undefined) continue;
      const discovery = yield* harnessProfileDiscoveryFor(change);
      const roots = yield* Effect.map(harnessProfileRootsFor(change), (found) => found.bases);
      const corviSkills = yield* corviSkillsFor(change);
      const selected = new Set([
        selectedHarnessProfileKey(change, discovery, "user"),
        selectedHarnessProfileKey(change, discovery, "subagents"),
      ]);
      // Every profile that reads, a shadowed one too: a selection or a chain can name it by its key.
      for (const found of discovery.all) {
        const resolved = resolveHarnessProfileByKey(discovery, found.key);
        if (Result.isFailure(resolved)) continue;
        const harness = resolved.success;
        // Only a harness with a generated environment has a directory: the others get their
        // settings at launch.
        const generator = implementationOf(harness.harness).generatedEnvironment;
        if (generator === undefined) continue;
        const dir = generatedEnvironmentDir(stateDir(), change.id, harness);
        const chainAffected = harness.chain.some((link) => reaches(link.key));
        if (!selected.has(harness.key) && !chainAffected && !(yield* exists(dir))) continue;
        const scopeBase = harnessProfileScopeRoot(harness, roots);
        const before = moved
          .filter((one) => one.to === harness.key)
          .map((one) => generatedEnvironmentDir(stateDir(), change.id, one.from));
        for (const target of [dir, ...before]) {
          if (target !== dir && !(yield* exists(target))) continue;
          yield* generator
            .generate({
              stateDir: stateDir(),
              changeId: change.id,
              harnessProfile: harness,
              ...(scopeBase === undefined ? {} : { scopeBase }),
              ...(target === dir ? {} : { dir: target }),
              corviSkills,
            })
            .pipe(
              Effect.catch((error) =>
                Effect.sync(() =>
                  console.error(`could not regenerate harness "${harness.key}": ${error.message}`),
                ),
              ),
            );
        }
      }
      // A subagent's environment is its pinned harness plus the profile's current overlay, in its
      // own directory; a save must reach those too.
      const records = yield* listInstances(changeDir(change));
      for (const record of records) {
        // A pinned subagent depends on its harness's chain and its own profile, whose fields it
        // overlays. A legacy record has no key: its launch resolves the profile's harness (or the
        // fallback chain), so regenerate it rather than leave it stale.
        if (record.harnessProfileKey !== undefined && !reaches(record.profile)) {
          const pinned = resolveHarnessProfileByKey(discovery, record.harnessProfileKey);
          if (Result.isFailure(pinned) || !pinned.success.chain.some((link) => reaches(link.key))) {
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
