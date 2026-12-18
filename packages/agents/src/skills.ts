/** Corvi's skills: the folders with a `SKILL.md` in a workspace's configuration or a checkout's
 * `.corvi/`, which Corvi hands to the harnesses that take them.
 *
 * A skill is a folder in the Agent Skills format: its `SKILL.md` starts with frontmatter whose
 * `name` is the folder's name and whose `description` says when to use it. Its identity is its
 * folder's path within its root (`skills/review`), and a harness knows it by its name (`review`).
 *
 * A harness takes skills by name, so a name is delivered once: a repository's skill hides the
 * workspace's of the same name (sources rank as every configuration file's do), and two of one name
 * in one source (one root, or two repositories) are both flagged and neither is delivered.
 *
 * Which of them a pane gets is its harness profile's skills section (`selectCorviSkills`). Pure and
 * browser-safe: the server reads the folders, the Configuration view shows what this says. */
import type { HarnessProfileSkillsMode } from "@corvi/contracts/harness-profiles";
import { fieldSpecs, type FieldSpec } from "@corvi/markdown/fields";
import { splitFrontmatter } from "@corvi/markdown/frontmatter";
import { keyOf, nameOf, SCOPE_RANK, type ScopedFileInput, type ScopedSource } from "@corvi/markdown/scoped";

import type { HarnessProfileSkillsSection } from "./harnessProfileFields.ts";
import { isPathEntry, resolvePathEntry } from "./harnessProfilePaths.ts";
import { isWithin, normalizePath } from "./paths.ts";

/** The file that makes a folder a skill. */
export const SKILL_FILE = "SKILL.md";

/** The longest name and description the Agent Skills format allows. */
const NAME_LIMIT = 64;
const DESCRIPTION_LIMIT = 1024;

/** One skill folder as discovery reads it. */
export type SkillFolder = ScopedFileInput & {
  /** The folder on disk. */
  readonly path: string;
  /** Its `SKILL.md`, or undefined when it could not be read. */
  readonly text: string | undefined;
};

/** A skill that can be delivered: its folder, its name and what it is for. */
export type CorviSkill = {
  /** The key a reference names it by (`workspace:skills/review`). */
  readonly key: string;
  /** Its folder's path within its root. */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: ScopedSource;
  readonly origin?: string;
  /** Its folder on disk. */
  readonly path: string;
};

/** What `SKILL.md` says, or why it is not a skill. */
export type SkillMarkdown =
  { readonly name: string; readonly description: string } | { readonly problems: readonly string[] };

/** Read a `SKILL.md` against the folder it is in: the frontmatter's `name` must be the folder's
 * name, in the format's lowercase-and-hyphens form, and it must say what it is for. */
export const readSkillMarkdown = (text: string, folderName: string): SkillMarkdown => {
  const split = splitFrontmatter(text);
  if (split === undefined || typeof split.fields !== "object" || split.fields === null) {
    return { problems: [`${SKILL_FILE} has no frontmatter with name and description`] };
  }
  const fields = split.fields as Record<string, unknown>;
  const name = typeof fields["name"] === "string" ? fields["name"].trim() : "";
  const description = typeof fields["description"] === "string" ? fields["description"].trim() : "";
  const problems: string[] = [];
  if (name === "") problems.push(`${SKILL_FILE}: name is missing`);
  else if (name !== folderName)
    problems.push(`${SKILL_FILE}: name "${name}" is not the folder's name "${folderName}"`);
  else if (name.length > NAME_LIMIT || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))
    problems.push(
      `${SKILL_FILE}: name "${name}" must be lowercase letters, digits and single hyphens, at most ${NAME_LIMIT}`,
    );
  if (description === "") problems.push(`${SKILL_FILE}: description is missing`);
  else if (description.length > DESCRIPTION_LIMIT)
    problems.push(`${SKILL_FILE}: description is longer than ${DESCRIPTION_LIMIT} characters`);
  return problems.length > 0 ? { problems } : { name, description };
};

/** One skill folder as the Configuration view shows it. */
export type SkillCheck = {
  readonly folder: SkillFolder;
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  /** Why it is not delivered. */
  readonly problems: readonly string[];
  /** Worth a look: it is hidden by a more specific source's skill of its name. */
  readonly warnings: readonly string[];
};

/** Every skill folder checked, and the skills a pane can be given: one per name. */
export type SkillDiscovery = {
  readonly checks: readonly SkillCheck[];
  readonly skills: readonly CorviSkill[];
};

/** Which skill of each name is delivered. `folders` come in source order (built-in, workspace,
 * repositories). */
