/** Configuration files as the interface reaches them: the places they live in (the shipped files,
 * each workspace through its own server, and a change's checkout's `.corvi/` and `docs/` in its Files
 * tab), the
 * typed files of a place with their text, and what a file's reference names as the file itself sees
 * it (`@corvi/markdown/scoped`'s forms and order).
 *
 * A workspace file sees its workspace and the built-ins; a built-in sees the built-ins. A remote
 * workspace's files are read through its server, and so are the built-ins they see: that server's
 * own. */
import { useEffect, useState } from "react";

import type { CorviClient } from "@corvi/client";
import {
  identityOf,
  pathForIdentity,
  typeOf,
  type ConfigFileType,
  type ConfigIndexEntry,
} from "@corvi/contracts/config-files";
import type { FileRootRef } from "@corvi/contracts/files";
import { keyOf, resolveReference, type ReferenceMatch, type ScopedFileInput } from "@corvi/markdown/scoped";
import type { EditorFile } from "../app-root/ui/FileEditor.tsx";

/** One place configuration files live: a root of one server's file API. */
export type ConfigPlace = {
  /** Unique among the places: its folder in the Configuration view. */
  readonly id: string;
  /** How the view names it. */
  readonly label: string;
  readonly source: "builtin" | "workspace" | "repository";
  /** The workspace, on its own server: a workspace's place, or the context a checkout's runs as. */
  readonly workspace?: string;
  /** A checkout's repository name: part of its files' keys. */
  readonly origin?: string;
  /** Where the configuration is inside the root: `.corvi/` or `docs/` in a checkout. */
  readonly prefix?: string;
  /** The places a checkout's files see besides their own (the built-ins, the change's workspace). */
  readonly sees?: readonly ConfigPlace[];
  /** The client of the server that holds it. */
  readonly client: CorviClient;
  /** The root on that server. */
  readonly root: FileRootRef;
};

/** A typed file of a place, with its text, as an editor and a reference read it. */
export type ConfigEditorFile = EditorFile & {
  readonly place: ConfigPlace;
  readonly type: ConfigFileType | undefined;
  /** What a stored choice names it by: `workspace:review/reviewer`. */
  readonly key: string;
  readonly label?: string;
  readonly enabled?: false;
  readonly warnings?: readonly string[];
  readonly text: string;
};

/** The file's identity in its place (inside its prefix), or the path itself for a file of no type. */
const idOf = (place: ConfigPlace, path: string): string => {
  const inside =
    place.prefix !== undefined && path.startsWith(place.prefix) ? path.slice(place.prefix.length) : path;
  return identityOf(inside) ?? inside;
};

/** A file of a place as editors take it, from its index entry (or none, for a file of no type). */
export const editorFileOf = (
  place: ConfigPlace,
  path: string,
  text: string,
  entry?: ConfigIndexEntry,
): ConfigEditorFile => {
  const id = idOf(place, path);
  return {
    place,
    path,
    id,
    type: typeOf(path),
    key: entry?.key ?? keyOf(place.source, place.origin, id),
    scope: place.source,
    ...(place.source !== "workspace" || place.workspace === undefined ? {} : { workspace: place.workspace }),
    ...(place.origin === undefined ? {} : { repository: place.origin }),
    ...(entry?.label === undefined ? {} : { label: entry.label }),
    ...(entry?.enabled === false ? { enabled: false as const } : {}),
    ...(entry?.problems === undefined ? {} : { problems: entry.problems }),
    ...(entry?.warnings === undefined ? {} : { warnings: entry.warnings }),
    text,
  };
};

/** How the interface names the shipped files' place. */
export const BUILTIN_LABEL = "Built-in";

/** The shipped files a place's files see: those of the place's own server. */
export const builtinOf = (place: ConfigPlace): ConfigPlace =>
  place.source === "builtin"
    ? place
    : {
        id: `${place.id}:builtin`,
        label: BUILTIN_LABEL,
        source: "builtin",
        client: place.client,
        root: { _tag: "builtin" },
      };

/** The places a file of `place` sees, least specific first. */
export const placesSeenFrom = (place: ConfigPlace): readonly ConfigPlace[] =>
  place.sees !== undefined
    ? [...place.sees, place]
    : place.source === "builtin"
      ? [place]
      : [builtinOf(place), place];

/** Every typed file of `types` in some places, with its text. */
export const readConfigFiles = async (
  places: readonly ConfigPlace[],
  types: readonly ConfigFileType[],
): Promise<readonly ConfigEditorFile[]> => {
  const all = await Promise.all(
    places.map(async (place) => {
      const workspace = place.workspace;
      const index = await place.client.config.within(workspace).index(place.root);
      const files = place.client.files.within(workspace);
      const wanted = index.files.filter((entry) => types.includes(entry.type));
      return Promise.all(
        wanted.map(async (entry) => {
          const content = await files.read(place.root, entry.path);
          return editorFileOf(place, entry.path, content._tag === "Text" ? content.text : "", entry);
        }),
      );
    }),
  );
  return all.flat();
};

/** Whether the files are read yet: until they are, no reference is called missing. */
export type FilesStatus = "loading" | "ready" | "failed";

