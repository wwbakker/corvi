/**
 * The one-time retirement of Global for configuration files. Global was the five folders beside
 * the config file (`actions/`, `harnesses/`, `subagents/`, `workflow-steps/`,
 * `workflow-templates/`); now a file is a workspace's or a repository's, and what Corvi ships is
 * read where it ships.
 *
 * At server start, once (`globalFilesRetired` in the config file):
 *
 * 1. The legacy `ideationPrompt` setting becomes the body of `brief.prompt.md`, as it always did:
 *    the top layer's into Global's brief (copied on below), a workspace's into its own.
 * 2. Each Global file is sorted: one at a shipped file's place whose text is a text Corvi once
 *    shipped (`ONCE_SHIPPED`) was never edited, and is dropped — the built-in says the same. Every
 *    other one is the user's.
 * 3. The user's files are copied, at the same path, into every local workspace on this server. A
 *    workspace that has a file of that type and identity already keeps its own: it shadowed
 *    Global's. A file at a shipped file's place (`workflow-steps/plan.step.md`) — Global's edited
 *    copy, or a workspace's own that shadowed it — goes at the built-in's name instead
 *    (`plan.step.md`), the identity that shadows the built-in now.
 * 4. Every stored reference that named a Global file (`global:…`, or `builtin:…` for a kind that
 *    used to be copied into Global, or a path or name that Global answered) is rewritten to name
 *    what it should now: `workspace:<identity>` for a copied file, `builtin:<name>` for a dropped
 *    one. One written as a path or name is left as written when it still names that file.
 * 5. What is left of Global's folders is moved to `global-retired/` beside the config file, unread.
 *
 * Runs after the type extensions are given (`settings/server/typedFiles.ts`), so a machine coming
 * from before them is converted in one start. A remote server does the same over its own
 * workspaces when it starts on this version. A config file that does not read is left alone, and
 * said so: the retirement runs on the first start after it is fixed.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Effect, Schema } from "effect";

import { builtinScriptsAndPromptsDir } from "@corvi/scripts-and-prompts/node";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { WorkspaceId } from "@corvi/contracts/config";
import { nameOfIdentity, type ConfigFileType } from "@corvi/contracts/config-files";
import type { ConfigFile } from "@corvi/configuration/config";
import { resolveReference, type ReferenceMatch, type ScopedFileInput } from "@corvi/markdown/scoped";
import {
  builtinRoots,
  readRoot,
  workspaceConfigRoot,
  type TypedFile,
} from "../../capabilities/configFiles.ts";
import { withTypedFiles } from "../../settings/server/typedFiles.ts";
import { readFile as readConfigFile } from "../../workspace/server/config.ts";
import { configFileIntact, configPath, updateConfigFile, workspaces } from "../../workspace/server/index.ts";
import { rewriteStoredReferences, storedReferences, type StoredReference } from "./references.ts";

/** Global's folders, beside the config file. */
const GLOBAL_FOLDERS = ["actions", "harnesses", "subagents", "workflow-steps", "workflow-templates"] as const;

/** Where Global's leftovers go, beside the config file. */
export const RETIRED_GLOBAL_DIR = "global-retired";

/**
 * Every text of every shipped file that was ever copied into Global, by its place there and the
 * SHA-256 of the file. A Global file with one of these was never edited. Frozen: no file is copied
 * into Global any more.
 */
