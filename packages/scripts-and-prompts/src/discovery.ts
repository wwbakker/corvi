/** Which scripts and which prompts a change can run, and which file wins a collision — pure, over
 * files already read. The sources, their precedence and the reference forms are
 * `@corvi/markdown/scoped`'s: a file's id is its identity (its path without `.script.md` or
 * `.prompt.md`). Scripts and prompts are two types, each with its own names: a `setup` script and
 * a `setup` prompt are two files. */
import { Result } from "effect";

import type { RunnableSource } from "@corvi/contracts/scripts-and-prompts";
import { keyOf, mergeScopedFiles, resolveReference, type ReferenceMatch } from "@corvi/markdown/scoped";
import type { InvalidFile } from "./common.ts";
import { parsePromptFile, type Prompt } from "./prompt.ts";
import { parseScriptFile, type Script } from "./script.ts";

/** One file as discovery reads it: its id is its identity, the path without its extension. */
export type RunnableFileInput = {
  readonly id: string;
  readonly source: RunnableSource;
  /** The workspace id or repository name the file came from; part of the key. */
  readonly origin?: string;
  /** How the source is shown beside the label ("orders-api"). */
  readonly originLabel?: string;
  readonly text: string;
};

/** One runnable script or prompt and where it came from. */
export type Discovered<T> = {
  /** Names the file's place, not its text: `repository:orders-api:test`. Running one is naming
   * the key, and the server resolves the file again. */
  readonly key: string;
  readonly id: string;
  readonly source: RunnableSource;
  readonly origin?: string;
  readonly sourceLabel?: string;
  /** What the file says. */
  readonly value: T;
};

export type SkippedFile = {
  readonly key: string;
  readonly reasons: readonly string[];
};

export type Discovery<T> = {
  /** What the menu offers: the most specific file of each id. */
  readonly entries: readonly Discovered<T>[];
  /** Every file that parsed, the shadowed ones too: what a prefixed reference can name. */
  readonly all: readonly Discovered<T>[];
  /** Files that did not parse. They are skipped with their reasons and never take the menu
   * down. */
  readonly skipped: readonly SkippedFile[];
};

export type ScriptDiscovery = Discovery<Script>;
export type PromptDiscovery = Discovery<Prompt>;
export type DiscoveredScript = Discovered<Script>;
export type DiscoveredPrompt = Discovered<Prompt>;

export { keyOf };

/** Parse every file and apply the precedence rules. Order survives: files come in scope order
 * (built-in, workspace, repositories) and the menu lists them that way. */
const mergeFiles = <T>(
  files: readonly RunnableFileInput[],
  parse: (text: string) => Result.Result<T, InvalidFile>,
): Discovery<T> => {
  const merged = mergeScopedFiles<RunnableFileInput, T>(files, (file) => {
    const parsed = parse(file.text);
    return Result.isSuccess(parsed) ? { value: parsed.success } : { reasons: parsed.failure.reasons };
  });
  const discovered = new Map(
    merged.parsed.map((entry) => [
      entry,
      {
        key: entry.key,
        id: entry.file.id,
        source: entry.file.source,
        ...(entry.file.origin === undefined ? {} : { origin: entry.file.origin }),
        sourceLabel: entry.file.originLabel ?? entry.file.origin,
        value: entry.value,
      } satisfies Discovered<T>,
    ]),
  );
  return {
    entries: merged.entries.map((entry) => discovered.get(entry)!),
    all: [...discovered.values()],
    skipped: merged.skipped,
  };
};

/** Every `.script.md` file, merged. */
export const mergeScriptFiles = (files: readonly RunnableFileInput[]): ScriptDiscovery =>
  mergeFiles(files, parseScriptFile);

/** Every `.prompt.md` file, merged. */
export const mergePromptFiles = (files: readonly RunnableFileInput[]): PromptDiscovery =>
  mergeFiles(files, parsePromptFile);

/** The file a reference names (a key, a path or a bare name), among every one that parsed. */
export const findIn = <T>(discovery: Discovery<T>, reference: string): ReferenceMatch<Discovered<T>> => {
  const match = resolveReference(
    discovery.all.map((found) => ({ found, file: found })),
    reference,
  );
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.entry.found };
    case "ambiguous":
      return { kind: "ambiguous", entries: match.entries.map((entry) => entry.found) };
    case "none":
      return match;
  }
};
