/** What names a configuration file, and rewriting it when the file moves.
 *
 * A reference is a value that names a file of one type (`@corvi/markdown/scoped`'s three forms):
 *
 * - in a file: a workflow template's `step:` and `workflow:` (a block), a subagent or harness
 *   profile's `basedOnHarnessProfile:`, a design decision's `from:` ids (each names a principle or
 *   a decision: one namespace for both types);
 * - in a setting: the harness profile defaults, the orchestrator's harness profile, the default
 *   workflow — the config file's top layer and each workspace's own;
 * - in a change: its user and subagent harness profiles.
 *
 * Which ones a move looks at is the moved file's reach: a workspace's files, its own settings and
 * its changes for a workspace file; a checkout's files and its change's choices for a checkout's
 * file. The config file's top layer of settings applies to every workspace, so no one workspace's
 * move rewrites it. Each reference is read where it is used — a workspace's file sees built-in and
 * that workspace; a change's choice sees the change's sources — and counts when it names a moved
 * file now. Its rewrite keeps the form it was written in (`rewriteReference`).
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { parseWorkflowDefinition } from "@corvi/change-workflow/model";

import {
  CONFIG_FILE_LABELS,
  identityOf,
  typeOf,
  type ConfigFileType,
  type ConfigReference,
} from "@corvi/contracts/config-files";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { writeField, writeFrontmatterScalars, writeYamlScalars } from "@corvi/markdown/fields";
import {
  describeReferenceProblem,
  keyOf,
  resolveReference,
  rewriteReference,
  type ReferenceMatch,
  type ReferenceViewer,
  type ScopedFileInput,
} from "@corvi/markdown/scoped";
import { isFinished, type Change } from "@corvi/changes/record";
import type { ConfigFile } from "@corvi/configuration/config";
import {
  configSourcesFor,
  isOfRoot,
  readRoot,
  workspaceConfigRoot,
  workspaceConfigSources,
  type ConfigSourceRoot,
  type ConfigSources,
  type TypedFile,
} from "../../capabilities/configFiles.ts";
import { patchChange } from "../../change/routes.ts";
import { changeDir, currentDirOf, listChanges } from "../../change/server/index.ts";
import { listInstances, mutateRecord } from "@corvi/agents/node";
import { readFile as readConfigFile, updateConfigFile } from "../../workspace/server/config.ts";
import { reloadConfig, workspaceOf, workspaces } from "../../workspace/server/index.ts";
import { readSources, type ReadSources } from "./sources.ts";

/** Where a change's subagent records are: its directory now, archived or not. */
const recordsDirOf = (change: Change): Effect.Effect<string> =>
  Effect.map(currentDirOf(change.id), (dir) => dir ?? changeDir(change));

/** One reference as written, before it is resolved. */
type Written = {
  /** The types it can name: one, or a principle and a decision alike. */
  readonly types: readonly ConfigFileType[];
  readonly value: string;
  /** Where in the file: a YAML path in a template, a frontmatter field in a profile, a path into a
   * decision's frontmatter. */
  readonly at:
    | { readonly yaml: readonly (string | number)[] }
    | { readonly field: string }
    | { readonly frontmatter: readonly (string | number)[] };
};

const PRINCIPLE_TYPES: readonly ConfigFileType[] = ["principle", "decision"];

/** The references one file holds. */
const referencesIn = (file: Pick<TypedFile, "type" | "text">): readonly Written[] => {
  switch (file.type) {
    case "workflow": {
      // A template that does not parse names nothing: its own problems say why.
      const parsed = parseWorkflowDefinition(file.text);
      if (Result.isFailure(parsed)) return [];
      return parsed.success.steps.flatMap((step, index): Written[] => [
        ...(step.step === undefined
          ? []
          : [{ types: ["step" as const], value: step.step, at: { yaml: ["steps", index, "step"] } }]),
        ...(step.workflow === undefined
          ? []
          : [
              {
                types: ["workflow" as const],
                value: step.workflow,
                at: { yaml: ["steps", index, "workflow"] },
              },
            ]),
      ]);
    }
    case "subagent":
    case "harness": {
      const based = splitFrontmatter(file.text)?.fields as { basedOnHarnessProfile?: unknown } | undefined;
      return typeof based?.basedOnHarnessProfile === "string"
        ? [{ types: ["harness"], value: based.basedOnHarnessProfile, at: { field: "basedOnHarnessProfile" } }]
        : [];
    }
    case "principle":
    case "decision": {
      const from = (splitFrontmatter(file.text)?.fields as { from?: unknown } | undefined)?.from;
      if (!Array.isArray(from)) return [];
      return from.flatMap((entry: unknown, index): Written[] => {
        const id = typeof entry === "object" && entry !== null ? (entry as { id?: unknown }).id : undefined;
        return typeof id === "string" && id.trim() !== ""
          ? [{ types: PRINCIPLE_TYPES, value: id, at: { frontmatter: ["from", index, "id"] } }]
          : [];
      });
    }
    case "script":
    case "prompt":
    case "step":
      return [];
  }
};

