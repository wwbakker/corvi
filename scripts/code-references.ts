/** The rule that the code a comment or a guide names in backticks is there.
 *
 * Comments and guides point at code: a file next to them (`./registry.ts`), a folder
 * (`../client/`), or a package's entrypoint (`@corvi/agents/harnesses`). A move or a rename leaves
 * such a pointer behind without any compiler noticing, so this rule checks two kinds:
 *
 * - a backticked relative path in a comment of a workspace's sources (`src/`) names a file or a
 *   folder that exists, with or without its extension;
 * - a backticked `@corvi/<package>` or `@corvi/<package>/<entry>` in such a comment, in a
 *   workspace's own Markdown, in the repository's top-level Markdown or under `docs/` names a
 *   workspace, and an entry that workspace exports.
 *
 * Tests and `scripts/` are not read: their comments name fixtures and example paths. A pointer
 * written with a placeholder (`integrations/<harness>/harness`) is not either kind. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

interface ReferencingWorkspace {
  readonly name: string;
  readonly dir: string;
  /** What the workspace exports, as the module names an import uses (`@corvi/x`, `@corvi/x/y`). */
  readonly exports: ReadonlySet<string>;
  readonly sources: readonly string[];
}

const RELATIVE = /`(\.\.?\/[A-Za-z0-9_.\-/]*)`/g;
// An entry may be camelCase (`@corvi/jira/jiraHttp`) or a file (`@corvi/ui-terminal/xterm.css`).
const ENTRYPOINT = /`(@corvi\/[a-z0-9-]+(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*)`/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".md", ".json"];

const local = (root: string, file: string): string => relative(root, file).split(sep).join("/");

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/** Every comment in a source, once, with where it starts: read from the parsed file, so a `//` in
 * a string, a template or JSX text is not one. */
const commentsOf = (
  file: string,
  text: string,
): readonly { readonly pos: number; readonly text: string }[] => {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Map<number, string>();
  // Where JSX text is: trivia scanned from a neighbouring token runs into it, and it is not trivia.
  const jsxText: (readonly [number, number])[] = [];
  const collect = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) seen.set(range.pos, text.slice(range.pos, range.end));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      jsxText.push([node.getStart(source), node.getEnd()]);
      return;
    }
    collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
    collect(ts.getTrailingCommentRanges(text, node.getEnd()));
    // Every child, tokens included: a comment before a closing `}` (at the end of a block, in an
    // empty one, or a JSX `{/* … */}`) is that token's.
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...seen]
    .filter(([pos]) => !jsxText.some(([start, end]) => pos >= start && pos < end))
    .map(([pos, comment]) => ({ pos, text: comment }));
};

const pathExists = (from: string, path: string): boolean => {
  const target = resolve(dirname(from), path);
  if (path.endsWith("/")) return existsSync(target) && statSync(target).isDirectory();
  return EXTENSIONS.some((extension) => existsSync(target + extension));
};

const markdownUnder = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : markdownUnder(path);
      return entry.name.endsWith(".md") ? [path] : [];
    })
    .sort();

const topLevelMarkdown = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(dir, entry.name))
    .sort();

export const codeReferenceProblems = (
  root: string,
  workspaces: readonly ReferencingWorkspace[],
): readonly string[] => {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const entrypointProblem = (specifier: string): string | undefined => {
    const name = specifier.split("/").slice(0, 2).join("/");
    const workspace = byName.get(name);
    if (workspace === undefined) return `\`${specifier}\` names no workspace`;
    if (specifier === name) return undefined;
    const exported =
      workspace.exports.has(specifier) ||
      [...workspace.exports].some(
        (entry) => entry.endsWith("/*") && specifier.startsWith(entry.slice(0, -1)),
      );
    return exported ? undefined : `\`${specifier}\` is not an entry ${name} exports`;
  };

  const problems: string[] = [];
  /** The entrypoints `part` of `file` (whose whole text is `text`, `part` starting at `offset`)
   * names. */
  const entrypointsIn = (file: string, text: string, part: string, offset: number): void => {
    for (const match of part.matchAll(ENTRYPOINT)) {
      const problem = entrypointProblem(match[1]!);
      if (problem !== undefined)
        problems.push(`${local(root, file)}:${lineAt(text, offset + match.index)}: ${problem}`);
    }
  };
  const markdown = (file: string): void => {
    const text = readFileSync(file, "utf8");
    entrypointsIn(file, text, text, 0);
  };

  for (const workspace of workspaces) {
    // In path order, so the report reads the same on every filesystem.
    for (const file of [...workspace.sources].sort()) {
      const text = readFileSync(file, "utf8");
      for (const comment of commentsOf(file, text)) {
        for (const match of comment.text.matchAll(RELATIVE)) {
          if (!pathExists(file, match[1]!))
            problems.push(
              `${local(root, file)}:${lineAt(text, comment.pos + match.index)}: \`${match[1]}\` names nothing next to it`,
            );
        }
        entrypointsIn(file, text, comment.text, comment.pos);
      }
    }
    topLevelMarkdown(workspace.dir).forEach(markdown);
  }
  const docs = join(root, "docs");
  [...topLevelMarkdown(root), ...(existsSync(docs) ? markdownUnder(docs) : [])].forEach(markdown);
  return problems;
};
