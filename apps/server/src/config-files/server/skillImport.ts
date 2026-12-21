/** Copying skills in: from a program's own skill folders on this server's machine (each harness
 * declares where it keeps them, `skills.ownFolders`) and from a checkout's, into a workspace's
 * configuration or a checkout's `.corvi/`.
 *
 * A copy is the skill's own from then on: nothing records where it came from, and nothing keeps it
 * in step. A linked skill (installed skills often are) is copied as what it leads to. A skill is
 * named by a folder this server listed and its name in it, never by a path the page chose.
 */
import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Effect } from "effect";

import { readSkillMarkdown, SKILL_FILE } from "@corvi/agents/skills";
import type { ImportableSkill } from "@corvi/contracts/config-files";
import { BadRequestError, ConflictError, InternalError } from "@corvi/contracts/errors";
import type { FileRootRef } from "@corvi/contracts/files";
import { checkoutFor } from "../../change/checkouts.ts";
import { listChanges } from "../../change/server/index.ts";
import { HARNESSES } from "../../harnesses/registry.ts";
import { workspaceOf } from "../../workspace/server/index.ts";
import { writable, type Needs } from "../../files/server/common.ts";
import { resolveNew, type FileError } from "../../files/server/confine.ts";
import type { ConfigRoot } from "./configIndex.ts";

/** A folder of skill folders that skills can be copied from. */
export type SkillSourceFolder = { readonly folder: string; readonly label: string };

/** A machine path as a person reads it: under the home directory with `~`. */
const shownPath = (path: string, home: string): string =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/** The folders skills can be copied from into this configuration root: every program's own on the
 * machine, then a checkout's — for a workspace, the repositories its changes use (where each lives
 * on the machine, not a change's copy); for a checkout's `.corvi/`, the change's checkouts. The
 * shipped files take none. */
export const skillSourceFolders = (config: ConfigRoot): Effect.Effect<readonly SkillSourceFolder[]> =>
  Effect.gen(function* () {
    if (config.reach.kind === "builtin") return [];
    const home = homedir();
    const machine = HARNESSES.all.flatMap((harness) =>
      (harness.skills?.ownFolders?.machine(process.env, home) ?? []).map((folder) => ({
        folder,
        label: shownPath(folder, home),
      })),
    );
    const inCheckout = HARNESSES.all.flatMap((harness) => harness.skills?.ownFolders?.checkout ?? []);
    const checkouts: { readonly name: string; readonly dir: string }[] = [];
    if (config.reach.kind === "workspace") {
      const workspace = config.reach.workspace;
      const changes = yield* listChanges();
      for (const change of changes) {
        if (change.completedAt !== undefined || workspaceOf(change).id !== workspace) continue;
        for (const spec of change.checkouts ?? []) {
          checkouts.push({ name: basename(spec.path), dir: spec.path });
        }
      }
    } else if (config.reach.kind === "checkout") {
      const change = config.reach.change;
      for (const spec of change.checkouts ?? []) {
        const dir = yield* checkoutFor(change, spec.path);
        if (dir) checkouts.push({ name: basename(spec.path), dir });
      }
    }
    const fromCheckouts = checkouts.flatMap((checkout) =>
      inCheckout.map((relative) => ({
        folder: join(checkout.dir, relative),
        label: `${checkout.name}/${relative}`,
      })),
    );
    const seen = new Set<string>();
    return [...machine, ...fromCheckouts].filter((one) => {
      if (seen.has(one.folder)) return false;
      seen.add(one.folder);
      return true;
    });
  });

/** Whether `dir` (a link followed) is a skill: a folder with a `SKILL.md` file. */
const isSkillFolder = async (dir: string): Promise<boolean> =>
  (await stat(dir).catch(() => undefined))?.isDirectory() === true &&
  (await stat(join(dir, SKILL_FILE)).catch(() => undefined))?.isFile() === true;