/** A typed file as the resolver matches it. */
type Candidate = { readonly file: ScopedFileInput; readonly key: string; readonly typed: TypedFile };

const candidateOf = (typed: TypedFile): Candidate => ({
  file: typed,
  key: keyOf(typed.source, typed.origin, typed.id),
  typed,
});

/** Every typed file a context sees, by type, read once. */
type Seen = ReadonlyMap<ConfigFileType, readonly Candidate[]>;

/** What a context's references can name: the files its discoveries read as their type. */
const seenOf = (read: ReadSources): Seen => {
  const byType = new Map<ConfigFileType, Candidate[]>();
  for (const typed of read.files) {
    if (!read.counts(typed)) continue;
    byType.set(typed.type, [...(byType.get(typed.type) ?? []), candidateOf(typed)]);
  }
  return byType;
};

const seenIn = (sources: ConfigSources): Effect.Effect<Seen> => Effect.map(readSources(sources), seenOf);

/** Every file of the types a reference can name. */
const candidatesOf = (seen: Seen, types: readonly ConfigFileType[]): readonly Candidate[] =>
  types.flatMap((type) => seen.get(type) ?? []);

/** Where a reference is, and how to change it. */
type Holder =
  | { readonly kind: "file"; readonly file: TypedFile; readonly at: Written["at"] }
  | {
      readonly kind: "setting";
      /** The workspace whose layer holds it; the config file's top layer when absent. */
      readonly workspace?: string;
      readonly setting: "user" | "subagents" | "orchestrator" | "defaultWorkflow";
    }
  | {
      readonly kind: "change";
      readonly change: Change;
      readonly field: "userHarnessProfile" | "subagentHarnessProfile";
    }
  | {
      /** A subagent's record: the profile it runs and the harness profile it was pinned to. */
      readonly kind: "instance";
      readonly change: Change;
      readonly id: string;
      readonly field: "profile" | "harnessProfileKey";
    };

/** One reference found, read in its context. */
type Found = {
  readonly holder: Holder;
  readonly types: readonly ConfigFileType[];
  readonly value: string;
  readonly where: string;
  readonly viewer: ReferenceViewer | undefined;
  readonly seen: Seen;
};

const SETTING_LABELS: Readonly<Record<Extract<Holder, { kind: "setting" }>["setting"], string>> = {
  user: "the harness profile default for your panes",
  subagents: "the harness profile default for subagents",
  orchestrator: "the orchestrator's harness profile",
  defaultWorkflow: "the default workflow",
};

const SETTING_TYPES: Readonly<Record<Extract<Holder, { kind: "setting" }>["setting"], ConfigFileType>> = {
  user: "harness",
  subagents: "harness",
  orchestrator: "harness",
  defaultWorkflow: "workflow",
};

/** The settings one layer holds that name a file. */
const settingsOf = (
  layer:
    Pick<ConfigFile, "harnessProfileDefaults" | "orchestratorHarnessProfile" | "defaultWorkflow"> | undefined,
): readonly {
  readonly setting: Extract<Holder, { kind: "setting" }>["setting"];
  readonly value: string;
}[] => [
  ...(layer?.harnessProfileDefaults?.user
    ? [{ setting: "user" as const, value: layer.harnessProfileDefaults.user }]
    : []),
  ...(layer?.harnessProfileDefaults?.subagents
    ? [{ setting: "subagents" as const, value: layer.harnessProfileDefaults.subagents }]
    : []),
  ...(layer?.orchestratorHarnessProfile?.trim()
    ? [{ setting: "orchestrator" as const, value: layer.orchestratorHarnessProfile.trim() }]
    : []),
  ...(layer?.defaultWorkflow?.trim()
    ? [{ setting: "defaultWorkflow" as const, value: layer.defaultWorkflow.trim() }]
    : []),
];

