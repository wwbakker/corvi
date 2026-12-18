/** The Configuration view's tree as data: how its paths split into a place and a path inside it,
 * how a row is drawn and decorated from the indexes, what a new file may be, and what a copy of a
 * built-in is called and says. No state: the page and its actions read these. */
import { readSkillMarkdown, SKILL_FILE } from "@corvi/agents/skills";
import type { JSX } from "react";
import { Effect } from "effect";

import {
  CONFIG_FILE_LABELS,
  configPathProblem,
  identityOf,
  nameOfIdentity,
  typeOf,
  type ConfigFileType,
  type ConfigIndex,
  type ConfigIndexEntry,
  type ConfigSkillEntry,
} from "@corvi/contracts/config-files";
import { writeField } from "@corvi/markdown/fields";
import type { Decoration, FileEntry, FileTemplate } from "@corvi/ui-file-browser/browser";
import {
  BoltIcon,
  DecisionIcon,
  HarnessIcon,
  PlanIcon,
  PrincipleIcon,
  SkillIcon,
  SubagentsIcon,
  TerminalIcon,
  WorkflowIcon,
} from "../app-root/ui/icons.tsx";
import { BUILTIN_LABEL, type ConfigPlace } from "./configFiles.ts";
import { starters } from "./starters.ts";

/** The shipped files' folder at the top of the tree. */
export const BUILTIN = BUILTIN_LABEL;

/** What each place's index says of its files, by place id. */
export type ConfigIndexes = ReadonlyMap<string, ConfigIndex>;

/** A path of the tree: its place's folder and the path inside it. */
export const splitPath = (path: string): { readonly place: string; readonly rest: string } => {
  const slash = path.indexOf("/");
  return slash < 0 ? { place: path, rest: "" } : { place: path.slice(0, slash), rest: path.slice(slash + 1) };
};

/** What a place's index says of one file of the tree, when it has been read. */
export const indexEntryOf = (indexes: ConfigIndexes, path: string): ConfigIndexEntry | undefined => {
  const { place, rest } = splitPath(path);
  return indexes.get(place)?.files.find((file) => file.path === rest);
};

/** What a place's index says of a folder of the tree that is a skill, when it is one. */
export const skillEntryOf = (indexes: ConfigIndexes, path: string): ConfigSkillEntry | undefined => {
  const { place, rest } = splitPath(path);
  return indexes.get(place)?.skills?.find((skill) => skill.path === rest);
};

/** Whether a folder is a skill or inside one (`rest` as its place names it): its files are the
 * skill's, so nothing of the configuration is made or copied there. */
export const inSkill = (skills: readonly ConfigSkillEntry[] | undefined, rest: string): boolean =>
  (skills ?? []).some((skill) => rest === skill.path || rest.startsWith(`${skill.path}/`));

/** The file a skill opens as: its `SKILL.md`. */
export { SKILL_FILE };

/** The built-in harness profiles' names are theirs alone (a workspace file of one is refused): a
 * copy of one gets a name of its own. */
export const copyNameOf = (rest: string): string =>
  typeOf(rest) === "harness" ? rest.replace(/\.harness\.md$/, "-custom.harness.md") : rest;

/** A built-in harness profile's copy is a profile of its own, based on the built-in: without
 * `basedOnHarnessProfile:` a profile is based on `pi`, which another harness's cannot be. */
export const copyTextOf = (rest: string, text: string): string =>
  typeOf(rest) === "harness"
    ? (writeField(text, "basedOnHarnessProfile", nameOfIdentity(identityOf(rest) ?? rest)) ?? text)
    : text;

/** A workspace file that hides a built-in. */
export type Hider = { readonly place: ConfigPlace; readonly path: string };

