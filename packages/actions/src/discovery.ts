/** Which actions a change can run, and which file wins a collision — pure, over files already
 * read. The sources, their precedence and the reference forms are `@corvi/markdown/scoped`'s: an
 * action's id is its identity (its path without `.script.md` or `.prompt.md`), one namespace for
 * both kinds. */
import { Result } from "effect";

import type { ActionKind, ActionSource } from "@corvi/contracts/actions";
import { keyOf, mergeScopedFiles, resolveReference, type ReferenceMatch } from "@corvi/markdown/scoped";
import { parseActionFile, type Action } from "./model.ts";

/** One file as discovery reads it: its id is its identity, the path without its extension. */
export type ActionFileInput = {
  readonly id: string;
  /** What its extension says it is: a script is a command. */
  readonly kind: ActionKind;
  readonly source: ActionSource;
  /** The workspace id or repository name the file came from; part of the key. */
  readonly origin?: string;
  /** How the source is shown beside the label ("orders-api"). */
  readonly originLabel?: string;
  readonly text: string;
};

/** One runnable action and where it came from. */
export type DiscoveredAction = {
  /** Names the file's place, not its text: `repository:orders-api:test`. Running one is naming
   * the key, and the server resolves the file again. */
  readonly key: string;
  readonly id: string;
  readonly source: ActionSource;
  readonly origin?: string;
  readonly sourceLabel?: string;
  readonly action: Action;
};

export type SkippedActionFile = {
  readonly key: string;
  /** Set on the second of two twins: which of the two it is, since both have the key. */
  readonly kind?: ActionKind;
  readonly reasons: readonly string[];
};

export type Discovery = {
  readonly actions: readonly DiscoveredAction[];
  /** Every action that parsed, the shadowed ones too: what a prefixed reference can name. */
  readonly all: readonly DiscoveredAction[];
  /** Files that did not parse. They are skipped with their reasons and never take the menu
   * down. */
  readonly skipped: readonly SkippedActionFile[];
};

export { keyOf };

/** Parse every file and apply the precedence rules. Order survives: files come in scope order
 * (built-in, global, workspace, repositories) and the menu lists them that way. */
export const mergeActionFiles = (files: readonly ActionFileInput[]): Discovery => {
  // `setup.script.md` and `setup.prompt.md` side by side in one source are one key: the first
  // stands, the second is skipped so a reference to `setup` names one file.
  const seen = new Set<string>();
  const twins: SkippedActionFile[] = [];
  const unique = files.filter((file) => {
    const key = keyOf(file.source, file.origin, file.id);
    if (!seen.has(key)) {
      seen.add(key);
      return true;
    }
    twins.push({
      key,
      kind: file.kind,
      reasons: [`a script and a prompt are both named ${file.id} here: rename one`],
    });
    return false;
  });
  const merged = mergeScopedFiles<ActionFileInput, Action>(unique, (file) => {
    const parsed = parseActionFile(file.text, file.kind);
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
        action: entry.value,
      } satisfies DiscoveredAction,
    ]),
  );
  return {
    actions: merged.entries.map((entry) => discovered.get(entry)!),
    all: [...discovered.values()],
    skipped: [...merged.skipped, ...twins],
  };
};

/** The action a reference names (a key, a path or a bare name), among every action that parsed. */
export const findAction = (discovery: Discovery, reference: string): ReferenceMatch<DiscoveredAction> => {
  const match = resolveReference(
    discovery.all.map((action) => ({ action, file: action })),
    reference,
  );
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.entry.action };
    case "ambiguous":
      return { kind: "ambiguous", entries: match.entries.map((entry) => entry.action) };
    case "none":
      return match;
  }
};
