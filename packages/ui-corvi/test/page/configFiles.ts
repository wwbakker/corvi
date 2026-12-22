/**
 * The configuration files as the fake keeps them for a test: the shipped files and each workspace a
 * root of the file API (`/api/files/…`), and the configuration API over them (`/api/config/…`). A
 * file's type is its double extension, as on the server, and what the index says of it is read by
 * the type's own parser: a file the server would mark is marked here with the same reasons. The
 * shipped files are one flat folder by name, read-only, and a write there is refused as the server
 * refuses it.
 *
 * Only what the Configuration view and the editors read is modelled: text files, no git, no
 * checkouts, and a move asks about the references a test gives (`references`). A folder with a
 * `SKILL.md` is a skill, read by the same reader as the server's; the skills "Import skill…" offers
 * are the ones a test seeds (`importable`), each a folder of files.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";

import { parseHarnessProfileFile } from "@corvi/agents/harness-profile";
import { readSkillMarkdown, SKILL_FILE } from "@corvi/agents/skills";
import { builtinSubagentProfilesDir } from "@corvi/agents/node";
import { parseSubagentProfileFile } from "@corvi/agents/subagent-profile";
import { checkTemplateText } from "@corvi/change-workflow/discovery";
import { parseWorkflowStepFile, templateTurnedOff } from "@corvi/change-workflow/model";
import { builtinWorkflowStepsDir, builtinWorkflowTemplatesDir } from "@corvi/change-workflow/node";
import {
  identityOf,
  typeOf,
  type ConfigIndex,
  type ConfigIndexEntry,
  type ConfigReference,
  type ConfigSkillEntry,
  type ImportableSkill,
} from "@corvi/contracts/config-files";
import type { FileRootRef, TreeListing } from "@corvi/contracts/files";
import { keyOf } from "@corvi/markdown/scoped";
import { builtinScriptsAndPromptsDir } from "@corvi/scripts-and-prompts/node";
import { parsePromptFile } from "@corvi/scripts-and-prompts/prompt";
import { parseScriptFile } from "@corvi/scripts-and-prompts/script";
import { parsePrincipleFile } from "@corvi/principles/model";
import { parseContainerProfileFile } from "@corvi/terminals/container-profiles";
import type { FakeHandler, FakeRequest } from "./server.ts";

/** Where a file is: the shipped files, or a workspace by id. */
export type FakePlace = "builtin" | { readonly workspace: string };

export type FakeConfigFiles = {
  /** Answers the file API and the configuration API; anything else is left to the fake. */
  readonly handle: FakeHandler;
  /** A file's text as it stands now, or undefined when it is not there. */
  readonly text: (place: FakePlace, path: string) => string | undefined;
  /** Every path of a place, sorted. */
  readonly paths: (place: FakePlace) => readonly string[];
  /** Write a file as something other than the page would: another window, the server's own side. */
  readonly write: (place: FakePlace, path: string, text: string) => void;
  /** What names the files a move would take along: asked about before a move, and what a move with
   * `rewrite` counts as rewritten. Answered as the server would: nothing for a move that keeps the
   * path, each as it reads now for files leaving the place. */
  readonly references: (refs: readonly ConfigReference[]) => void;
  /** The moves the page asked for, with whether it asked to rewrite. */
  readonly moves: () => readonly { readonly from: string; readonly to: string; readonly rewrite: boolean }[];
  /** The skill imports the page asked for: where to, and which. */
  readonly imports: () => readonly { readonly into: string; readonly names: readonly string[] }[];
};

/** A skill "Import skill…" can offer: its folder as the server lists it, and its files. */
export type FakeImportableSkill = {
  readonly folder: string;
  readonly folderLabel: string;
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
};

/** The built-in harness profiles the fake ships. The real ones ship with each harness's integration,
 * which the page never imports: these stand for them, in their shape. */
const SHIPPED_HARNESS_PROFILES: readonly [string, string][] = [
  ["pi.harness.md", "---\nlabel: Pi\nharness: pi\n---\nThe pi agent, with its own extensions and skills.\n"],
  [
    "pi-bare.harness.md",
    "---\nlabel: Bare Pi\nbasedOnHarnessProfile: pi\nextensions: { mode: none }\nskills: { mode: none }\n---\nPi without extensions or skills.\n",
  ],
  ["claude.harness.md", "---\nlabel: Claude Code\nharness: claude\n---\nClaude Code.\n"],
];

/** The built-in container profile the fake ships. The real one ships with the workers package,
 * which the page never imports: this stands for it, in its shape. */