/** The typed files of `types` a file of `place` sees, read again on `reload`. */
export const useConfigFilesSeen = (
  place: ConfigPlace,
  types: readonly ConfigFileType[],
): {
  readonly files: readonly ConfigEditorFile[];
  readonly status: FilesStatus;
  readonly reload: () => void;
} => {
  const [files, setFiles] = useState<readonly ConfigEditorFile[]>([]);
  const [status, setStatus] = useState<FilesStatus>("loading");
  const [generation, setGeneration] = useState(0);
  const key = `${place.id}\n${types.join(",")}`;
  useEffect(() => {
    let alive = true;
    readConfigFiles(placesSeenFrom(place), types)
      .then((read) => {
        if (!alive) return;
        setFiles(read);
        setStatus("ready");
      })
      .catch(() => alive && setStatus("failed"));
    return () => {
      alive = false;
    };
  }, [key, generation]);
  return {
    files,
    status,
    reload: () => {
      setStatus("loading");
      setGeneration((n) => n + 1);
    },
  };
};

/** The resolver's view of a file: its identity, its source and its workspace. */
const scopedOf = (file: ConfigEditorFile): ScopedFileInput => {
  const origin =
    file.place.source === "repository"
      ? file.place.origin
      : file.place.source === "workspace"
        ? file.place.workspace
        : undefined;
  return { id: file.id, source: file.place.source, ...(origin === undefined ? {} : { origin }) };
};

/** What a reference in `from` names among `files` of one type, as `from` sees them. */
export const referencedFile = (
  files: readonly ConfigEditorFile[],
  from: ConfigEditorFile,
  reference: string,
): ReferenceMatch<ConfigEditorFile> => {
  const seen = new Set(placesSeenFrom(from.place).map((place) => place.id));
  const match = resolveReference(
    files.filter((file) => seen.has(file.place.id)).map((file) => ({ entry: file, file: scopedOf(file) })),
    reference,
    scopedOf(from),
  );
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.entry.entry };
    case "ambiguous":
      return { kind: "ambiguous", entries: match.entries.map((one) => one.entry) };
    case "none":
      return match;
  }
};

/** The one file a reference names, or none (missing, or ambiguous). */
export const fileNamed = (
  files: readonly ConfigEditorFile[],
  from: ConfigEditorFile,
  reference: string,
): ConfigEditorFile | undefined => {
  const match = referencedFile(files, from, reference);
  return match.kind === "one" ? match.entry : undefined;
};

/** Where a new file of `type` named `name` goes in a place: where it is named. */
export const newFilePath = (place: ConfigPlace, type: ConfigFileType, name: string): string =>
  `${place.prefix ?? ""}${pathForIdentity(name, type)}`;

/** Where a typed file at `rest` goes when it is copied to another place: the same path, so a copy
 * of a built-in has its identity and shadows it. Undefined for a file of no type. */
export const copyPathIn = (rest: string): string | undefined =>
  typeOf(rest) === undefined || identityOf(rest) === undefined ? undefined : rest;

/** Write a whole file in a place: replaced when it is there, made when it is not. */
export const writeWholeFile = async (place: ConfigPlace, path: string, text: string): Promise<void> => {
  const files = place.client.files.within(place.workspace);
  try {
    await files.create(place.root, path, "file", text);
  } catch (error) {
    if ((error as { status?: number }).status !== 409) throw error;
    await files.save(place.root, path, text);
  }
};

/** A checkout's two configuration areas: `.corvi/` for every type but the design principles and
 * decisions, which are repository documentation in `docs/`. */
export type CheckoutArea = ".corvi/" | "docs/";

/** The configuration area a checkout's path is in (the area's folder itself too), or none. */
export const checkoutAreaOf = (path: string): CheckoutArea | undefined =>
  path === ".corvi" || path.startsWith(".corvi/")
    ? ".corvi/"
    : path === "docs" || path.startsWith("docs/")
      ? "docs/"
      : undefined;

/** A change's checkout's `.corvi/` (or `docs/`) as a place, through the change's server: its files
 * see the change's workspace and the built-ins there. `workspace` is the context the change's
 * requests run as. */
export const checkoutPlace = (
  client: CorviClient,
  change: string,
  repo: string,
  workspace: string | undefined,
  area: CheckoutArea = ".corvi/",
): ConfigPlace => {
  const builtin: ConfigPlace = {
    id: "builtin",
    label: BUILTIN_LABEL,
    source: "builtin",
    client,
    root: { _tag: "builtin" },
  };
  const sees: ConfigPlace[] =
    workspace === undefined
      ? [builtin]
      : [
          builtin,
          {
            id: workspace,
            label: workspace,
            source: "workspace",
            workspace,
            client,
            root: { _tag: "workspace", workspace },
          },
        ];
  return {
    id: area === ".corvi/" ? `checkout:${change}:${repo}` : `checkout:${change}:${repo}:docs`,
    label: repo.slice(repo.lastIndexOf("/") + 1),
    source: "repository",
    origin: repo.slice(repo.lastIndexOf("/") + 1),
    prefix: area,
    ...(workspace === undefined ? {} : { workspace }),
    client,
    root: { _tag: "checkout", change, repo },
    sees,
  };
};

/** Whether a checkout's path is a configuration file its editor opens: a design principle or
 * decision in `docs/`; in `.corvi/`, a file of another type, or a skill's `SKILL.md`. */
export const isCheckoutConfigFile = (path: string): boolean => {
  const type = typeOf(path);
  const principled = type === "principle" || type === "decision";
  switch (checkoutAreaOf(path)) {
    case "docs/":
      return principled;
    case ".corvi/":
      return (
        (type !== undefined && !principled) || (path !== ".corvi/SKILL.md" && path.endsWith("/SKILL.md"))
      );
    case undefined:
      return false;
  }
};
