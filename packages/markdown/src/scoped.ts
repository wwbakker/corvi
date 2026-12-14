/** Which of several configuration files of one type a reference names, and which file wins a
 * collision: the sources, most specific first, and the three forms a reference takes.
 *
 * A file's id is its identity: its path within its source's root without the type extension
 * (`agents/review/reviewer`). Its name is the identity's last segment (`reviewer`).
 *
 * Sources: repository > workspace > global > built-in. A file of the same identity in a more
 * specific source shadows the rest outright; the same identity in two repositories is not a
 * collision at all — both are listed, each qualified by its repository's name, because a
 * checkout's files travel with the checkout.
 *
 * A reference, most specific first:
 *
 * 1. source prefix: `workspace:agents/review/reviewer`, `repository:<repo>:reviewer`,
 *    `global:reviewer`, `builtin:reviewer` — the source is pinned;
 * 2. path: `agents/review/reviewer` — the first source with that identity;
 * 3. bare name: `reviewer` — the first source with a file of that name. It works only while exactly
 *    one file in that source has the name; otherwise it is ambiguous, and the paths are offered.
 *
 * A prefixed reference's rest is read as a path, or as a name when it has no `/`. A `builtin:` key
 * that names no shipped file reads as its rest: the kinds copied into Global keep their old keys.
 * The parsing is the caller's; this owns only places and names.
 */
export type ScopedSource = "repository" | "workspace" | "global" | "builtin";

export type ScopedFileInput = {
  /** The file's identity: its path within its root, without the type extension. */
  readonly id: string;
  readonly source: ScopedSource;
  /** The workspace id or repository name the file came from; a repository's is part of the key. */
  readonly origin?: string;
  /** How the source is shown beside the label ("orders-api"). */
  readonly originLabel?: string;
};

export type ScopedEntry<T, F extends ScopedFileInput = ScopedFileInput> = {
  readonly key: string;
  readonly file: F;
  readonly value: T;
};

export type ScopedSkipped = {
  readonly key: string;
  readonly reasons: readonly string[];
  /** Those of `reasons` that say a reference names no file: a caller that checks references itself
   * (and names the candidates) can leave these out. */
  readonly unresolved?: readonly string[];
};

export type ScopedDiscovery<T, F extends ScopedFileInput = ScopedFileInput> = {
  /** The files in effect: each identity's most specific file (every repository's). */
  readonly entries: readonly ScopedEntry<T, F>[];
  /** Every file that parsed, the shadowed ones too: what a prefixed reference can still name. */
  readonly parsed: readonly ScopedEntry<T, F>[];
  /** Files that did not parse, with their reasons. They never hide the rest. */
  readonly skipped: readonly ScopedSkipped[];
};

/** `repository:orders-api:test`, `workspace:review/test`, `global:test`, `builtin:brief`. A change
 * sees one workspace, so a workspace key does not name it. */
export const keyOf = (source: ScopedSource, origin: string | undefined, id: string): string =>
  source === "repository" ? `repository:${origin ?? ""}:${id}` : `${source}:${id}`;

/** The last segment of an identity: what a bare name matches. */
export const nameOf = (id: string): string => id.slice(id.lastIndexOf("/") + 1);

/** A parsed file, or the reasons it is not one. */
export type ScopedParse<T> =
  { readonly value: T } | { readonly reasons: readonly string[]; readonly unresolved?: readonly string[] };

/** How specific each source is: the higher wins a collision. */
export const SCOPE_RANK: Readonly<Record<ScopedSource, number>> = {
  repository: 3,
  workspace: 2,
  global: 1,
  builtin: 0,
};

const SOURCES_IN_ORDER: readonly ScopedSource[] = ["repository", "workspace", "global", "builtin"];

/** Parse every file and apply the precedence rules. Order survives: files come in source order
 * (built-in, global, workspace, repositories) and the caller lists them that way. */
export const mergeScopedFiles = <F extends ScopedFileInput, T>(
  files: readonly F[],
  parse: (file: F) => ScopedParse<T>,
): ScopedDiscovery<T, F> => {
  const parsed: ScopedEntry<T, F>[] = [];
  const skipped: ScopedSkipped[] = [];
  for (const file of files) {
    const key = keyOf(file.source, file.origin, file.id);
    const result = parse(file);
    if ("reasons" in result) {
      skipped.push({
        key,
        reasons: result.reasons,
        ...(result.unresolved === undefined || result.unresolved.length === 0
          ? {}
          : { unresolved: result.unresolved }),
      });
      continue;
    }
    parsed.push({ key, file, value: result.value });
  }

  const byId = new Map<string, ScopedEntry<T, F>[]>();
  for (const found of parsed) {
    const same = byId.get(found.file.id) ?? [];
    same.push(found);
    byId.set(found.file.id, same);
  }
  const winners = new Set<ScopedEntry<T, F>>();
  for (const same of byId.values()) {
    const repositories = same.filter((found) => found.file.source === "repository");
    if (repositories.length > 0) {
      for (const found of repositories) winners.add(found);
      continue;
    }
    winners.add(
      same.reduce((best, found) =>
        SCOPE_RANK[found.file.source] > SCOPE_RANK[best.file.source] ? found : best,
      ),
    );
  }

  return { entries: parsed.filter((found) => winners.has(found)), parsed, skipped };
};

// --- References ------------------------------------------------------------------------------