export const discoverSkills = (folders: readonly SkillFolder[]): SkillDiscovery => {
  const read = folders.map((folder) => {
    const key = keyOf(folder.source, folder.origin, folder.id);
    const folderName = nameOf(folder.id);
    const markdown: SkillMarkdown =
      folder.text === undefined
        ? { problems: [`${SKILL_FILE} cannot be read`] }
        : readSkillMarkdown(folder.text, folderName);
    return { folder, key, folderName, markdown };
  });
  const valid = read.filter(
    (one): one is typeof one & { markdown: { name: string; description: string } } => "name" in one.markdown,
  );
  // A name is ambiguous when one source has it twice: a root that holds two, or two repositories.
  const countIn = (source: ScopedSource, name: string): number =>
    valid.filter((one) => one.folder.source === source && one.markdown.name === name).length;
  const winner = (name: string): (typeof valid)[number] | undefined => {
    const candidates = valid.filter((one) => one.markdown.name === name);
    const best = Math.max(...candidates.map((one) => SCOPE_RANK[one.folder.source]));
    const top = candidates.filter((one) => SCOPE_RANK[one.folder.source] === best);
    return top.length === 1 ? top[0] : undefined;
  };

  const checks = read.map((one): SkillCheck => {
    const base = { folder: one.folder, key: one.key, name: one.folderName };
    if ("problems" in one.markdown) return { ...base, problems: one.markdown.problems, warnings: [] };
    const { name, description } = one.markdown;
    const problems =
      countIn(one.folder.source, name) > 1
        ? [`another ${one.folder.source} skill is named "${name}": neither is given to a harness`]
        : [];
    const won = winner(name);
    const warnings =
      problems.length === 0 && won !== undefined && won !== one
        ? [`hidden by ${won.key}: a harness gets that skill of this name`]
        : [];
    return { ...base, description, problems, warnings };
  });

  const skills = checks.flatMap((check): CorviSkill[] =>
    check.problems.length > 0 || check.warnings.length > 0 || check.description === undefined
      ? []
      : [
          {
            key: check.key,
            id: check.folder.id,
            name: check.name,
            description: check.description,
            source: check.folder.source,
            ...(check.folder.origin === undefined ? {} : { origin: check.folder.origin }),
            path: check.folder.path,
          },
        ],
  );
  return { checks, skills };
};

/** Which sources of skills a mode turns on. */
export type SkillSources = { readonly harness: boolean; readonly corvi: boolean };

export const skillSourcesOf = (mode: HarnessProfileSkillsMode | undefined): SkillSources => {
  switch (mode ?? "all") {
    case "all":
      return { harness: true, corvi: true };
    case "harness":
      return { harness: true, corvi: false };
    case "corvi":
      return { harness: false, corvi: true };
    case "none":
      return { harness: false, corvi: false };
  }
};

/** Whether a section's `include`/`exclude` entry names this skill: by its name, or by a path (an
 * entry with a `/`, made absolute by `resolveSkillsSection`) that is its folder or holds it. */
export const entryNamesSkill = (entry: string, skill: Pick<CorviSkill, "name" | "path">): boolean =>
  entry.includes("/") ? isWithin(normalizePath(entry), normalizePath(skill.path)) : entry === skill.name;

/** A skills section with its path entries (one starting with a dot, `~` or `/`) made absolute:
 * against the profile's scope root, and the home directory. One that cannot be (a relative path
 * with no scope root) is left as written, and names no Corvi skill. */
export const resolveSkillsSection = (
  section: HarnessProfileSkillsSection,
  scopeBase: string | undefined,
  homeDir: string,
): HarnessProfileSkillsSection => {
  const resolve = (entry: string): string =>
    isPathEntry(entry) ? (resolvePathEntry(entry, scopeBase, homeDir) ?? entry) : entry;
  return { ...section, include: section.include.map(resolve), exclude: section.exclude.map(resolve) };
};

/** The Corvi skills a pane gets: every one when Corvi's source is on, else those `include` names;
 * never one `exclude` names. */
export const selectCorviSkills = (
  skills: readonly CorviSkill[],
  section: HarnessProfileSkillsSection,
): readonly CorviSkill[] => {
  const { corvi } = skillSourcesOf(section.mode);
  const named = (entries: readonly string[], skill: CorviSkill): boolean =>
    entries.some((entry) => entryNamesSkill(entry, skill));
  return skills.filter((skill) => (corvi || named(section.include, skill)) && !named(section.exclude, skill));
};

/** The program's own skills a pane keeps, for a harness that can hide them: all of them when its
 * source is on (but those `exclude` names), else only those `include` names. Names only: an entry
 * with a `/` is a folder, which only a harness that reads folders (pi) acts on. */
export type OwnSkills =
  | { readonly kind: "all"; readonly except: readonly string[] }
  | { readonly kind: "only"; readonly names: readonly string[] };

export const ownSkillsOf = (
  section: HarnessProfileSkillsSection,
  corviNames: readonly string[],
): OwnSkills => {
  const { harness } = skillSourcesOf(section.mode);
  const names = (entries: readonly string[]): readonly string[] =>
    entries.filter((entry) => !entry.includes("/") && !corviNames.includes(entry));
  return harness
    ? { kind: "all", except: names(section.exclude) }
    : { kind: "only", names: names(section.include).filter((name) => !section.exclude.includes(name)) };
};

/** A `SKILL.md`'s fields (the Agent Skills format), declared once for its editor: the documentation
 * panel, the form and the text editor's completion. `readSkillMarkdown` stays the authority on what
 * a valid one is. */
export const skillFields: readonly FieldSpec[] = fieldSpecs({
  name: {
    required: true,
    about:
      "The skill's name, which is its folder's name: a harness lists the skill by it. Lowercase letters, digits and single hyphens, at most 64 characters. Renaming the folder in the tree rewrites it.",
    input: { kind: "text", note: "the folder's name" },
  },
  description: {
    required: true,
    about:
      "What the skill does and when an agent should use it: the agent reads this to decide whether to load the rest. At most 1024 characters.",
    input: { kind: "text", note: "one or two sentences", multiline: true },
  },
  license: {
    required: false,
    about: "The license the skill is shared under, by name or by a file beside it.",
    input: { kind: "text", note: "a license name or file" },
  },
  "allowed-tools": {
    required: false,
    about:
      "Tools the skill may use without asking, where the harness supports it. Harnesses that do not, ignore it.",
    input: { kind: "list", note: "tool names" },
  },
  body: {
    required: false,
    about:
      "The instructions the agent follows once it uses the skill. Files beside SKILL.md in the folder (scripts, references) can be named here by their path in the folder. Any other frontmatter (such as a `metadata` mapping for tools that read it) is kept as written; edit it in the text.",
    input: { kind: "body", note: "Markdown" },
  },
});