const ONCE_SHIPPED: Readonly<Record<string, readonly string[]>> = {
  "actions/brief.prompt.md": [
    "43458547bad9fcf54910a75b5f75aee4f08b675b6f310d88b76c8e7f9970b58b",
    "4c3921654388291eec2e9e86087d141c621f1d91f4a472d348d211c77590f070",
  ],
  "actions/workflow.prompt.md": [
    "35d9397d4894da6a88fae1b3c51c450d6690d74193368b63ef359981ea906e95",
    "630dec4f02c65207044953edb0fd8e49b4ecc0fb8d0bec98115b14387e0493cb",
    "4313a085a9f60a06e6fa1654bfc1077d2f6dc68a13c5b8ae846211b9fbfaa2bf",
  ],
  "workflow-templates/feature.workflow.yaml": [
    "beafed50696e0f6b8dc5e329d0b87ecf08ff3dceafbed7c90e2398969e78da60",
    "0c3a6a2da27228a4b9ebe28211feaf99fd98c60c27ab02cbcf8b389bf098dfaa",
    "658532d6433326babbde7ae46579d0983b7528642b555a167026d9703f091a0c",
  ],
  "workflow-steps/agent-review.step.md": [
    "6aa0ce202c1c849757dd03d879c339d0c6a441044cc3ce4ddb511e17eceb9d3a",
    "5287e64b55fe038cf5b1abfbb87a7a7d76a494f525023ee84a27c2a4658f9bcb",
    "961be848bed11400e3622e39547e63a16bc5ab1bb0bf4c595cf6b12bf743990f",
    "f0e8214cee1afa71c666aec77f75ec0ffc8ae5efdc92ff5bc34e200afd4a2c00",
    "d322a8b37a8ea429d17923a9710d1074ed448db7ac23de60ee7456d1b321f760",
    "806525e46d872a4d28f233c8829b83e8412bf75cca5d5aa4756757044c3ee85a",
    "1195c485d6962b7ff60aeade06fe76aa23b535441a9a7f14b6792c5456482647",
    "27f973403ce0ea68156f1163afc509739eb51e5c6ef70422b5e6a50e07ee78c7",
  ],
  "workflow-steps/commit-pr-checks.step.md": [
    "f9c6d79f987cada79880e6fac5b7956cfb20efabd38c372572e0c1b8c8b52cb0",
    "8932b0a33a96a0f0dfedb845ddd9ca52e0b3275fc9fc8afe666dec32535c95b7",
    "143f73995d9ef15ee4147076094eb84fda88a249576f11b01122e25104b1f1e3",
    "53ca4521611ac770c21fc0ddb41e64e272f454bd5adc7cb658f88c02e06c935e",
    "646ee28286c89efacfbc95a39f51f0e09bcee2cb636cc6a7d3055c1123f0924c",
    "4a0c26f5a888245b0dc1e4ae92582575cc1918c6abba4ede9b8eb8a2b227ee39",
  ],
  "workflow-steps/human-review.step.md": [
    "b28bf79c6b5b249fe7b12354ef335b7496b48cea53d189e0880879a9e5f5b528",
    "ef5c7be79cd67cfde49716b171a7a53dc3fe98ba8309e758f2bbb6e229f914f5",
  ],
  "workflow-steps/implement.step.md": [
    "4949c6fad0115e3ba6e30a5759727912631164be56ec8ff4e97b626b37e720de",
    "8b68e4d6f3eb4bde179e1e45b9d3355aba2fead7d409bc7803c34f60cc376c31",
  ],
  "workflow-steps/new.step.md": ["2f75613d940c7def189c035608496bc265de7539c63c2f35c4a3284f7869e964"],
  "workflow-steps/plan.step.md": [
    "bdf82f57f5733291b032898b06bd4186f3f64641c8d559a75de485e36601fb3e",
    "54f395591a3ce3dd4c680fba3554cfae9d09f272a2d397ea8ca845a84808fa3d",
    "37271e492d553a31434dd240afce79b9003fb5e34f7abea8af1bc90a63c29413",
    "23bef83eb7b84871b40b300191e8ef3e3096a6dc4a11da15f234aeeea6520f60",
    "ad1bec785974f8f6ea9c46177e961f6300d90b8e7355af815c3727b571612ce6",
  ],
  "subagents/reviewer.subagent.md": ["077291daffc3d2ed665f9be414f33461a77cee4c017ee57a73a832c2a582c952"],
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A file to resolve against: a typed file's place, as the resolver takes it. */
type Place = { readonly file: ScopedFileInput; readonly type: ConfigFileType };

const placeOf = (file: Pick<TypedFile, "id" | "source" | "type">): Place => ({
  file: { id: file.id, source: file.source },
  type: file.type,
});

/** A file at a shipped file's place (`workflow-steps/plan.step.md`) shadowed that shipped file;
 * now the shipped files are flat, it does so at the built-in's name (`plan.step.md`). Any other
 * file keeps its path. */
const shadowPlaceOf = (
  file: Pick<TypedFile, "id" | "relative">,
): { readonly relative: string; readonly id: string } =>
  ONCE_SHIPPED[file.relative] === undefined
    ? { relative: file.relative, id: file.id }
    : { relative: basename(file.relative), id: nameOfIdentity(file.id) };

/** A Global file, sorted. */
type GlobalFile = TypedFile & {
  /** Its place's file never edited: what it names now is the built-in of this name. */
  readonly unedited: boolean;
  /** Where its copy goes in a workspace, and the identity it has there. */
  readonly copy: { readonly relative: string; readonly id: string };
};

const of = (places: readonly Place[], type: ConfigFileType): readonly Place[] =>
  places.filter((place) => place.type === type);

/** One match, or none. */
const single = <E>(match: ReferenceMatch<E>): E | undefined =>
  match.kind === "one" ? match.entry : undefined;

/** What a reference named before the retirement, read as the old sources did: a workspace's
 * file, a Global one, or nothing this retirement changes (a built-in harness profile, a
 * repository's file, an ambiguous or unresolved reference). */
const namedBefore = (
  reference: StoredReference,
  workspaceFiles: readonly Place[],
  global: readonly GlobalFile[],
):
  | { readonly kind: "workspace"; readonly id: string }
  | { readonly kind: "global"; readonly file: GlobalFile }
  | undefined => {
  const value = reference.value;
  // Global's files as one source of their own: within a source, the rules are the same.
  const globalPlaces = global
    .filter((file) => file.type === reference.type)
    .map((file) => ({ file: { id: file.id, source: "workspace" as const }, global: file }));
  const inGlobal = (rest: string): GlobalFile | undefined =>
    single(resolveReference(globalPlaces, `workspace:${rest}`))?.global;
  if (value.startsWith("global:")) {
    const file = inGlobal(value.slice("global:".length));
    return file === undefined ? undefined : { kind: "global", file };
  }
  if (value.startsWith("builtin:")) {
    // Only the harness profiles were read where they ship: a built-in of another kind was its
    // Global copy.
    if (reference.type === "harness") return undefined;
    const file = inGlobal(value.slice("builtin:".length));
    return file === undefined ? undefined : { kind: "global", file };
  }
  if (value.startsWith("repository:")) return undefined;
  const own = resolveReference(of(workspaceFiles, reference.type), value);
  if (own.kind === "one") return { kind: "workspace", id: own.entry.file.id };
  if (own.kind === "ambiguous" || value.startsWith("workspace:")) return undefined;
  const file = inGlobal(value);
  return file === undefined ? undefined : { kind: "global", file };
};

/** What a stored reference reads once Global is gone, or undefined when it stays as written. */
const rewriteOf = (
  reference: StoredReference,
  before: readonly Place[],
  after: readonly Place[],
  global: readonly GlobalFile[],
  /** A workspace's own files moved to a built-in's name: their identities before, and after. */
  moved: ReadonlyMap<string, string>,
): string | undefined => {
  const named = namedBefore(reference, before, global);
  if (named === undefined) return undefined;
  const target: ScopedFileInput =
    named.kind === "workspace"
      ? { id: moved.get(named.id) ?? named.id, source: "workspace" }
      : named.file.unedited
        ? { id: nameOfIdentity(named.file.id), source: "builtin" }
        : { id: named.file.copy.id, source: "workspace" };
  const key = `${target.source}:${target.id}`;
  if (reference.value === key) return undefined;
  // A path or a name is kept while it names that file alone.
  const now = single(resolveReference(of(after, reference.type), reference.value));
  if (
    !reference.value.startsWith("global:") &&
    !reference.value.startsWith("builtin:") &&
    now !== undefined &&
    now.file.source === target.source &&
    now.file.id === target.id
  ) {
    return undefined;
  }
  return key;
};

// --- Files -----------------------------------------------------------------------------------

/** Owner-only, like the config file and every file the pages write. */
const writeOwnerOnly = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

const readIfThere = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** The shipped brief with another body: the legacy setting's text under the brief's frontmatter. */
const briefWith = (body: string): string => {
  const shipped = readFileSync(join(builtinScriptsAndPromptsDir(), "brief.prompt.md"), "utf8");
  const split = splitFrontmatter(shipped);
  return split === undefined ? body : `---\n${split.frontmatter}\n---\n${body}`;
};

/** Move one layer's `ideationPrompt` into a `brief.prompt.md`, unless that file is already the
 * user's: missing, or still a text Corvi shipped, it takes the prompt. */
const retirePrompt = (prompt: unknown, briefPath: string): void => {
  if (typeof prompt !== "string" || prompt.trim() === "") return;
  const existing = readIfThere(briefPath);
  if (existing === undefined || (ONCE_SHIPPED["actions/brief.prompt.md"] ?? []).includes(sha256(existing)))
    writeOwnerOnly(briefPath, briefWith(prompt));
};

/** Every typed file of Global's folders, its identity with its folder (`harnesses/normaal`). */
const globalFiles = (configDir: string): Effect.Effect<readonly GlobalFile[]> =>
  Effect.map(
    Effect.forEach(GLOBAL_FOLDERS, (folder) =>
      Effect.map(readRoot({ source: "workspace", directory: join(configDir, folder) }), (files) =>
        files.map((file): GlobalFile => {
          const relative = `${folder}/${file.relative}`;
          const id = `${folder}/${file.id}`;
          return {
            ...file,
            id,
            relative,
            unedited: file.readable && (ONCE_SHIPPED[relative] ?? []).includes(sha256(file.text)),
            copy: shadowPlaceOf({ id, relative }),
          };
        }),
      ),
    ),
    (all) => all.flat(),
  );

const isEmptyDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
};

