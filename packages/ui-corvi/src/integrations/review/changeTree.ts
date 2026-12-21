/**
 * The change's files as one tree: the change folder at its top, and each repository's checkout a
 * directory in it, under the name it has on disk (the repository's basename). On the server each is
 * a root of its own, with its own rules (git's view of a checkout, the disk's of the change folder),
 * so a path of the tree is a root and a path in it. This is the one place that converts between them.
 */
import { Effect } from "effect";
import {
  FileExistsError,
  FileNotFoundError,
  FileOperationError,
  ReadOnlyError,
  type FileBrowserError,
  type FileEntry,
  type FileProvider,
} from "@corvi/ui-file-browser/provider";

/** A file or folder of the change: in a repository's checkout, or (with none) the change folder;
 * `file` is `""` for the root itself. */
export type TreePlace = { readonly repo: string | undefined; readonly file: string };

/** The directory a repository's checkout is in the tree. */
export const directoryOf = (repo: string): string => repo.split("/").pop() ?? repo;

/** The root and path a path of the tree is. */
export const placeOf = (repos: readonly string[], path: string): TreePlace => {
  const slash = path.indexOf("/");
  const top = slash < 0 ? path : path.slice(0, slash);
  const repo = repos.find((one) => directoryOf(one) === top);
  return repo === undefined
    ? { repo: undefined, file: path }
    : { repo, file: slash < 0 ? "" : path.slice(slash + 1) };
};

/** Where a root's path is in the tree. */
export const treePathOf = (repo: string | undefined, file: string): string =>
  repo === undefined ? file : file === "" ? directoryOf(repo) : `${directoryOf(repo)}/${file}`;

/** A root's refusal, naming the tree's path rather than the root's. */
const inTree =
  (repo: string | undefined) =>
  (error: FileBrowserError): FileBrowserError => {
    switch (error._tag) {
      case "FileExistsError":
        return new FileExistsError({ path: treePathOf(repo, error.path) });
      case "FileNotFoundError":
        return new FileNotFoundError({ path: treePathOf(repo, error.path) });
      case "ReadOnlyError":
        return new ReadOnlyError({ path: treePathOf(repo, error.path) });
      case "FileOperationError":
        return error;
    }
  };

/** What puts a file or folder of one root in another, which no root's own provider can. */
export type PutAcross = (
  verb: "move" | "copy",
  from: TreePlace,
  to: TreePlace,
) => Effect.Effect<void, FileBrowserError>;

/** The tree over each root's own provider, and `across` between two of them. */
export const changeTreeProvider = (
  repos: readonly string[],
  providerOf: (repo: string | undefined) => FileProvider,
  across: PutAcross,
): FileProvider => {
  const providers = new Map([undefined, ...repos].map((repo) => [repo, providerOf(repo)]));
  /** Work on a path through its root's provider; a repository's own directory is not worked on. */
  const at = <A>(
    path: string,
    work: (provider: FileProvider, file: string) => Effect.Effect<A, FileBrowserError>,
  ): Effect.Effect<A, FileBrowserError> => {
    const { repo, file } = placeOf(repos, path);
    const provider = providers.get(repo);
    if (provider === undefined) return Effect.fail(new FileNotFoundError({ path }));
    if (repo !== undefined && file === "") return Effect.fail(new ReadOnlyError({ path }));
    return Effect.mapError(work(provider, file), inTree(repo));
  };
  /** A move or a copy: the root's own within it, `across` from one to another. */
  const put = (verb: "move" | "copy", from: string, to: string): Effect.Effect<void, FileBrowserError> => {
    const source = placeOf(repos, from);
    const target = placeOf(repos, to);
    if (source.repo !== undefined && source.file === "")
      return Effect.fail(
        new FileOperationError({
          message: `${from} is a repository of this change: it cannot be ${verb === "move" ? "moved" : "copied"}.`,
        }),
      );
    return at(to, (provider, file) =>
      source.repo === target.repo ? provider[verb](source.file, file) : across(verb, source, target),
    );
  };
  return {
    list: (dir) => {
      const { repo, file } = placeOf(repos, dir);
      const provider = providers.get(repo);
      if (provider === undefined) return Effect.fail(new FileNotFoundError({ path: dir }));
      return provider.list(file).pipe(
        Effect.mapError(inTree(repo)),
        Effect.map((entries): readonly FileEntry[] => {
          if (repo !== undefined)
            return entries.map((entry) => ({ ...entry, path: treePathOf(repo, entry.path) }));
          if (dir !== "") return entries;
          const names = new Set(repos.map(directoryOf));
          return [
            ...repos.map((one) => ({
              name: directoryOf(one),
              path: directoryOf(one),
              kind: "directory" as const,
            })),
            ...entries.filter((entry) => !names.has(entry.name)),
          ];
        }),
      );
    },
    read: (path) => at(path, (provider, file) => provider.read(file)),
    write: (path, text) => at(path, (provider, file) => provider.write(file, text)),
    create: (path, kind, content) => at(path, (provider, file) => provider.create(file, kind, content)),
    copy: (from, to) => put("copy", from, to),
    move: (from, to) => put("move", from, to),
    delete: (path) => at(path, (provider, file) => provider.delete(file)),
  };
};