const workspaceSources = (id: string): ConfigSources | undefined => {
  const workspace = workspaces().find((one) => one.id === id);
  return workspace === undefined || workspace.remote ? undefined : workspaceConfigSources(workspace);
};

/** The reach of one root: the references a move of its files must look at. */
export type Reach =
  | { readonly kind: "builtin" }
  | { readonly kind: "workspace"; readonly workspace: string }
  | { readonly kind: "checkout"; readonly change: Change; readonly repository: string };

/** Every reference in a reach, each read in its own context. */
const referencesOfReach = (reach: Reach): Effect.Effect<readonly Found[]> =>
  Effect.gen(function* () {
    const found: Found[] = [];
    const fileReferences = (
      root: ConfigSourceRoot,
      seen: Seen,
      viewer?: ReferenceViewer,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (const file of yield* readRoot(root)) {
          for (const written of referencesIn(file)) {
            found.push({
              holder: { kind: "file", file, at: written.at },
              types: written.types,
              value: written.value,
              where: file.relative,
              viewer: viewer ?? file,
              seen,
            });
          }
        }
      });
    const config = yield* readConfigFile().pipe(Effect.orElseSucceed((): ConfigFile => ({})));
    const settingReferences = (workspace: string | undefined, seen: Seen): void => {
      const layer =
        workspace === undefined
          ? config
          : (config.workspaces ?? []).find((one) => (one as { id?: unknown }).id === workspace)?.settings;
      for (const { setting, value } of settingsOf(layer)) {
        found.push({
          holder: { kind: "setting", ...(workspace === undefined ? {} : { workspace }), setting },
          types: [SETTING_TYPES[setting]],
          value,
          where:
            workspace === undefined
              ? `${SETTING_LABELS[setting]} (every workspace)`
              : `${SETTING_LABELS[setting]} (${workspace})`,
          viewer: undefined,
          seen,
        });
      }
    };
    // A change's choices, its subagents' records, and (`checkouts`) its checkouts' own files: what a
    // move in a workspace reaches in a change, read with the change's sources.
    const changeReferences = (
      change: Change,
      sources: ConfigSources,
      seen: Seen,
      checkouts: boolean,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (checkouts) {
          for (const root of sources.roots.filter((one) => one.source === "repository")) {
            yield* fileReferences(root, seen);
          }
        }
        for (const record of yield* listInstances(yield* recordsDirOf(change))) {
          const pins = [
            { field: "profile" as const, type: "subagent" as const, value: record.profile },
            {
              field: "harnessProfileKey" as const,
              type: "harness" as const,
              value: record.harnessProfileKey,
            },
          ];
          for (const { field, type, value } of pins) {
            if (value === undefined || value === "") continue;
            found.push({
              holder: { kind: "instance", change, id: record.id, field },
              types: [type],
              value,
              where: `change ${change.id}: subagent ${record.id}${field === "profile" ? "" : " (its harness)"}`,
              viewer: undefined,
              seen,
            });
          }
        }
        choiceReferences(change, seen);
      });
    const choiceReferences = (change: Change, seen: Seen): void => {
      for (const field of ["userHarnessProfile", "subagentHarnessProfile"] as const) {
        const value = change[field];
        if (value === undefined || value === null || value === "") continue;
        found.push({
          holder: { kind: "change", change, field },
          types: ["harness"],
          value,
          where: `change ${change.id}: ${field === "userHarnessProfile" ? "your panes" : "subagents"}`,
          viewer: undefined,
          seen,
        });
      }
    };
    const active = (yield* listChanges()).filter((change) => !isFinished(change));

    switch (reach.kind) {
      // The shipped files never move: nothing of theirs is rewritten.
      case "builtin":
        return found;
      case "workspace": {
        const sources = workspaceSources(reach.workspace);
        if (sources === undefined) return found;
        const seen = yield* seenIn(sources);
        const own = sources.roots.find((root) => root.source === "workspace");
        if (own !== undefined) yield* fileReferences(own, seen);
        settingReferences(reach.workspace, seen);
        for (const change of active.filter((one) => workspaceOf(one).id === reach.workspace)) {
          const changeSources = yield* configSourcesFor(change);
          yield* changeReferences(change, changeSources, yield* seenIn(changeSources), true);
        }
        return found;
      }
      case "checkout": {
        const sources = yield* configSourcesFor(reach.change);
        const seen = yield* seenIn(sources);
        for (const own of sources.roots.filter(
          (root) => root.source === "repository" && root.origin === reach.repository,
        )) {
          yield* fileReferences(own, seen);
        }
        yield* changeReferences(reach.change, sources, seen, false);
        return found;
      }
    }
  });