const SHIPPED_CONTAINER_PROFILES: readonly [string, string][] = [
  [
    "default.container.md",
    "---\nlabel: Corvi's own (Node, git, the agent programs)\n---\nFROM node:24-bookworm-slim\n",
  ],
];

/** The shipped files, flat by name, as the server reads them where they ship. */
const shippedFiles = (): [string, string][] =>
  [
    ...[
      builtinScriptsAndPromptsDir(),
      builtinSubagentProfilesDir(),
      builtinWorkflowStepsDir(),
      builtinWorkflowTemplatesDir(),
    ].flatMap((dir) =>
      readdirSync(dir)
        .filter((name) => typeOf(name) !== undefined)
        .map((name): [string, string] => [name, readFileSync(join(dir, name), "utf8")]),
    ),
    ...SHIPPED_HARNESS_PROFILES,
    ...SHIPPED_CONTAINER_PROFILES,
  ].sort(([a], [b]) => a.localeCompare(b));

const placeKey = (place: FakePlace): string =>
  place === "builtin" ? "builtin" : `workspace:${place.workspace}`;

const placeOfRoot = (root: FileRootRef | undefined): FakePlace | undefined =>
  root?._tag === "builtin"
    ? "builtin"
    : root?._tag === "workspace"
      ? { workspace: root.workspace }
      : undefined;

const placeOfQuery = (search: URLSearchParams): FakePlace | undefined => {
  const root = search.get("root");
  if (root === "builtin") return "builtin";
  const workspace = search.get("workspace");
  return root === "workspace" && workspace !== null ? { workspace } : undefined;
};

const json = (status: number, error: string): Response => Response.json({ error }, { status });

/** What a type's own parser says of a file: its label, whether it is off, and what is wrong. */
const said = (path: string, text: string): Pick<ConfigIndexEntry, "label" | "enabled" | "problems"> => {
  const type = typeOf(path);
  const id = identityOf(path) ?? path;
  const of = <T extends { readonly label: string; readonly enabled?: boolean }>(
    parsed: Result.Result<T, { readonly reasons: readonly string[] }>,
  ): Pick<ConfigIndexEntry, "label" | "enabled" | "problems"> =>
    Result.isSuccess(parsed)
      ? {
          label: parsed.success.label,
          ...(parsed.success.enabled === false ? { enabled: false as const } : {}),
        }
      : { problems: parsed.failure.reasons };
  if (type === undefined) return {};
  if (type === "script") return of(parseScriptFile(text));
  if (type === "prompt") return of(parsePromptFile(text));
  if (type === "subagent") return of(parseSubagentProfileFile(text));
  if (type === "harness") return of(parseHarnessProfileFile(text));
  if (type === "step") return of(parseWorkflowStepFile(text));
  if (type === "container") {
    const parsed = parseContainerProfileFile(text, "workspace");
    return "profile" in parsed
      ? { label: parsed.profile.label, ...(parsed.profile.enabled ? {} : { enabled: false as const }) }
      : { problems: parsed.reasons };
  }
  if (type === "principle" || type === "decision") {
    const parsed = parsePrincipleFile(text, type);
    return "value" in parsed ? {} : { problems: parsed.reasons };
  }
  const checked = checkTemplateText(text, id);
  return "value" in checked
    ? { label: checked.value.label, ...(templateTurnedOff(text) ? { enabled: false as const } : {}) }
    : { problems: checked.reasons };
};