/** The workspace files, among the indexes read, that hide the built-in of `key`. */
export const hidersOf = (
  places: readonly ConfigPlace[],
  indexes: ConfigIndexes,
  key: string,
): readonly Hider[] =>
  places
    .filter((place) => place.source === "workspace")
    .flatMap((place) =>
      (indexes.get(place.id)?.files ?? [])
        .filter((file) => file.shadows?.key === key)
        .map((file) => ({ place, path: file.path })),
    );

/** How a file that hides a built-in says so. */
export const hidesText = (shadows: NonNullable<ConfigIndexEntry["shadows"]>): string =>
  `hides ${shadows.key} — ${shadows.same ? "same as shipped" : "edited"}`;

/** Each type's icon in the tree, as the rest of the app draws its kind. */
const TYPE_ICONS: Readonly<Record<ConfigFileType, (props: { title: string }) => JSX.Element>> = {
  script: TerminalIcon,
  prompt: BoltIcon,
  harness: HarnessIcon,
  subagent: SubagentsIcon,
  step: PlanIcon,
  workflow: WorkflowIcon,
  principle: PrincipleIcon,
  decision: DecisionIcon,
};

/** The row's icon: its type's, or a skill's for a folder that is one. */
export const iconFor = (entry: FileEntry, indexes: ConfigIndexes): JSX.Element | undefined => {
  if (entry.kind === "directory" && skillEntryOf(indexes, entry.path) !== undefined) return skillIconOf();
  const type = entry.kind === "file" ? typeOf(entry.path) : undefined;
  if (type === undefined) return undefined;
  const Icon = TYPE_ICONS[type];
  return (
    <span className="fb-icon config-type-icon" aria-hidden="true">
      <Icon title={CONFIG_FILE_LABELS[type]} />
    </span>
  );
};

/** A skill's icon in a tree. */
export const skillIconOf = (): JSX.Element => (
  <span className="fb-icon config-type-icon" aria-hidden="true">
    <SkillIcon title="skill" />
  </span>
);

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** A row as the indexes say: a place's folder fixed (Built-in read-only too); a typed file marked
 * with its problems, or warnings, or the built-in it hides; drawn faint when it is off, or when it
 * is a built-in a workspace file hides. */
export const decorationOf = (
  entry: FileEntry,
  places: readonly ConfigPlace[],
  indexes: ConfigIndexes,
): Decoration | undefined => {
  const { place, rest } = splitPath(entry.path);
  if (rest === "") {
    const at = places.find((one) => one.id === place);
    // The place itself stays. A workspace's files are made and changed as anywhere; the shipped
    // files are read-only, so nothing is made, renamed or deleted in Built-in.
    return at?.source === "builtin"
      ? {
          fixed: true,
          readOnly: true,
          title: "Built-in: the files Corvi ships, read-only — copy one to a workspace to change it",
        }
      : { fixed: true, title: `workspace ${at?.label ?? place}` };
  }
  if (entry.kind === "directory") {
    const skill = skillEntryOf(indexes, entry.path);
    return skill === undefined ? undefined : skillDecorationOf(skill);
  }
  if (entry.kind !== "file") return undefined;
  const found = indexEntryOf(indexes, entry.path);
  if (found === undefined) return undefined;
  const problems = found.problems ?? [];
  const warnings = found.warnings ?? [];
  const what = `${found.label ?? found.id} — ${CONFIG_FILE_LABELS[found.type]} (${found.key})`;
  const hiders = place === BUILTIN ? hidersOf(places, indexes, found.key) : [];
  const hidden = hiders.map((one) => `hidden in ${one.place.label} by ${one.path}`);
  const hides = found.shadows === undefined ? [] : [hidesText(found.shadows)];
  const mark: Decoration["mark"] =
    problems.length > 0
      ? {
          text: String(problems.length),
          tone: "error",
          label: `${counted(problems.length, "problem")}: ${problems.join("; ")}`,
        }
      : warnings.length > 0
        ? {
            text: String(warnings.length),
            tone: "warn",
            label: `${counted(warnings.length, "warning")}: ${warnings.join("; ")}`,
          }
        : found.shadows !== undefined
          ? {
              text: found.shadows.same ? "copy" : "edited",
              tone: found.shadows.same ? "muted" : "mod",
              label: hidesText(found.shadows),
            }
          : undefined;
  return {
    ...(found.enabled === false || hiders.length > 0 ? { dimmed: true } : {}),
    ...(mark === undefined ? {} : { mark }),
    title: [what, found.enabled === false ? "turned off" : "", ...hides, ...hidden, ...problems, ...warnings]
      .filter(Boolean)
      .join("\n"),
  };
};