/** What a reference names in its own context. */
const matchOf = (found: Pick<Found, "types" | "value" | "viewer" | "seen">): ReferenceMatch<Candidate> =>
  resolveReference(candidatesOf(found.seen, found.types), found.value, found.viewer);

/** A move of files within one root: each moved file's identity before and after. */
/** Where one moved file goes. */
type Moved = { readonly id: string; readonly relative: string; readonly type: ConfigFileType };

export type MovePlan = {
  readonly root: ConfigSourceRoot;
  readonly moves: ReadonlyMap<string, Moved>;
};

/** The typed files a move of `from` to `to` takes along, by their old path within the root. */
export const planMove = (root: ConfigSourceRoot, from: string, to: string): Effect.Effect<MovePlan> =>
  Effect.map(readRoot(root), (files) => {
    const moves = new Map<string, { id: string; relative: string; type: ConfigFileType }>();
    for (const file of files) {
      // `from` empty is the configuration root itself: every file of it moves.
      if (from !== "" && file.relative !== from && !file.relative.startsWith(`${from}/`)) continue;
      const relative = `${to}${file.relative.slice(from.length)}`;
      const id = identityOf(relative);
      const type = typeOf(relative);
      // A file renamed out of its type is no longer one: what named it has nothing to name.
      if (id === undefined || type === undefined) continue;
      moves.set(file.relative, { id, relative, type });
    }
    return { root, moves };
  });

/** A reference a move would change, and how it reads afterwards. */
type Rewrite = { readonly found: Found; readonly rewritten: string };

const sameFile = (one: TypedFile, other: TypedFile): boolean =>
  one.source === other.source && one.origin === other.origin && one.relative === other.relative;

/** The references in `reach` that name one of the plan's files now, each with the file it names. */
const namingOf = (
  reach: Reach,
  plan: MovePlan,
): Effect.Effect<readonly { readonly found: Found; readonly target: TypedFile; readonly moved: Moved }[]> =>
  Effect.map(referencesOfReach(reach), (all) =>
    all.flatMap((found) => {
      const match = matchOf(found);
      if (match.kind !== "one") return [];
      const target = match.entry.typed;
      if (!isOfRoot(target, plan.root)) return [];
      const moved = plan.moves.get(target.relative);
      // A file renamed out of the types the reference names (a step into a script) is not what it
      // names any more; a principle made a decision still is.
      if (moved === undefined || !found.types.includes(moved.type)) return [];
      return [{ found, target, moved }];
    }),
  );

/** The references in `reach` that name a moved file now, with their rewritten values. */
const rewritesOf = (reach: Reach, plan: MovePlan): Effect.Effect<readonly Rewrite[]> =>
  Effect.map(namingOf(reach, plan), (all) =>
    all.flatMap(({ found, target, moved }): Rewrite[] => {
      // The context once the move is made: the moved files under their new identities.
      const after = candidatesOf(found.seen, found.types).map((candidate) => {
        const next = isOfRoot(candidate.typed, plan.root)
          ? plan.moves.get(candidate.typed.relative)
          : undefined;
        return next === undefined
          ? candidate
          : candidateOf({ ...candidate.typed, id: next.id, relative: next.relative, type: next.type });
      });
      const movedTarget = { ...target, id: moved.id, relative: moved.relative, type: moved.type };
      const namesMovedFile = (reference: string): boolean => {
        const again = resolveReference(after, reference, found.viewer);
        return again.kind === "one" && sameFile(again.entry.typed, movedTarget);
      };
      const rewritten = rewriteReference(found.value, moved.id, target, namesMovedFile);
      return rewritten === found.value ? [] : [{ found, rewritten }];
    }),
  );