/** Configuration files: the shipped ones, and each workspace seeded with its own. */
export const fakeConfigFiles = (
  seed: {
    readonly workspaces?: Readonly<Record<string, readonly (readonly [string, string])[]>>;
    readonly importable?: readonly FakeImportableSkill[];
  } = {},
): FakeConfigFiles => {
  const imports: { into: string; names: readonly string[] }[] = [];
  const roots = new Map<string, Map<string, string>>();
  roots.set("builtin", new Map(shippedFiles()));
  for (const [workspace, files] of Object.entries(seed.workspaces ?? {}))
    roots.set(`workspace:${workspace}`, new Map(files));
  const rootOf = (place: FakePlace): Map<string, string> => {
    const key = placeKey(place);
    const found = roots.get(key) ?? new Map<string, string>();
    roots.set(key, found);
    return found;
  };
  let references: readonly ConfigReference[] = [];
  const moves: { from: string; to: string; rewrite: boolean }[] = [];
  const revision = (text: string): string => Bun.hash(text).toString(16);

  /** Why a place cannot change, as the server's confinement says it: the shipped files are
   * read-only. */
  const refused = (place: FakePlace): string | undefined =>
    place === "builtin" ? "the shipped files are read-only" : undefined;

  const listing = (files: Map<string, string>, dir: string): TreeListing => {
    const prefix = dir === "" ? "" : `${dir}/`;
    const seen = new Map<string, "file" | "directory">();
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest === ".keep") continue;
      const slash = rest.indexOf("/");
      seen.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? "file" : "directory");
    }
    return {
      entries: [...seen]
        .sort(([a, ak], [b, bk]) => (ak === bk ? a.localeCompare(b) : ak === "directory" ? -1 : 1))
        .map(([name, kind]) => ({ name, path: `${prefix}${name}`, kind })),
    };
  };

  const under = (files: Map<string, string>, path: string): string[] =>
    [...files.keys()].filter((one) => one === path || one.startsWith(`${path}/`));

  const move = (files: Map<string, string>, from: string, to: string): Response | undefined => {
    const moving = under(files, from);
    if (moving.length === 0) return json(404, `${from} is not there`);
    if (under(files, to).length > 0) return json(409, `${to} is there already`);
    for (const path of moving) {
      const text = files.get(path) ?? "";
      files.delete(path);
      files.set(`${to}${path.slice(from.length)}`, text);
    }
    return undefined;
  };

  /** The skills of a place: each folder with a `SKILL.md`, read as the server reads it. */
  const skillsOf = (place: FakePlace): ConfigSkillEntry[] => {
    if (place === "builtin") return [];
    const files = rootOf(place);
    return [...files]
      .filter(([path]) => path.endsWith(`/${SKILL_FILE}`))
      .map(([path, text]) => {
        const folder = path.slice(0, -SKILL_FILE.length - 1);
        const name = folder.slice(folder.lastIndexOf("/") + 1);
        const read = readSkillMarkdown(text, name);
        return {
          path: folder,
          id: folder,
          name,
          key: keyOf("workspace", place.workspace, folder),
          ...("description" in read ? { description: read.description } : {}),
          ...("problems" in read ? { problems: [...read.problems] } : {}),
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  };
  const inSkill = (place: FakePlace, path: string): boolean =>
    skillsOf(place).some((skill) => path.startsWith(`${skill.path}/`));

  const index = (place: FakePlace, textOf: readonly string[]): ConfigIndex => {
    const files = rootOf(place);
    const source = place === "builtin" ? "builtin" : "workspace";
    const origin = place === "builtin" ? undefined : place.workspace;
    const skills = skillsOf(place);
    return {
      ...(skills.length === 0 ? {} : { skills }),
      files: [...files]
        .filter(([path]) => typeOf(path) !== undefined && !inSkill(place, path))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, text]) => {
          const type = typeOf(path)!;
          const id = identityOf(path)!;
          // A workspace's file of a shipped one's type and identity hides it, as the server says.
          const shipped = place === "builtin" ? undefined : roots.get("builtin")?.get(path);
          return {
            path,
            type,
            id,
            key: keyOf(source, origin, id),
            ...said(path, text),
            ...(shipped === undefined
              ? {}
              : { shadows: { key: keyOf("builtin", undefined, id), same: shipped === text } }),
            ...(textOf.includes(type) ? { text } : {}),
          };
        }),
    };
  };

  const handle = (request: FakeRequest): unknown => {
    const body = request.body as
      | {
          readonly root?: FileRootRef;
          readonly file?: string;
          readonly from?: string;
          readonly to?: string;
          readonly text?: string;
          readonly content?: string;
          readonly kind?: "file" | "folder";
          readonly baseRevision?: string;
          readonly rewrite?: boolean;
        }
      | undefined;
    const place = placeOfRoot(body?.root) ?? placeOfQuery(request.search);
    if (place === undefined) return undefined;
    const files = rootOf(place);
    const file = request.search.get("file") ?? body?.file ?? "";
    switch (`${request.method} ${request.path}`) {
      case "GET /api/files/list": {
        const dir = request.search.get("dir") ?? "";
        // A file is not a folder, as the server's readdir says.
        return files.has(dir) ? json(400, `${dir} is not a folder`) : listing(files, dir);
      }
      case "GET /api/files/all":
        return { files: [...files.keys()].sort(), truncated: false };
      case "GET /api/files/read": {
        const text = files.get(file);
        return text === undefined
          ? json(404, `${file} is not there`)
          : { _tag: "Text", text, revision: revision(text), bytes: text.length };
      }
      case "PUT /api/files/save": {
        const readOnly = refused(place);
        if (readOnly !== undefined) return json(400, readOnly);
        const now = files.get(file);
        if (body?.baseRevision !== undefined && now !== undefined && revision(now) !== body.baseRevision)
          return json(409, `${file} changed since it was read`);
        files.set(file, body?.text ?? "");
        return { revision: revision(body?.text ?? "") };
      }
      case "POST /api/files/create": {
        const problem = refused(place);
        if (problem !== undefined) return json(400, problem);
        if (under(files, file).length > 0) return json(409, `${file} is there already`);
        // A folder is what is under it: an empty one is a placeholder the listing reads past.
        if (body?.kind === "folder") files.set(`${file}/.keep`, "");
        else files.set(file, body?.content ?? "");
        return { file };
      }
      case "POST /api/files/move":
      case "POST /api/config/move": {
        const from = body?.from ?? "";
        const to = body?.to ?? "";
        const problem = refused(place);
        if (problem !== undefined) return json(400, problem);
        const failed = move(files, from, to);
        if (failed !== undefined) return failed;
        if (request.path === "/api/config/move") {
          moves.push({ from, to, rewrite: body?.rewrite === true });
          return { file: to, rewritten: body?.rewrite === true ? references.length : 0 };
        }
        return { file: to };
      }
      case "POST /api/files/copy": {
        const from = body?.from ?? "";
        const to = body?.to ?? "";
        const problem = refused(place);
        if (problem !== undefined) return json(400, problem);
        if (under(files, to).length > 0) return json(409, `${to} is there already`);
        for (const path of under(files, from))
          files.set(`${to}${path.slice(from.length)}`, files.get(path) ?? "");
        return { file: to };
      }
      case "GET /api/files/deletion": {
        const readOnly = refused(place);
        if (readOnly !== undefined) return json(400, readOnly);
        const going = under(files, file);
        return {
          file,
          kind: files.has(file) ? "file" : "folder",
          files: going.length,
          lost: [],
          lostCount: 0,
          revision: revision(going.map((path) => `${path}\n${files.get(path)}`).join("\n")),
        };
      }
      case "DELETE /api/files": {
        const readOnly = refused(place);
        if (readOnly !== undefined) return json(400, readOnly);
        // As the server refuses it: what would be lost is no longer what the revision assessed.
        const going = under(files, file);
        const now = revision(going.map((path) => `${path}\n${files.get(path)}`).join("\n"));
        if (request.search.get("revision") !== now) return json(409, `${file} changed since it was assessed`);
        for (const path of going) files.delete(path);
        return {};
      }
      case "GET /api/config/index":
        return index(place, (request.search.get("textOf") ?? "").split(","));
      case "GET /api/config/skills/importable":
        return {
          skills: (seed.importable ?? []).map(
            ({ folder, folderLabel, name, files: own }): ImportableSkill => {
              const read = readSkillMarkdown(own[SKILL_FILE] ?? "", name);
              return {
                folder,
                folderLabel,
                name,
                ...("description" in read ? { description: read.description } : {}),
              };
            },
          ),
        };
      case "POST /api/config/skills/import": {
        const problem = refused(place);
        if (problem !== undefined) return json(400, problem);
        const asked = request.body as { into: string; skills: { folder: string; name: string }[] };
        const paths: string[] = [];
        for (const one of asked.skills) {
          const skill = (seed.importable ?? []).find((s) => s.folder === one.folder && s.name === one.name);
          if (skill === undefined) return json(400, `${one.folder} is not a folder skills are copied from`);
          const path = asked.into === "" ? one.name : `${asked.into}/${one.name}`;
          if (under(files, path).length > 0) return json(409, `a skill named "${one.name}" is already there`);
          paths.push(path);
        }
        for (const [at, one] of asked.skills.entries()) {
          const skill = (seed.importable ?? []).find((s) => s.folder === one.folder && s.name === one.name);
          for (const [name, text] of Object.entries(skill?.files ?? {}))
            files.set(`${paths[at]}/${name}`, text);
        }
        imports.push({ into: asked.into, names: asked.skills.map((one) => one.name) });
        return { paths };
      }
      case "GET /api/config/references": {
        // As the server answers: a move that keeps the path rewrites nothing, and files leaving the
        // place (no `to`) are named by every reference, as it reads now.
        const query = request.search;
        const to = query.get("to");
        if (to === null) return { references: references.map((one) => ({ ...one, rewritten: one.value })) };
        return { references: to === query.get("from") ? [] : references };
      }
      default:
        return undefined;
    }
  };

  return {
    handle,
    text: (place, path) => rootOf(place).get(path),
    paths: (place) => [...rootOf(place).keys()].sort(),
    write: (place, path, text) => void rootOf(place).set(path, text),
    references: (refs) => {
      references = refs;
    },
    moves: () => moves,
    imports: () => imports,
  };
};