/** A skill's row: its name and what it is for, marked with what keeps it from a harness, or with
 * the skill that is given instead. */
export const skillDecorationOf = (skill: ConfigSkillEntry): Decoration => {
  const problems = skill.problems ?? [];
  const warnings = skill.warnings ?? [];
  const mark: Decoration["mark"] =
    problems.length > 0
      ? {
          text: String(problems.length),
          tone: "error",
          label: `${counted(problems.length, "problem")}: ${problems.join("; ")}`,
        }
      : warnings.length > 0
        ? {
            text: String(warnings.length),
            tone: "warn",
            label: `${counted(warnings.length, "warning")}: ${warnings.join("; ")}`,
          }
        : undefined;
  return {
    opens: true,
    ...(warnings.length > 0 ? { dimmed: true } : {}),
    ...(mark === undefined ? {} : { mark }),
    title: [`${skill.name} — skill (${skill.key})`, skill.description ?? "", ...problems, ...warnings]
      .filter(Boolean)
      .join("\n"),
  };
};

/** Why a new file or folder cannot be at `path`, or undefined. */
export const pathProblemOf = (path: string): string | undefined => {
  const { place, rest } = splitPath(path);
  if (rest === "") return "Built-in and the workspaces are not files: make it inside a workspace";
  if (place === BUILTIN) return "the shipped files are read-only: copy one to a workspace";
  return configPathProblem(rest);
};

/** The starters a new file in `dir` can begin from: none at the top or in Built-in. */
export const templatesIn = (indexes: ConfigIndexes, dir: string): readonly FileTemplate[] => {
  if (dir === "") return [];
  const { place, rest } = splitPath(dir);
  return place === BUILTIN || inSkill(indexes.get(place)?.skills, rest) ? [] : configTemplates;
};

/** A skill's `SKILL.md` as it starts: its name, which is its folder's, and a line to replace. */
export const skillStarter = (name: string): string =>
  `---\nname: ${name}\ndescription: What this skill does, and when an agent should use it.\n---\n\nWhat the agent does when it uses this skill.\n`;

/** A new skill: a folder of the name typed, with its `SKILL.md`. */
export const skillTemplate: FileTemplate = {
  label: "skill",
  name: "new-skill",
  inFolder: SKILL_FILE,
  content: (name) => Effect.succeed(skillStarter(name)),
};

const templateOf = (one: (typeof starters)[number]): FileTemplate => ({
  label: one.label,
  name: one.name,
  content: () => Effect.sync(one.text),
});

/** Every "New…" entry of a configuration folder: each type's starter, and a skill. */
export const configTemplates: readonly FileTemplate[] = [...starters.map(templateOf), skillTemplate];

/** The "New…" entries of a checkout's `docs/`: a design principle and a design decision. */
export const docsTemplates: readonly FileTemplate[] = starters
  .filter((one) => one.type === "principle" || one.type === "decision")
  .map(templateOf);

/** A skill's `SKILL.md` with `name` made its folder's new name, after the folder was renamed to
 * `to`; undefined when its frontmatter does not read, or when it says that name already. */
export const renamedSkillText = (text: string, to: string): string | undefined => {
  const name = to.slice(to.lastIndexOf("/") + 1);
  const read = readSkillMarkdown(text, name);
  if ("name" in read) return undefined;
  const next = writeField(text, "name", name);
  return next === text ? undefined : next;
};
