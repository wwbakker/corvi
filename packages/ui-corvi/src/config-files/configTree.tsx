/** The Configuration view's tree as data: how its paths split into a place and a path inside it,
 * how a row is drawn and decorated from the indexes, what a new file may be, and what a copy of a
 * built-in is called and says. No state: the page and its actions read these. */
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
} from "@corvi/contracts/config-files";
import { writeField } from "@corvi/markdown/fields";
import type { Decoration, FileEntry, FileTemplate } from "@corvi/ui-file-browser/browser";
import {
  BoltIcon,
  HarnessIcon,
  PlanIcon,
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
};

export const iconFor = (entry: FileEntry): JSX.Element | undefined => {
  const type = entry.kind === "file" ? typeOf(entry.path) : undefined;
  if (type === undefined) return undefined;
  const Icon = TYPE_ICONS[type];
  return (
    <span className="fb-icon config-type-icon" aria-hidden="true">
      <Icon title={CONFIG_FILE_LABELS[type]} />
    </span>
  );
};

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

/** Why a new file or folder cannot be at `path`, or undefined. */
export const pathProblemOf = (path: string): string | undefined => {
  const { place, rest } = splitPath(path);
  if (rest === "") return "Built-in and the workspaces are not files: make it inside a workspace";
  if (place === BUILTIN) return "the shipped files are read-only: copy one to a workspace";
  return configPathProblem(rest);
};

/** The starters a new file in `dir` can begin from: none at the top or in Built-in. */
export const templatesIn = (dir: string): readonly FileTemplate[] =>
  dir === "" || splitPath(dir).place === BUILTIN
    ? []
    : starters.map((one) => ({ label: one.label, name: one.name, content: Effect.succeed(one.text) }));