/** A reference as written, taken apart. */
export type ParsedReference = {
  /** The pinned source, when the reference has a prefix. */
  readonly source?: ScopedSource;
  /** The repository a `repository:` prefix names. */
  readonly repository?: string;
  /** What is left: a path (it has a `/`) or a bare name. */
  readonly rest: string;
  /** Which of the three forms it is. */
  readonly form: "prefixed" | "path" | "name";
};

/** Take a reference apart. An older workspace key (`workspace:personal:reviewer`) names its
 * workspace too: that part is read past, since a change sees one workspace. */
export const parseReference = (reference: string): ParsedReference => {
  const colon = reference.indexOf(":");
  const prefix = colon === -1 ? "" : reference.slice(0, colon);
  const after = reference.slice(colon + 1);
  switch (prefix) {
    case "repository": {
      const second = after.indexOf(":");
      return second === -1
        ? { source: "repository", rest: after, form: "prefixed" }
        : {
            source: "repository",
            repository: after.slice(0, second),
            rest: after.slice(second + 1),
            form: "prefixed",
          };
    }
    case "workspace": {
      const second = after.indexOf(":");
      return { source: "workspace", rest: second === -1 ? after : after.slice(second + 1), form: "prefixed" };
    }
    case "global":
    case "builtin":
      return { source: prefix, rest: after, form: "prefixed" };
    default:
      return { rest: reference, form: reference.includes("/") ? "path" : "name" };
  }
};

/** Whether a reference has a source prefix. */
export const isPrefixedReference = (reference: string): boolean =>
  parseReference(reference).form === "prefixed";

/** What a reference names among the files of one type. */
export type ReferenceMatch<E> =
  | { readonly kind: "one"; readonly entry: E }
  | { readonly kind: "ambiguous"; readonly entries: readonly E[] }
  | { readonly kind: "none" };

/** The file whose references are being read, when there is one: a checkout's file reads its own
 * checkout and never another's (that file does not travel with it). */
export type ReferenceViewer = Pick<ScopedFileInput, "source" | "origin">;

const matchesRest = (id: string, rest: string): boolean =>
  rest.includes("/") ? id === rest : nameOf(id) === rest;

/** The file a reference names, by the three forms and the source order. `entries` are every file
 * of the type that parsed (a discovery's `parsed`), shadowed ones included: a prefix reaches them. */
export const resolveReference = <E extends { readonly file: ScopedFileInput }>(
  entries: readonly E[],
  reference: string,
  viewer?: ReferenceViewer,
): ReferenceMatch<E> => {
  const parsed = parseReference(reference);
  if (parsed.rest === "") return { kind: "none" };
  const visible = entries.filter(
    (entry) =>
      !(
        viewer?.source === "repository" &&
        entry.file.source === "repository" &&
        entry.file.origin !== viewer.origin
      ),
  );
  const sources = parsed.source === undefined ? SOURCES_IN_ORDER : [parsed.source];
  for (const source of sources) {
    const inSource = visible.filter(
      (entry) =>
        entry.file.source === source &&
        (parsed.repository === undefined || entry.file.origin === parsed.repository),
    );
    // A key names its file by its path: `workspace:reviewer` is the file at the top, even beside a
    // `team/reviewer`. Without a path that matches, it reads as a name, as `global:plan` does.
    const exact = parsed.form === "prefixed" ? inSource.filter((entry) => entry.file.id === parsed.rest) : [];
    const found =
      exact.length > 0 ? exact : inSource.filter((entry) => matchesRest(entry.file.id, parsed.rest));
    if (found.length === 0) continue;
    // One identity in two checkouts: from a checkout's own file that is its own one (the others are
    // filtered); from anywhere else it is two files, and the reference has to say which.
    const [only] = found;
    if (found.length === 1 && only !== undefined) return { kind: "one", entry: only };
    return { kind: "ambiguous", entries: found };
  }
  // A shipped file's older key (`builtin:feature`, stored before the server copied the shipped
  // files into Global) names the global copy.
  if (parsed.source === "builtin") return resolveReference(entries, `global:${parsed.rest}`, viewer);
  return { kind: "none" };
};

/** One sentence for a reference that names no single file, with the paths that would. */
export const describeReferenceProblem = <E extends { readonly key: string }>(
  what: string,
  reference: string,
  match: ReferenceMatch<E>,
): string | undefined => {
  switch (match.kind) {
    case "one":
      return undefined;
    case "none":
      return `no ${what} "${reference}"`;
    case "ambiguous":
      return `"${reference}" names several ${what} files — use one of ${match.entries.map((entry) => entry.key).join(", ")}`;
  }
};

/** How a reference to `target` reads once the file moves to `to` (an identity), in the form it was
 * written in: a prefix stays (with the new path), a path becomes the new path, and a bare name the
 * new name — or the prefixed path, when that name would no longer name the moved file alone.
 * `namesMovedFile(reference)` says whether a reference would name the moved file, and it alone. */
export const rewriteReference = (
  reference: string,
  to: string,
  target: ScopedFileInput,
  namesMovedFile: (reference: string) => boolean,
): string => {
  const parsed = parseReference(reference);
  switch (parsed.form) {
    case "prefixed":
      return keyOf(target.source, target.origin, to);
    case "path":
      // A path reads the most specific source that has it: kept only while that is the moved file.
      return namesMovedFile(to) ? to : keyOf(target.source, target.origin, to);
    case "name": {
      const name = nameOf(to);
      if (namesMovedFile(name)) return name;
      return namesMovedFile(to) ? to : keyOf(target.source, target.origin, to);
    }
  }
};