/** Remove the folders `path` leaves empty, up to (not including) `stop`. */
const pruneEmpty = (path: string, stop: string): void => {
  let dir = dirname(path);
  while (dir.startsWith(stop) && dir !== stop && isEmptyDirectory(dir)) {
    rmdirSync(dir);
    dir = dirname(dir);
  }
};

/** Drop the unedited copies, and move what is left of each Global folder to `global-retired/`. */
const clearGlobal = (configDir: string, global: readonly GlobalFile[]): void => {
  for (const file of global.filter((one) => one.unedited)) {
    try {
      unlinkSync(file.path);
      pruneEmpty(file.path, configDir);
    } catch (error) {
      console.error(`${file.path}: the untouched copy of a built-in could not be removed: ${String(error)}`);
    }
  }
  for (const folder of GLOBAL_FOLDERS) {
    const from = join(configDir, folder);
    if (!existsSync(from)) continue;
    if (isEmptyDirectory(from)) {
      rmdirSync(from);
      continue;
    }
    const to = join(configDir, RETIRED_GLOBAL_DIR, folder);
    if (existsSync(to)) {
      console.error(`${from} was left where it is: ${to} is already there. Corvi no longer reads it.`);
      continue;
    }
    try {
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    } catch (error) {
      console.error(`${from} could not be moved to ${to}: ${String(error)}. Corvi no longer reads it.`);
    }
  }
};