/** The references a move would rewrite, for the question asked first. */
export const referencesToMove = (reach: Reach, plan: MovePlan): Effect.Effect<readonly ConfigReference[]> =>
  Effect.map(rewritesOf(reach, plan), (rewrites) =>
    rewrites.map(({ found, rewritten }) => ({
      holder: found.holder.kind,
      where: found.where,
      value: found.value,
      rewritten,
    })),
  );

/** What names the plan's files when they leave the root: nothing can follow them, so each reads as
 * it does now. */
export const referencesLeaving = (reach: Reach, plan: MovePlan): Effect.Effect<readonly ConfigReference[]> =>
  Effect.map(namingOf(reach, plan), (all) =>
    all.map(({ found }) => ({
      holder: found.holder.kind,
      where: found.where,
      value: found.value,
      rewritten: found.value,
    })),
  );

/** Work out the rewrites before a move — they are what names the files now. */
export const prepareRewrites = rewritesOf;

/** Apply rewrites worked out before the move. A file that holds a reference and moved itself is
 * found at its new place. One that no longer reads as it did is left alone and said so. */
export const applyRewrites = (rewrites: readonly Rewrite[], plan: MovePlan): Effect.Effect<number> =>
  Effect.gen(function* () {
    let applied = 0;
    // Files: every edit of one file at once.
    const byFile = new Map<string, { file: TypedFile; edits: Rewrite[] }>();
    for (const rewrite of rewrites) {
      if (rewrite.found.holder.kind !== "file") continue;
      const file = rewrite.found.holder.file;
      const entry = byFile.get(file.path) ?? { file, edits: [] };
      entry.edits.push(rewrite);
      byFile.set(file.path, entry);
    }
    for (const { file, edits } of byFile.values()) {
      const movedSelf = isOfRoot(file, plan.root) ? plan.moves.get(file.relative) : undefined;
      const path = movedSelf === undefined ? file.path : join(plan.root.directory, movedSelf.relative);
      const text = yield* Effect.promise(() => readFile(path, "utf8").catch(() => undefined));
      if (text === undefined) continue;
      let next: string | undefined = text;
      const yamlEdits = edits.flatMap((edit) =>
        edit.found.holder.kind === "file" && "yaml" in edit.found.holder.at
          ? [{ path: edit.found.holder.at.yaml, value: edit.rewritten }]
          : [],
      );
      if (yamlEdits.length > 0) next = writeYamlScalars(next, yamlEdits);
      const frontmatterEdits = edits.flatMap((edit) =>
        edit.found.holder.kind === "file" && "frontmatter" in edit.found.holder.at
          ? [{ path: edit.found.holder.at.frontmatter, value: edit.rewritten }]
          : [],
      );
      if (frontmatterEdits.length > 0 && next !== undefined)
        next = writeFrontmatterScalars(next, frontmatterEdits);
      for (const edit of edits) {
        if (next === undefined) break;
        if (edit.found.holder.kind === "file" && "field" in edit.found.holder.at) {
          next = writeField(next, edit.found.holder.at.field, edit.rewritten);
        }
      }
      if (next === undefined) {
        console.error(`${path}: its references could not be rewritten: it no longer reads as it did`);
        continue;
      }
      // Written over in place, so the file keeps its mode (a checkout's tracked file stays as it was).
      const wrote = yield* Effect.promise(() =>
        writeFile(path, next).then(
          () => true,
          (error: unknown) => {
            console.error(`${path}: its references could not be rewritten: ${String(error)}`);
            return false;
          },
        ),
      );
      if (wrote) applied += edits.length;
    }

    // Settings: one write of the config file.
    const settings = rewrites.filter((rewrite) => rewrite.found.holder.kind === "setting");
    if (settings.length > 0) {
      yield* updateConfigFile((current) => {
        let next: ConfigFile = current;
        for (const { found, rewritten } of settings) {
          if (found.holder.kind !== "setting") continue;
          const { workspace, setting } = found.holder;
          type Layer = ConfigFile | NonNullable<ConfigFile["workspaces"]>[number]["settings"];
          const layerOf = (layer: Layer): Layer => {
            if (layer === undefined) return layer;
            switch (setting) {
              case "user":
              case "subagents":
                return {
                  ...layer,
                  harnessProfileDefaults: { ...layer.harnessProfileDefaults, [setting]: rewritten },
                };
              case "orchestrator":
                return { ...layer, orchestratorHarnessProfile: rewritten };
              case "defaultWorkflow":
                return { ...layer, defaultWorkflow: rewritten };
            }
          };
          next =
            workspace === undefined
              ? (layerOf(next) as ConfigFile)
              : {
                  ...next,
                  workspaces: (next.workspaces ?? []).map((one) =>
                    (one as { id?: unknown }).id === workspace
                      ? { ...one, settings: layerOf(one.settings) }
                      : one,
                  ),
                };
        }
        return next;
      });
      // The running server reads its settings from the snapshot: the rewritten keys apply now.
      yield* reloadConfig;
      applied += settings.length;
    }

    // Subagents: each record under its own lock, as the store writes it.
    for (const { found, rewritten } of rewrites) {
      if (found.holder.kind !== "instance") continue;
      const { change, id, field } = found.holder;
      const written = yield* Effect.result(
        mutateRecord(yield* recordsDirOf(change), id, (record) =>
          record[field] === found.value
            ? { write: true, record: { ...record, [field]: rewritten }, result: true }
            : { write: false, result: false },
        ),
      );
      if (written._tag === "Failure") {
        console.error(
          `subagent ${id} of ${change.id}: its ${field} could not be rewritten: ${written.failure.message}`,
        );
        continue;
      }
      // Changed meanwhile: what it names now is not this reference.
      if (written.success) applied += 1;
    }

    // Changes: each change's own choices, as the change page would set them, in one write a change:
    // two writes against one record would have the second refused as a conflict.
    const byChange = new Map<string, { change: Change; patch: Record<string, string> }>();
    for (const { found, rewritten } of rewrites) {
      if (found.holder.kind !== "change") continue;
      const { change, field } = found.holder;
      const entry = byChange.get(change.id) ?? { change, patch: {} };
      entry.patch[field] = rewritten;
      byChange.set(change.id, entry);
    }
    for (const { change, patch } of byChange.values()) {
      const written = yield* Effect.result(patchChange(change, patch));
      if (written._tag === "Failure") {
        console.error(
          `change ${change.id}: its harness profile could not be rewritten: ${written.failure.message}`,
        );
        continue;
      }
      applied += Object.keys(patch).length;
    }
    return applied;
  });

