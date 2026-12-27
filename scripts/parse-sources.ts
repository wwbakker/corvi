/** The syntax trees of TypeScript sources, from the compiler's own parser.
 *
 * The parser is the Go compiler in a child process, reached through TypeScript's async API: its sync
 * API needs a handle Bun's child processes do not have. So the files are parsed together, in one
 * call that starts the process and ends it, and the trees are walked synchronously after. */
import { readFileSync } from "node:fs";
import type { SourceFile } from "typescript/ast";
import { API } from "typescript/async";

/** Finds a parsed file's tree by the path it was asked for with. */
export type ParsedSources = (file: string) => SourceFile;

/** Parses each of `files` (absolute paths) once. Asking the result for any other file throws. */
export const parseSources = async (files: Iterable<string>): Promise<ParsedSources> => {
  const trees = new Map<string, SourceFile>();
  const api = new API();
  try {
    for (const file of new Set(files)) {
      const parsed = await api.createSourceFile(file, readFileSync(file, "utf8"));
      trees.set(file, parsed.sourceFile);
      await parsed.dispose();
    }
  } finally {
    await api.close();
  }
  return (file) => {
    const tree = trees.get(file);
    if (tree === undefined) throw new Error(`${file} was not parsed`);
    return tree;
  };
};
