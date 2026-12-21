/** The Configuration view's one tree: each place (Built-in, each workspace) a folder at the top, its
 * files the file API's root of that place on that place's own server (`serverProvider`). A remote
 * workspace's folder is listed only when it is opened.
 *
 * Paths are `<place id>/<path in the place>`. The top folders cannot be made, renamed or deleted.
 * Places `reachable` too are read, written and copied from by path, but not listed at the top: a
 * workspace's own server's built-ins, where a block's built-in template is opened from.
 * A copy or move between places reads and writes the files (a folder file by file) — the two may
 * be different servers — and a move deletes the source after the copy. A move within a place that
 * other files name asks the host first (`askRewrite`), then moves through the configuration API,
 * which rewrites them in the same operation when asked to. */
import { Effect } from "effect";

import type { ConfigReference } from "@corvi/contracts/config-files";
import type { FilePlaced } from "@corvi/contracts/files";
import {
  FileNotFoundError,
  FileOperationError,
  ReadOnlyError,
  type FileBrowserError,
  type FileEntry,
  type FileProvider,
} from "@corvi/ui-file-browser/provider";
import { serverProvider } from "../file-browser/serverProvider.ts";
import { checkoutAreaOf, type ConfigPlace } from "./configFiles.ts";

/** What the host answers a move that other files name: rewrite them, leave them, or do not move. */
export type RewriteAnswer = "rewrite" | "leave" | "cancel";

/** The host's question before a move that other files name; `across` is the place a move to
 * another one goes to, where the references cannot follow ("leave" moves anyway). */
export type AskRewrite = (
  references: readonly ConfigReference[],
  across?: string,
) => Effect.Effect<RewriteAnswer>;

const split = (path: string): { readonly place: string; readonly rest: string } => {
  const slash = path.indexOf("/");
  return slash < 0 ? { place: path, rest: "" } : { place: path.slice(0, slash), rest: path.slice(slash + 1) };
};

const failure = (cause: unknown): FileBrowserError =>
  new FileOperationError({ message: cause instanceof Error ? cause.message : String(cause) });

/** A move within one place through the configuration API: what names the moved files is looked up
 * first, and with any the host is asked whether to rewrite it (`askRewrite`); "cancel" moves
 * nothing. */
export const moveWithReferences = (
  place: ConfigPlace,
  from: string,
  to: string,
  options: {
    readonly askRewrite: AskRewrite;
    readonly onRewritten?: (count: number) => void;
    readonly git?: boolean;
  },
): Effect.Effect<FilePlaced, FileBrowserError> =>
  Effect.gen(function* () {
    const config = place.client.config.within(place.workspace);
    const { references } = yield* Effect.tryPromise({
      try: () => config.references(place.root, from, to),
      catch: failure,
    });
    const answer: RewriteAnswer = references.length === 0 ? "leave" : yield* options.askRewrite(references);
    if (answer === "cancel") return yield* Effect.fail(new FileOperationError({ message: "Not moved." }));
    const moved = yield* Effect.tryPromise({
      try: () => config.move(place.root, from, to, answer === "rewrite", options.git),
      catch: failure,
    });
    if (moved.rewritten > 0) options.onRewritten?.(moved.rewritten);
    return { file: moved.file, ...(moved.ignored === undefined ? {} : { ignored: moved.ignored }) };
  });

/** Before files leave a place (to another place, or out of a checkout's `.corvi/`): what names them
 * there is looked up, and with any the host is told it will name nothing (`across`, where they go)
 * and asked; "cancel" moves nothing. */
export const askBeforeLeaving = (
  place: ConfigPlace,
  from: string,
  across: string,
  askRewrite: AskRewrite,
): Effect.Effect<void, FileBrowserError> =>
  Effect.gen(function* () {
    const config = place.client.config.within(place.workspace);
    const { references } = yield* Effect.tryPromise({
      try: () => config.references(place.root, from),
      catch: failure,
    });
    if (references.length === 0) return;
    const answer = yield* askRewrite(references, across);
    if (answer === "cancel") return yield* Effect.fail(new FileOperationError({ message: "Not moved." }));
  });

/** A move in a change's checkout, as the Files tab and the file viewer make it. Within a
 * configuration area (`.corvi/`, `docs/`) it asks what names the files it takes along, and rewrites
 * that on asking (`moveWithReferences`). Out of its area, or of the area's folder itself, what names
 * the files will name nothing: it says so, and moves (`move`) only when told to. Anything outside
 * the areas moves at once. */
export const moveInCheckout = <Moved>(
  place: ConfigPlace,
  from: string,
  to: string,
  options: {
    readonly askRewrite: AskRewrite;
    readonly git?: boolean;
    /** The plain move, outside the configuration API. */
    readonly move: Effect.Effect<Moved, FileBrowserError>;
  },
): Effect.Effect<FilePlaced | Moved, FileBrowserError> => {
  const area = checkoutAreaOf(from);
  if (area === undefined) return options.move;
  if (`${from}/` !== area && checkoutAreaOf(to) === area)
    return moveWithReferences(place, from, to, {
      askRewrite: options.askRewrite,
      ...(options.git === undefined ? {} : { git: options.git }),
    });
  return Effect.andThen(
    askBeforeLeaving(place, from, `the checkout, outside ${area.slice(0, -1)}`, options.askRewrite),
    options.move,
  );
};

