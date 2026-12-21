/** The folder a pane's Corvi skills are handed over in.
 *
 * It holds `skills/<name>`, a link to each skill's own folder (so an edit to a skill reaches a
 * running pane without a new launch), and the files the harnesses that take skills asked for beside
 * it (`SkillsSupport.folderFiles`: a manifest that makes the folder one of the program's plugins).
 *
 * Its name is a hash of what it holds, under a root the caller owns: the same skills give the same
 * folder, and a launch with other skills makes another one rather than changing a folder a running
 * pane reads. It is made beside its final name and renamed into place, so a reader sees it whole;
 * two launches that make the same folder at once both end with it. The caller removes the root
 * with the rest of its state. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Schema } from "effect";

import type { SkillsFolderFile } from "../harnesses/contract.ts";
import type { CorviSkill } from "../skills.ts";

/** Why a pane's skills folder could not be made. */
export class SkillsDeliveryError extends Schema.TaggedError<SkillsDeliveryError>()("SkillsDeliveryError", {
  path: Schema.String,
  message: Schema.String,
}) {}

const byPath = <T extends { readonly path: string }>(a: T, b: T): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** The skills in a folder of `root`, with `files` beside them, or undefined when there are no
 * skills to give. A file's path stays inside the folder: one that climbs out is refused. */
export const writeSkillsDelivery = (input: {
  readonly root: string;
  readonly skills: readonly Pick<CorviSkill, "name" | "path">[];
  readonly files?: readonly SkillsFolderFile[];
}): Effect.Effect<string | undefined, SkillsDeliveryError> => {
  const skills = [...input.skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (skills.length === 0) return Effect.succeed(undefined);
  const files = [...(input.files ?? [])].sort(byPath);
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        skills: skills.map(({ name, path }) => [name, path]),
        files: files.map(({ path, content }) => [path, content]),
      }),
    )
    .digest("hex")
    .slice(0, 16);
  const dir = join(input.root, hash);
  const made = async (): Promise<string> => {
    for (const file of files) {
      if (file.path.startsWith("/") || file.path.split("/").some((part) => part === ".." || part === "")) {
        throw new Error(`${file.path} is not a path inside the skills folder`);
      }
    }
    if ((await stat(dir).catch(() => undefined))?.isDirectory() === true) return dir;
    await mkdir(input.root, { recursive: true });
    const temporary = join(input.root, `.${hash}.${randomUUID()}.tmp`);
    try {
      await mkdir(join(temporary, "skills"), { recursive: true });
      for (const file of files) {
        await mkdir(dirname(join(temporary, file.path)), { recursive: true });
        await writeFile(join(temporary, file.path), file.content);
      }
      for (const skill of skills) await symlink(skill.path, join(temporary, "skills", skill.name), "dir");
      await rename(temporary, dir).catch(async (error: unknown) => {
        // Another launch made it first: theirs holds the same.
        if ((await stat(dir).catch(() => undefined))?.isDirectory() !== true) throw error;
      });
    } finally {
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    }
    return dir;
  };
  return Effect.tryPromise({
    try: made,
    catch: (cause) =>
      new SkillsDeliveryError({ path: dir, message: cause instanceof Error ? cause.message : String(cause) }),
  });
};
