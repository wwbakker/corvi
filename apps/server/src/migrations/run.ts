import { dirname } from "node:path";
import { Effect } from "effect";

import type { ConfigFile } from "@corvi/configuration/config";
import { workspacesDataDir } from "@corvi/configuration/node";
import { errorDetail } from "../capabilities/effect/support.ts";
import { changePairs } from "../change/server/index.ts";
import { configFileIntact, configPath, mutateConfigFile } from "../workspace/server/index.ts";
import type { Migration, Places } from "./migration.ts";

/** The ids the config file records. Anything else a hand edit left there reads as none. */
const recorded = (config: ConfigFile): readonly string[] =>
  Array.isArray(config.migrations)
    ? config.migrations.filter((id: unknown): id is string => typeof id === "string")
    : [];

/** The migrations not recorded as done, in list order. A recorded id the list does not have (a newer
 * Corvi's, or one since deleted) means nothing here. */
export const pendingMigrations = (
  config: ConfigFile,
  migrations: readonly Migration[],
): readonly Migration[] => {
  const done = new Set(recorded(config));
  return migrations.filter(({ id }) => !done.has(id));
};

type Outcome = {
  readonly done: readonly string[];
  readonly left: readonly MigrationReport[];
  readonly failed?: { readonly id: string; readonly error: unknown };
};

/** What a person should know of a migration, as a sentence each for a title and its detail: it failed, or
 * it left something that has no equal. */
export type MigrationReport = { readonly title: string; readonly detail: string };

/** Run what is pending on `config`, each on what the one before it answered, up to the first that
 * fails. The config that comes back records the ones that were done. */
const migrate = (
  config: ConfigFile,
  migrations: readonly Migration[],
  places: Places,
): { readonly write: ConfigFile; readonly result: Outcome } => {
  let write = config;
  const done: string[] = [];
  const left: MigrationReport[] = [];
  for (const { id, run } of pendingMigrations(config, migrations)) {
    try {
      // Kept only when it is done: one that fails is run again, and says it then.
      const said: MigrationReport[] = [];
      const next = run(write, places, (title, detail) => said.push({ title, detail }));
      left.push(...said);
      write = { ...next, migrations: [...recorded(next), id] };
      done.push(id);
    } catch (error) {
      return { write, result: { done, left, failed: { id, error } } };
    }
  }
  return { write, result: { done, left } };
};

/** Where this server's data is. */
export const installedPlaces = (): Places => ({
  configDir: dirname(configPath()),
  changeRoots: changePairs(),
  workspacesDataDir: workspacesDataDir(),
});

/** At server start, before anything reads the data: run every pending migration, once. The config
 * file is written one time for all of them, so `config.json.bak` is the file from before.
 *
 * Never fails: a server that does not start helps nobody convert anything. A migration that failed is
 * said on stderr and answered, with the ones after it left for the next start, and so is what one left as
 * it was. A config file that does
 * not read is left alone until it is fixed. */
export const runMigrations = (
  migrations: readonly Migration[],
  places: () => Places,
): Effect.Effect<readonly MigrationReport[]> =>
  Effect.gen(function* () {
    if (!(yield* configFileIntact())) {
      console.error(`${configPath()} cannot be read as a config file: no migration was run.`);
      return [];
    }
    const { done, left, failed } = yield* mutateConfigFile((config) => migrate(config, migrations, places()));
    if (done.length > 0) console.log(`migrated: ${done.join(", ")}`);
    for (const { title, detail } of left) console.error(`${title}. ${detail}`);
    if (failed === undefined) return left;
    const title = `The migration ${failed.id} failed and is tried again at the next start`;
    console.error(`${title}, with any after it:`, failed.error);
    return [...left, { title, detail: errorDetail(failed.error, "no reason given") }];
  }).pipe(
    Effect.catchDefect((defect) =>
      Effect.sync(() => {
        const title = "The migrations could not be recorded and are tried again at the next start";
        console.error(`${title}:`, defect);
        return [{ title, detail: errorDetail(defect, "no reason given") }];
      }),
    ),
  );