/** What is wrong with the references a root's files hold, by file: the reasons a reference names
 * nothing (a problem), and the files a bare name names together with another (a warning on each
 * of them, so both are flagged). */
export const referenceProblems = (
  root: ConfigSourceRoot,
  read: ReadSources,
): {
  readonly problems: ReadonlyMap<string, readonly string[]>;
  readonly warnings: ReadonlyMap<string, readonly string[]>;
} => {
  const seen = seenOf(read);
  const problems = new Map<string, string[]>();
  const warnings = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, path: string, text: string): void => {
    const list = map.get(path) ?? [];
    if (!list.includes(text)) list.push(text);
    map.set(path, list);
  };
  // A principle's or decision's `from` is the principle graph's to check (`sources.ts`), with its
  // reasons and cycles.
  const ofRoot = read.files.filter(
    (file) => isOfRoot(file, root) && file.type !== "principle" && file.type !== "decision",
  );
  for (const file of ofRoot) {
    for (const written of referencesIn(file)) {
      // `basedOnHarnessProfile: pi` and the like end at a built-in: a name it always has.
      const match = matchOf({ types: written.types, value: written.value, viewer: file, seen });
      const label = written.types.map((type) => CONFIG_FILE_LABELS[type]).join(" or ");
      const problem = describeReferenceProblem(label, written.value, match);
      if (problem !== undefined) add(problems, file.relative, problem);
      if (match.kind === "ambiguous") {
        for (const entry of match.entries) {
          if (!isOfRoot(entry.typed, root)) continue;
          add(
            warnings,
            entry.typed.relative,
            `"${written.value}" in ${file.relative} names this file and ${match.entries.length - 1} other: name one by its path`,
          );
        }
      }
    }
  }
  return { problems, warnings };
};

