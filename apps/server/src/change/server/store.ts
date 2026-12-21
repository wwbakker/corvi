/**
 * Server-side change storage bound to the active workspace configuration roots.
 *
 * All record, sidecar, extension-file and locking semantics live in `@corvi/changes/node`; this
 * module only resolves the current configured root pairs and default change/archive directories.
 */
import { join } from "node:path";
import type { Effect } from "effect";
import {
  CORE_SIDECARS,
  listChangeExtensionFiles,
  listChangeRecords,
  listChangeRecordsStrict,
  locateChangeDir,
  readChangeExtensionFile,
  readChangeRecord,
  readChangeSidecar,
  setChangeExtensionData,
  writeChangeExtensionFile,
  writeChangeRecord,
  writeChangeRecordAt,
  writeChangeSidecar,
  type RootPair,
} from "@corvi/changes/node";
import type { Change } from "@corvi/changes/record";
import type { ChangeConflict, ChangeFormatTooNew } from "@corvi/changes/errors";
import type { BadRequestError, DecodeError, InternalError, NotFoundError } from "@corvi/contracts/errors";
import { runtimeConfig, workspaceById, settingsOf } from "../../workspace/server/index.ts";

export { CORE_SIDECARS };

/** One scope's changes root and archive root. */
export type ChangeRoots = RootPair;

/** Every scope's roots — the global level's and each workspace's, duplicates folded. */
export const changePairs = (): readonly ChangeRoots[] => {
  const pairs: ChangeRoots[] = [];
  const add = (workspace: Parameters<typeof settingsOf>[0]): void => {
    const settings = settingsOf(workspace);
    const pair = { root: settings.changesRoot, archiveRoot: settings.archiveRoot };
    if (!pairs.some((one) => one.root === pair.root && one.archiveRoot === pair.archiveRoot)) {
      pairs.push(pair);
    }
  };
  add(undefined);
  for (const workspace of runtimeConfig().workspaces) add(workspace);
  return pairs;
};

/** Where a change without a workspace lives and is created. */
export const root = (): string => settingsOf(workspaceById()).changesRoot;

/** The archive beside `root()`. */
export const archiveRoot = (): string => settingsOf(workspaceById()).archiveRoot;

/** Where one change's directory is created: its workspace's changes root, named after the change. */
export const changeDir = (change: { readonly id: string; readonly workspace?: string }): string =>
  join(settingsOf(workspaceById(change.workspace)).changesRoot, change.id);

/** Where one change travels to when it is done: its workspace's archive root. */
export const archiveDir = (change: { readonly id: string; readonly workspace?: string }): string =>
  join(settingsOf(workspaceById(change.workspace)).archiveRoot, change.id);

/** Where a change's directory is now — active or archived — or null when absent. */
export const currentDirOf = (id: string): Effect.Effect<string | null> => locateChangeDir(changePairs(), id);

export const readChange = (id: string): Effect.Effect<Change | null, DecodeError> =>
  readChangeRecord(changePairs(), id);

export const writeChange = (change: Change): Effect.Effect<Change, ChangeFormatTooNew> =>
  writeChangeRecord(changePairs(), changeDir, change);

export const writeChangeAt = (
  change: Change,
  expectedRevision: number,
): Effect.Effect<Change, ChangeFormatTooNew | ChangeConflict | DecodeError> =>
  writeChangeRecordAt(changePairs(), changeDir, change, expectedRevision);

export const readSidecar = (id: string, name: string): Effect.Effect<string> =>
  readChangeSidecar(changePairs(), id, name);

export const writeSidecar = (
  id: string,
  name: string,
  text: string,
  options: { readonly atomic?: boolean } = {},
): Effect.Effect<void, ChangeFormatTooNew> =>
  writeChangeSidecar(changePairs(), changeDir, id, name, text, options);

export const listExtensionFiles = (change: Change, name: string): Effect.Effect<string[], BadRequestError> =>
  listChangeExtensionFiles(changePairs(), changeDir, change, name);

export const readExtensionFile = (
  change: Change,
  name: string,
  path: string,
): Effect.Effect<string, BadRequestError | NotFoundError> =>
  readChangeExtensionFile(changePairs(), changeDir, change, name, path);

export const writeExtensionFile = (
  change: Change,
  name: string,
  path: string,
  text: string,
): Effect.Effect<void, BadRequestError | ChangeFormatTooNew> =>
  writeChangeExtensionFile(changePairs(), changeDir, change, name, path, text);

export const setExtensionData = (
  change: Change,
  name: string,
  data: unknown,
): Effect.Effect<Change, ChangeFormatTooNew | DecodeError | NotFoundError> =>
  setChangeExtensionData(changePairs(), changeDir, change, name, data);

export const listChanges = (): Effect.Effect<Change[]> => listChangeRecords(changePairs());

export const listChangesStrict = (): Effect.Effect<Change[], DecodeError | InternalError> =>
  listChangeRecordsStrict(changePairs());