export const compositeProvider = (
  places: readonly ConfigPlace[],
  options: {
    /** Asked before a move that other files, settings or changes name. */
    readonly askRewrite: AskRewrite;
    /** After a move that rewrote references: how many. */
    readonly onRewritten?: (count: number) => void;
    /** Places named by path but not listed at the top. */
    readonly reachable?: readonly ConfigPlace[];
  },
): FileProvider => {
  const known = [
    ...places,
    ...(options.reachable ?? []).filter((one) => !places.some((top) => top.id === one.id)),
  ];
  const providers = new Map(
    known.map((place) => [place.id, serverProvider(place.client.files.within(place.workspace), place.root)]),
  );
  const placeOf = (
    path: string,
  ): Effect.Effect<
    { readonly place: ConfigPlace; readonly provider: FileProvider; readonly rest: string },
    FileBrowserError
  > => {
    const { place: id, rest } = split(path);
    const place = known.find((one) => one.id === id);
    const provider = providers.get(id);
    return place === undefined || provider === undefined
      ? Effect.fail(new FileNotFoundError({ path }))
      : Effect.succeed({ place, provider, rest });
  };
  /** The top folders are the places themselves: nothing changes them. */
  const inside = (
    path: string,
  ): Effect.Effect<
    { readonly place: ConfigPlace; readonly provider: FileProvider; readonly rest: string },
    FileBrowserError
  > =>
    Effect.flatMap(placeOf(path), (at) =>
      at.rest === "" ? Effect.fail(new ReadOnlyError({ path })) : Effect.succeed(at),
    );
  const prefixed = (id: string, entries: readonly FileEntry[]): readonly FileEntry[] =>
    entries.map((entry) => ({ ...entry, path: `${id}/${entry.path}` }));

  /** Copy a file or a folder from one place to another, file by file. */
  const copyAcross = (
    from: { readonly provider: FileProvider; readonly rest: string },
    to: { readonly provider: FileProvider; readonly rest: string },
  ): Effect.Effect<void, FileBrowserError> =>
    Effect.gen(function* () {
      const listed = yield* Effect.result(from.provider.list(from.rest));
      if (listed._tag === "Failure") {
        const text = yield* from.provider.read(from.rest);
        return yield* to.provider.create(to.rest, "file", text);
      }
      yield* to.provider.create(to.rest, "directory");
      for (const entry of listed.success) {
        const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
        yield* copyAcross(
          { provider: from.provider, rest: entry.path },
          { provider: to.provider, rest: `${to.rest}/${name}` },
        );
      }
    });

  return {
    list: (dir) =>
      dir === ""
        ? Effect.succeed(
            places.map((place) => ({ name: place.label, path: place.id, kind: "directory" as const })),
          )
        : Effect.flatMap(placeOf(dir), ({ place, provider, rest }) =>
            Effect.map(provider.list(rest), (entries) => prefixed(place.id, entries)),
          ),
    read: (path) => Effect.flatMap(inside(path), ({ provider, rest }) => provider.read(rest)),
    write: (path, text) => Effect.flatMap(inside(path), ({ provider, rest }) => provider.write(rest, text)),
    create: (path, kind, content) =>
      Effect.flatMap(inside(path), ({ provider, rest }) => provider.create(rest, kind, content)),
    copy: (from, to) =>
      Effect.gen(function* () {
        const source = yield* inside(from);
        const target = yield* inside(to);
        if (source.place.id === target.place.id) return yield* source.provider.copy(source.rest, target.rest);
        yield* copyAcross(source, target);
      }),
    move: (from, to) =>
      Effect.gen(function* () {
        const source = yield* inside(from);
        const target = yield* inside(to);
        if (source.place.id !== target.place.id) {
          // What names the files in their old place cannot follow them to another: the host is
          // told what would be left naming nothing, and moves only when told to anyway.
          yield* askBeforeLeaving(source.place, source.rest, target.place.label, options.askRewrite);
          // What is deleted is what was copied: a save made while the copy runs changes the
          // revision, and the delete is then refused, keeping the source.
          const files = source.place.client.files.within(source.place.workspace);
          const { revision } = yield* Effect.tryPromise({
            try: () => files.assess(source.place.root, source.rest),
            catch: failure,
          });
          yield* copyAcross(source, target);
          return yield* Effect.tryPromise({
            try: () => files.remove(source.place.root, source.rest, revision),
            catch: failure,
          });
        }
        yield* moveWithReferences(source.place, source.rest, target.rest, options);
      }),
    delete: (path) => Effect.flatMap(inside(path), ({ provider, rest }) => provider.delete(rest)),
  };
};