/** One reference Corvi stores, for a conversion that reads and rewrites them all: what it names,
 * and the workspace it is read in (none for the config file's top layer of settings, which every
 * workspace reads). */
export type StoredReference = {
  readonly type: ConfigFileType;
  readonly value: string;
  readonly workspace: string | undefined;
  readonly where: string;
  /** How it is rewritten: opaque to the caller. */
  readonly found: Found;
};

/** Every reference this server stores: in each local workspace's files, in the settings (the top
 * layer and each workspace's), and in every change's choices and subagent records, finished
 * changes too. A checkout's `.corvi/` is not among them: its files travel with the repository. */
export const storedReferences = (): Effect.Effect<readonly StoredReference[]> =>
  Effect.gen(function* () {
    const stored: StoredReference[] = [];
    const empty: Seen = new Map();
    const add = (
      holder: Holder,
      type: ConfigFileType,
      value: string,
      workspace: string | undefined,
      where: string,
      viewer?: ReferenceViewer,
    ): void => {
      stored.push({
        type,
        value,
        workspace,
        where,
        found: { holder, types: [type], value, where, viewer, seen: empty },
      });
    };
    const config = yield* readConfigFile().pipe(Effect.orElseSucceed((): ConfigFile => ({})));
    for (const { setting, value } of settingsOf(config)) {
      add({ kind: "setting", setting }, SETTING_TYPES[setting], value, undefined, SETTING_LABELS[setting]);
    }
    for (const workspace of workspaces().filter((one) => !one.remote)) {
      for (const file of yield* readRoot(workspaceConfigRoot(workspace))) {
        for (const written of referencesIn(file)) {
          // A reference of one type: what Global's retirement rewrites. A decision's `from` came
          // after it, and never named a Global file.
          const [type] = written.types;
          if (written.types.length !== 1 || type === undefined) continue;
          add(
            { kind: "file", file, at: written.at },
            type,
            written.value,
            workspace.id,
            `${workspace.id}/${file.relative}`,
            file,
          );
        }
      }
      const layer = (config.workspaces ?? []).find((one) => (one as { id?: unknown }).id === workspace.id);
      for (const { setting, value } of settingsOf(layer?.settings)) {
        add(
          { kind: "setting", workspace: workspace.id, setting },
          SETTING_TYPES[setting],
          value,
          workspace.id,
          `${SETTING_LABELS[setting]} (${workspace.id})`,
        );
      }
    }
    for (const change of yield* listChanges()) {
      const workspace = workspaceOf(change).id;
      for (const field of ["userHarnessProfile", "subagentHarnessProfile"] as const) {
        const value = change[field];
        if (value === undefined || value === null || value === "") continue;
        add({ kind: "change", change, field }, "harness", value, workspace, `change ${change.id}: ${field}`);
      }
      for (const record of yield* listInstances(yield* recordsDirOf(change))) {
        const pins = [
          { field: "profile" as const, type: "subagent" as const, value: record.profile },
          { field: "harnessProfileKey" as const, type: "harness" as const, value: record.harnessProfileKey },
        ];
        for (const { field, type, value } of pins) {
          if (value === undefined || value === "") continue;
          add(
            { kind: "instance", change, id: record.id, field },
            type,
            value,
            workspace,
            `change ${change.id}: subagent ${record.id} (${field})`,
          );
        }
      }
    }
    return stored;
  });

/** Rewrite stored references, each to the value given. A finished change's choice is written too:
 * a change reopened later must still name what it named. */
export const rewriteStoredReferences = (
  rewrites: readonly { readonly reference: StoredReference; readonly rewritten: string }[],
): Effect.Effect<number> =>
  applyRewrites(
    rewrites.map(({ reference, rewritten }) => ({ found: reference.found, rewritten })),
    { root: { source: "workspace", directory: "" }, moves: new Map() },
  );