/** The config file once retired: the record set, the legacy prompt and the copy record gone. */
const retired = (current: ConfigFile): ConfigFile => {
  const {
    ideationPrompt: _prompt,
    builtinsCopied: _copied,
    ...rest
  } = current as ConfigFile & {
    readonly builtinsCopied?: unknown;
  };
  // The entries go back as they came (mangled ones untouched), each without the legacy prompt.
  const workspaces = current.workspaces?.map((workspace: unknown) => {
    if (typeof workspace !== "object" || workspace === null) return workspace;
    const settings = (workspace as { settings?: unknown }).settings;
    if (typeof settings !== "object" || settings === null || !("ideationPrompt" in settings))
      return workspace;
    const { ideationPrompt: _ideation, ...kept } = settings as { ideationPrompt?: unknown };
    const { settings: _settings, ...without } = workspace as Record<string, unknown>;
    return Object.keys(kept).length === 0 ? without : { ...without, settings: kept };
  }) as ConfigFile["workspaces"];
  return { ...rest, ...(workspaces === undefined ? {} : { workspaces }), globalFilesRetired: true };
};

// --- The retirement --------------------------------------------------------------------------

/** Retire Global's configuration files, once: see the module's comment. */
export const retireGlobalFiles: Effect.Effect<void> = Effect.gen(function* () {
  if (!(yield* configFileIntact())) {
    console.error(
      `${configPath()} does not read: the configuration files were not converted. They are, on the first start after it is fixed.`,
    );
    return;
  }
  const configDir = dirname(configPath());
  yield* updateConfigFile((current) => withTypedFiles(current, configDir));
  const config = yield* readConfigFile();
  if (config.globalFilesRetired === true) return;

  // 1. The legacy prompt, where it always went.
  retirePrompt(config.ideationPrompt, join(configDir, "actions", "brief.prompt.md"));
  for (const entry of config.workspaces ?? []) {
    const { id, settings } = entry as { id?: unknown; settings?: { ideationPrompt?: unknown } };
    if (Schema.is(WorkspaceId)(id))
      retirePrompt(settings?.ideationPrompt, join(configDir, "workspaces", id, "brief.prompt.md"));
  }

  // 2. Global's files, sorted.
  const global = yield* globalFiles(configDir);
  const builtins = (yield* Effect.forEach(builtinRoots(), readRoot)).flat().map(placeOf);
  const local = workspaces().filter((one) => !one.remote);

  // 3. The user's files into every workspace that does not have its own; a workspace's own file at
  // a shipped file's place to the built-in's name, which it shadows there.
  const before = new Map<string, readonly Place[]>();
  const moved = new Map<string, ReadonlyMap<string, string>>();
  for (const workspace of local) {
    const root = workspaceConfigRoot(workspace);
    const read = yield* readRoot(root);
    before.set(workspace.id, read.map(placeOf));
    const movedHere = new Map<string, string>();
    for (const mine of read) {
      const place = shadowPlaceOf(mine);
      if (place.relative === mine.relative) continue;
      if (read.some((other) => other.type === mine.type && other.id === place.id)) {
        console.error(`${mine.path}: left where it is, beside its own ${place.relative}`);
        continue;
      }
      try {
        renameSync(mine.path, join(root.directory, place.relative));
        pruneEmpty(mine.path, root.directory);
        movedHere.set(mine.id, place.id);
      } catch (error) {
        console.error(`${mine.path} could not be moved to ${place.relative}: ${String(error)}`);
      }
    }
    moved.set(workspace.id, movedHere);
    const own = read.map((mine) => ({ type: mine.type, id: movedHere.get(mine.id) ?? mine.id }));
    for (const file of global.filter((one) => !one.unedited && one.readable)) {
      if (own.some((mine) => mine.type === file.type && mine.id === file.copy.id)) {
        console.error(
          `${file.path}: workspace ${workspace.id} has its own ${file.copy.relative}, which it reads as before`,
        );
        continue;
      }
      writeOwnerOnly(join(root.directory, file.copy.relative), file.text);
    }
  }
  const after = new Map<string, readonly Place[]>();
  for (const workspace of local) {
    after.set(workspace.id, [...(yield* readRoot(workspaceConfigRoot(workspace))).map(placeOf), ...builtins]);
  }
  // The top layer of settings is every workspace's: read as a workspace with only Global's files.
  const topBefore: readonly Place[] = [];
  const topAfter: readonly Place[] = [
    ...global
      .filter((one) => !one.unedited)
      .map((file) => placeOf({ ...file, id: file.copy.id, source: "workspace" })),
    ...builtins,
  ];

  // 4. Every stored reference, read before and after.
  const rewrites: { reference: StoredReference; rewritten: string }[] = [];
  for (const reference of yield* storedReferences()) {
    const was = reference.workspace === undefined ? topBefore : (before.get(reference.workspace) ?? []);
    const is = reference.workspace === undefined ? topAfter : (after.get(reference.workspace) ?? builtins);
    const rewritten = rewriteOf(
      reference,
      was,
      is,
      global,
      (reference.workspace === undefined ? undefined : moved.get(reference.workspace)) ?? new Map(),
    );
    if (rewritten !== undefined) rewrites.push({ reference, rewritten });
  }
  yield* rewriteStoredReferences(rewrites);
  for (const { reference, rewritten } of rewrites) {
    console.error(`${reference.where}: "${reference.value}" now reads "${rewritten}"`);
  }

  // 5. Global's folders cleared, and the record written.
  clearGlobal(configDir, global);
  yield* updateConfigFile(retired);
  if (global.some((one) => !one.unedited)) {
    console.error(
      `Global's configuration files were copied into each workspace; the originals are in ${join(configDir, RETIRED_GLOBAL_DIR)}, which Corvi no longer reads`,
    );
  }
});
