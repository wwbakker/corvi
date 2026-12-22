import { link, rename, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { SKILL_FILE } from "@corvi/agents/skills";
import { Effect } from "effect";

import {
  ActionsSplitBodySchema,
  CONFIG_FILE_TYPES,
  ConfigMoveBodySchema,
  identityOf,
  SkillImportBodySchema,
  typeOf,
  type ActionsFolder,
  type ActionsSplit,
  type ConfigFileType,
  type ConfigMoved,
  type ImportableSkills,
  type SkillImported,
} from "@corvi/contracts/config-files";
import { BadRequestError } from "@corvi/contracts/errors";
import { rootFromQuery, type FileRootRef } from "@corvi/contracts/files";
import { keyOf } from "@corvi/markdown/scoped";
import { runRoute } from "../capabilities/effect/run.ts";
import { skillsIn } from "../capabilities/configFiles.ts";
import { bodyAs, guard, json, withChange } from "../capabilities/web.ts";
import { writable } from "../files/server/common.ts";
import { movePath } from "../files/server/move.ts";
import { resolveRoot } from "../files/server/roots.ts";
import { regenerateAffected, type MovedHarnessProfile } from "../harnesses/server/regenerate.ts";
import { Bus, type Capabilities } from "../integrations/api/capabilities.ts";
import { capabilitiesLayer } from "../integrations/services.ts";
import { workspaceById } from "../workspace/server/index.ts";
import {
  changeConfigIndex,
  skillFolderOf,
  configIndexOf,
  configRootOf,
  partOf,
  type ConfigRoot,
} from "./server/configIndex.ts";
import { importSkills, listImportableSkills, skillSourceFolders } from "./server/skillImport.ts";
import {
  applyRewrites,
  planMove,
  prepareRewrites,
  referencesLeaving,
  referencesToMove,
} from "./server/references.ts";
import { hasActionsFolder, splitActionsFolder } from "../migrations/2026-12-18-scripts-and-prompts.ts";

/**
 * The configuration API, over the file API's roots (`@corvi/contracts/config-files`): what each
 * typed file of a root says and what is wrong with it, what names a file a move would take along,
 * and a move that rewrites those names in the same operation. A remote workspace's configuration is
 * this same API on its own server, reached through the gateway (`/remote/<source>/api/config/…`).
 */

const run = (req: Request, effect: Effect.Effect<Response, unknown, Capabilities>): Promise<Response> =>
  runRoute(
    effect.pipe(
      Effect.provide(
        capabilitiesLayer(workspaceById(new URL(req.url).searchParams.get("workspace") ?? undefined)),
      ),
    ),
  );

const queryRoot = (req: Request): Effect.Effect<FileRootRef, BadRequestError> => {
  const root = rootFromQuery(new URL(req.url).searchParams);
  return typeof root === "string"
    ? Effect.fail(new BadRequestError({ message: root }))
    : Effect.succeed(root);
};

const required = (req: Request, name: string): Effect.Effect<string, BadRequestError> => {
  const value = new URL(req.url).searchParams.get(name);
  return value ? Effect.succeed(value) : Effect.fail(new BadRequestError({ message: `${name} required` }));
};

/** The types whose text an index request asks for (`textOf=principle,decision`); none without it. */
const queryTextOf = (req: Request): Effect.Effect<readonly ConfigFileType[], BadRequestError> =>
  Effect.forEach(
    (new URL(req.url).searchParams.get("textOf") ?? "").split(",").filter((name) => name !== ""),
    (name) => {
      const type = CONFIG_FILE_TYPES.find((one) => one === name);
      return type === undefined
        ? Effect.fail(new BadRequestError({ message: `no such configuration file type: ${name}` }))
        : Effect.succeed(type);
    },
  );

/** The harness keys a change to these configuration paths reaches: what to regenerate. A
 * subagent profile's change reaches the environments of the subagents made from it, which
 * regenerate with any change of theirs. */
const harnessKeys = (config: ConfigRoot | undefined, paths: readonly string[]): readonly string[] =>
  config === undefined
    ? []
    : paths.flatMap((path) => {
        const at = partOf(config, path);
        if (at === undefined) return [];
        const type = typeOf(at.inside);
        const id = identityOf(at.inside);
        if (id === undefined || (type !== "harness" && type !== "subagent")) return [];
        return [keyOf(at.part.root.source, at.part.root.origin, id)];
      });

/** After the file API changed these paths of a root: regenerate the harness environments they
 * reach. Best-effort, as a save is: the next launch regenerates again. `folders` is for a move,
 * copy or delete, whose path can be a folder of profiles; a save or a new file names one file. */
/** Whether a path of the file API root is a skill's `SKILL.md` in its configuration. */
const isSkillFileIn = (config: ConfigRoot, path: string): boolean => {
  const at = partOf(config, path);
  return at !== undefined && at.part.root.skills !== false && at.inside.endsWith(`/${SKILL_FILE}`);
};

/** Which skills the sources give a pane, by name and folder: what regeneration depends on. */
const skillSetOf = (config: ConfigRoot): Effect.Effect<string> =>
  Effect.map(skillsIn(config.sources), (found) =>
    JSON.stringify(found.skills.map((skill) => [skill.key, skill.path]).sort()),
  );

/** Before a save: the skills there are, when the file saved is a skill's `SKILL.md` — what
 * `afterConfigChange` compares with, so an edit that leaves them as they were regenerates nothing. */
export const skillsBeforeSave = (
  ref: FileRootRef,
  path: string,
): Effect.Effect<string | undefined, never, Capabilities> =>
  Effect.gen(function* () {
    const config = yield* configRootOf(ref).pipe(Effect.orElseSucceed(() => undefined));
    return config !== undefined && isSkillFileIn(config, path) ? yield* skillSetOf(config) : undefined;
  });

export const afterConfigChange = (
  ref: FileRootRef,
  paths: readonly string[],
  folders = false,
  moved: readonly MovedHarnessProfile[] = [],
  skillsBefore?: string,
): Effect.Effect<void, never, Capabilities> =>
  Effect.gen(function* () {
    const config = yield* configRootOf(ref).pipe(Effect.orElseSucceed(() => undefined));
    const keys = harnessKeys(config, paths);
    // A folder of the configuration moved or deleted may hold profiles: regenerate as if any had
    // changed. A path outside it (a checkout's `src/`) holds none, nor one in a part that reads no
    // profiles (a checkout's `docs/`).
    const holdsProfiles = (types: readonly ConfigFileType[] | undefined): boolean =>
      types === undefined || types.includes("harness") || types.includes("subagent");
    const folder =
      folders &&
      config !== undefined &&
      paths.some((path) => {
        const at = partOf(config, path);
        return at !== undefined && typeOf(at.inside) === undefined && holdsProfiles(at.part.root.types);
      });
    // A skill's `SKILL.md` made, moved, copied or deleted: a generated environment lists Corvi's
    // skills by path, so it regenerates. A save compares the skills with those before it
    // (`skillsBefore`): an edit that leaves them as they were (the instructions, the description)
    // shows through the links at once.
    const skillFile = config !== undefined && paths.some((path) => isSkillFileIn(config, path));
    const skill =
      skillFile &&
      config !== undefined &&
      (skillsBefore === undefined || (yield* skillSetOf(config)) !== skillsBefore);
    if (folder || skill) yield* regenerateAffected("all", moved);
    else if (keys.length > 0) yield* regenerateAffected(keys, moved);
  });

export const configFilesRoutes = guard({
  // Every typed file a change sees outside the shipped ones, by key: the CLI's file lists.
  "/api/changes/:id/config/index": {
    GET: (req) => withChange(req.params.id, (change) => Effect.map(changeConfigIndex(change), json)),
  },

  // Every typed file of a root, with its label, whether it is on, what is wrong with it, and its
  // text for the types `textOf` names.
  "/api/config/index": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const textOf = yield* queryTextOf(req);
          const config = yield* configRootOf(yield* queryRoot(req));
          return json(config === undefined ? { files: [] } : yield* configIndexOf(config, textOf));
        }),
      ),
  },

  // What names the files a move of `from` to `to` takes along, and what each would read after it;
  // with no `to`, what names them when they leave the root, as it reads now.
  "/api/config/references": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const config = yield* configRootOf(yield* queryRoot(req));
          const from = config === undefined ? undefined : partOf(config, yield* required(req, "from"));
          const asked = new URL(req.url).searchParams.get("to");
          const target = config === undefined || asked === null ? undefined : partOf(config, asked);
          // Into another configuration root of the checkout (`.corvi/` to `docs/`) is leaving this
          // one: what names the files cannot follow them there.
          // Out of every one (a checkout's `src/`) is leaving too.
          const leaving = asked === null || target === undefined || target.part !== from?.part;
          const to = leaving ? from?.inside : target?.inside;
          // The configuration root itself (`.corvi` in a checkout) can only leave: it has no place
          // in itself to go to.
          if (
            config === undefined ||
            from === undefined ||
            to === undefined ||
            (from.inside === "" && !leaving)
          ) {
            return json({ references: [] });
          }
          const plan = yield* planMove(from.part.root, from.inside, to);
          return json({
            references: yield* leaving
              ? referencesLeaving(config.reach, plan)
              : referencesToMove(config.reach, plan),
          });
        }),
      ),
  },

  // A checkout's old `.corvi/actions/`: whether it is there, and moving it apart when asked. A
  // workspace's was split when its server started on this version; only a checkout's is left.
  "/api/config/actions-folder": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const ref = yield* queryRoot(req);
          // The checkout as the file API resolves it: the change's own checkout of exactly that
          // repository.
          const root = ref._tag === "checkout" ? yield* resolveRoot(ref) : undefined;
          const folder: ActionsFolder = {
            present: root !== undefined && hasActionsFolder(join(root.directory, ".corvi")),
          };
          return json(folder);
        }),
      ),
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const { root } = yield* bodyAs(req, ActionsSplitBodySchema);
          if (root._tag !== "checkout") {
            return yield* new BadRequestError({
              message: "only a checkout's .corvi/actions/ is moved on asking",
            });
          }
          // Refused as any change to the file API's root is: a finished change's checkout is a record.
          const checkout = yield* writable(root);
          const split: ActionsSplit = splitActionsFolder(join(checkout.directory, ".corvi"));
          yield* (yield* Bus).announce("changes");
          return json(split);
        }),
      ),
  },

  // The skills that can be copied into this root: a program's own on this machine, and a checkout's.
  "/api/config/skills/importable": {
    GET: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const config = yield* configRootOf(yield* queryRoot(req));
          const skills: ImportableSkills = {
            skills:
              config === undefined ? [] : yield* listImportableSkills(yield* skillSourceFolders(config)),
          };
          return json(skills);
        }),
      ),
  },

  // Copy skills into a folder of a root's configuration.
  "/api/config/skills/import": {
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, SkillImportBodySchema);
          const { config, part, folder } = yield* skillFolderOf(
            yield* configRootOf(body.root),
            body.into,
            "skills are copied into a workspace's configuration or a checkout's .corvi/",
          );
          const paths = yield* importSkills({
            config,
            prefix: part.prefix,
            root: body.root,
            into: folder,
            skills: body.skills,
          }).pipe(Effect.ensuring(Effect.flatMap(Bus, (bus) => bus.announce("changes"))));
          yield* afterConfigChange(body.root, paths, true);
          const imported: SkillImported = { paths: [...paths] };
          return json(imported);
        }),
      ),
  },

  // A rename or move that rewrites what names the moved files, when asked to.
  "/api/config/move": {
    POST: (req) =>
      run(
        req,
        Effect.gen(function* () {
          const body = yield* bodyAs(req, ConfigMoveBodySchema);
          const config = yield* configRootOf(body.root);
          const from = config === undefined ? undefined : partOf(config, body.from);
          const to = config === undefined ? undefined : partOf(config, body.to);
          // Only a move within one configuration root can be followed by what names its files.
          const plan =
            from === undefined || to === undefined || from.inside === "" || from.part !== to.part
              ? undefined
              : yield* planMove(from.part.root, from.inside, to.inside);
          // What names the files now: worked out before the move, since afterwards they name nothing.
          const rewrites =
            plan !== undefined && config !== undefined && body.rewrite
              ? yield* prepareRewrites(config.reach, plan)
              : [];
          const placed = yield* movePath(body.root, body, { link, rename, copyFile });
          const rewritten = plan === undefined ? 0 : yield* applyRewrites(rewrites, plan);
          // The harness profiles the move renamed, by their old identity and new key.
          const movedProfiles: MovedHarnessProfile[] =
            plan === undefined
              ? []
              : [...plan.moves].flatMap(([relative, next]) => {
                  const id = identityOf(relative);
                  // A harness profile before and after: a file renamed into one names another profile.
                  if (typeOf(relative) !== "harness" || next.type !== "harness" || id === undefined)
                    return [];
                  const { source, origin } = plan.root;
                  return [
                    {
                      from: { source, ...(origin === undefined ? {} : { origin }), id },
                      to: keyOf(source, origin, next.id),
                    },
                  ];
                });
          yield* afterConfigChange(body.root, [body.from, body.to], true, movedProfiles);
          const moved: ConfigMoved = { ...placed, rewritten };
          return json(moved);
        }),
      ),
  },
});