/** The skills in each folder, by name. A folder that is not there holds none. */
export const listImportableSkills = (
  folders: readonly SkillSourceFolder[],
): Effect.Effect<readonly ImportableSkill[]> =>
  Effect.promise(async () => {
    const found: ImportableSkill[] = [];
    for (const { folder, label } of folders) {
      const names = (await readdir(folder).catch(() => [] as string[]))
        .filter((name) => !name.startsWith("."))
        .sort();
      for (const name of names) {
        const dir = join(folder, name);
        if (!(await isSkillFolder(dir))) continue;
        const text = await readFile(join(dir, SKILL_FILE), "utf8").catch(() => undefined);
        const read =
          text === undefined ? { problems: [`${SKILL_FILE} cannot be read`] } : readSkillMarkdown(text, name);
        found.push({
          folder,
          folderLabel: label,
          name,
          ...("description" in read ? { description: read.description } : {}),
          ...("problems" in read ? { problems: [...read.problems] } : {}),
        });
      }
    }
    return found;
  });

/** Copy each named skill into `into` (a folder of the root, which the caller has checked is inside
 * its configuration): `<into>/<name>`. A name already there is refused before anything is copied;
 * one that appears meanwhile fails that copy, after the ones before it. Returns where each copy is. */
export const importSkills = (input: {
  readonly config: ConfigRoot;
  /** Where the configuration root it goes into is in the file API root (`.corvi/` in a checkout). */
  readonly prefix: string;
  readonly root: FileRootRef;
  readonly into: string;
  readonly skills: readonly { readonly folder: string; readonly name: string }[];
}): Effect.Effect<readonly string[], FileError | ConflictError, Needs> =>
  Effect.gen(function* () {
    const listed = yield* skillSourceFolders(input.config);
    const root = yield* writable(input.root);
    // A skill's files are its own: a skill copied into one would be no skill (discovery stops at
    // the first SKILL.md on the way down).
    const parts = input.into === "" ? [] : input.into.split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      if (yield* Effect.promise(() => isSkillFolder(join(root.directory, folder)))) {
        return yield* new BadRequestError({
          message: `${folder} is a skill: skills are not copied into one`,
        });
      }
    }
    const planned: { readonly from: string; readonly path: string; readonly target: string }[] = [];
    for (const skill of input.skills) {
      if (!listed.some((one) => one.folder === skill.folder)) {
        return yield* new BadRequestError({
          message: `${skill.folder} is not a folder skills are copied from`,
        });
      }
      if (skill.name === "" || skill.name.startsWith(".") || skill.name.includes("/")) {
        return yield* new BadRequestError({ message: `"${skill.name}" is not a skill's name` });
      }
      const from = join(skill.folder, skill.name);
      if (!(yield* Effect.promise(() => isSkillFolder(from)))) {
        return yield* new BadRequestError({ message: `${from} is not a skill: it has no ${SKILL_FILE}` });
      }
      const path = input.into === "" ? skill.name : `${input.into}/${skill.name}`;
      if (planned.some((one) => one.path === path)) {
        return yield* new ConflictError({
          message: `two skills named "${skill.name}" cannot both go to ${input.into || "the top"}`,
        });
      }
      const { target, inside } = yield* resolveNew(root, path).pipe(
        Effect.mapError((error) =>
          error._tag === "ConflictError"
            ? new ConflictError({
                message: `a skill named "${skill.name}" is already in ${input.into || "the top"}`,
              })
            : error,
        ),
      );
      // Where it really lands, links followed: still in the configuration.
      if (!inside.startsWith(input.prefix)) {
        return yield* new BadRequestError({
          message: `${path} leads outside the configuration (${inside})`,
        });
      }
      planned.push({ from, path, target });
    }
    for (const one of planned) {
      yield* Effect.tryPromise({
        try: async () => {
          await mkdir(dirname(one.target), { recursive: true });
          await cp(one.from, one.target, {
            recursive: true,
            dereference: true,
            errorOnExist: true,
            force: false,
          });
        },
        catch: (cause) => {
          const message = `${one.path} could not be copied: ${cause instanceof Error ? cause.message : String(cause)}`;
          const code = (cause as { readonly code?: unknown } | undefined)?.code;
          // Another import made it meanwhile.
          return code === "EEXIST" || code === "ERR_FS_CP_EEXIST"
            ? new ConflictError({ message: `a skill named "${basename(one.path)}" is already there` })
            : new InternalError({ message });
        },
      });
    }
    return planned.map((one) => one.path);
  });
